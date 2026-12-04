import * as dataStore from './dataStore'
import * as dxApi from './dxApi'
import * as bambooApi from './bambooApi'
import { HttpError, mapLimit } from './http'
import { getSettings } from './settingsStore'
import { getBambooApiKey, getDxApiToken, getFeedToken } from './secureStore'
import { nextSyncTime, weeksToFetch } from './schedule'
import {
  assignTeams,
  currentSalary,
  deriveLevel,
  deriveRoleType,
  detectPromotions,
  extractMetrics,
  parseCompensation,
  parseJobInfo,
  teamPaths,
  pageReachesWeek,
  teamResolver,
  weekStart,
  type Row
} from './transform'
import type { Engineer, MetricDef, SyncStatus, TeamInfo } from '../shared/types'

/** BambooHR compensation/job tables change rarely; scheduled syncs re-pull them at most this often. */
const HR_TABLE_TTL_MS = 12 * 60 * 60 * 1000

let status: SyncStatus = {
  running: false,
  stage: '',
  lastSyncAt: null,
  lastError: null,
  warnings: [],
  nextSyncAt: null
}
let listener: (status: SyncStatus) => void = () => {}

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch }
  listener(status)
}

let statusLoaded = false

export function getStatus(): SyncStatus {
  // Read lazily: the database can only be opened once the app is ready (keychain access).
  if (!statusLoaded) {
    statusLoaded = true
    try {
      const lastSyncAt = dataStore.getStore().getMeta().lastSyncAt
      const warning = dataStore.takeStorageWarning()
      status = { ...status, lastSyncAt, warnings: warning ? [warning] : status.warnings }
    } catch (err) {
      status = { ...status, lastError: (err as Error).message }
    }
  }
  return status
}

export function onStatus(fn: (status: SyncStatus) => void): void {
  listener = fn
}

let ticker: NodeJS.Timeout | null = null
let lastFailureAt: string | null = null

/**
 * Starts the sync schedule. A check every minute compares the clock with the next due time
 * (last successful sync + interval), so syncs happen on time after sleep and catch up at
 * launch if the app was closed when one was due.
 */
export function startScheduler(): void {
  if (ticker) clearInterval(ticker)
  ticker = setInterval(() => void tick(), 60_000)
  reschedule()
  setTimeout(() => void tick(), 5_000)
}

/** Recomputes the next sync time, e.g. after the schedule or keys change. */
export function reschedule(): void {
  getStatus()
  const due = nextSyncTime(
    status.lastSyncAt,
    lastFailureAt,
    getSettings().syncIntervalMinutes,
    Date.now()
  )
  setStatus({
    nextSyncAt: isConfigured() ? new Date(Math.max(due, Date.now())).toISOString() : null
  })
}

async function tick(): Promise<void> {
  if (status.running || !isConfigured()) return
  reschedule()
  if (status.nextSyncAt && Date.parse(status.nextSyncAt) <= Date.now()) await runSync()
}

export function stop(): void {
  if (ticker) clearInterval(ticker)
  ticker = null
  setStatus({ nextSyncAt: null })
}

export function isConfigured(): boolean {
  const settings = getSettings()
  return !!getDxApiToken() && settings.dx.feeds.some((f) => f.hasToken)
}

export interface SyncOptions {
  /**
   * Full reload: re-fetch this many weeks from every DX feed (replacing the stored weeks),
   * all teams, and all BambooHR data, ignoring BambooHR's 12-hour cache.
   */
  reloadWeeks?: number
  /** Re-pull BambooHR compensation and job history even if fetched recently. */
  forceBamboo?: boolean
}

export async function runSync(options: SyncOptions = {}): Promise<SyncStatus> {
  if (status.running) return status
  getStatus()
  setStatus({ running: true, stage: 'Starting', lastError: null, warnings: [] })
  const warnings: string[] = []
  const reload = !!options.reloadWeeks
  // Weeks before this one to fetch: a full reload's range, or enough to cover any gap.
  const weeksBack = reload
    ? Math.max(1, options.reloadWeeks! - 1)
    : weeksToFetch(status.lastSyncAt, Date.now())
  try {
    await syncOnce(reload || !!options.forceBamboo, weeksBack, reload, warnings, (stage) =>
      setStatus({ stage })
    )
    lastFailureAt = null
    setStatus({ running: false, stage: '', lastSyncAt: new Date().toISOString(), warnings })
  } catch (err) {
    lastFailureAt = new Date().toISOString()
    setStatus({ running: false, stage: '', lastError: (err as Error).message, warnings })
  }
  reschedule()
  return status
}

async function syncOnce(
  force: boolean,
  weeksBack: number,
  reload: boolean,
  warnings: string[],
  stage: (s: string) => void
): Promise<void> {
  const settings = getSettings()
  const dxToken = getDxApiToken()
  if (!dxToken) throw new Error('Add your DX API token in Settings')
  const feeds = settings.dx.feeds.filter((f) => f.hasToken)
  if (feeds.length === 0) throw new Error('Add at least one DX datafeed in Settings')

  const store = dataStore.getStore()
  const storageWarning = dataStore.takeStorageWarning()
  if (storageWarning) warnings.push(storageWarning)
  const meta = store.getMeta()
  // Sample data never mixes with real data.
  const fresh = meta.isSample
  const baseDefs = fresh ? [] : store.getMetricDefs()
  const previousByEmail = new Map((fresh ? [] : store.getEngineers()).map((e) => [e.email, e]))
  const today = new Date().toISOString().slice(0, 10)
  const baseUrl = settings.dx.baseUrl

  // 1. Teams
  stage('Loading DX teams')
  let teams: TeamInfo[] = fresh ? [] : store.getTeams()
  let teamByEmail = new Map<string, { teamId: string; teamName: string; teamPath: string[] }>()
  let dxNames = new Map<string, string>()
  try {
    const dxTeams = await dxApi.listTeams(baseUrl, dxToken)
    const paths = teamPaths(dxTeams)
    teams = dxTeams.map((t) => ({ id: t.id, name: t.name, path: paths.get(t.id) ?? [t.name] }))
    stage(`Loading members of ${dxTeams.length} DX teams`)
    const { membership, names } = await dxApi.teamMembership(baseUrl, dxToken, dxTeams)
    teamByEmail = assignTeams(dxTeams, membership)
    dxNames = names
  } catch (err) {
    warnings.push(`Teams not refreshed: ${(err as Error).message}`)
    for (const e of previousByEmail.values()) {
      if (e.teamId) {
        teamByEmail.set(e.email, { teamId: e.teamId, teamName: e.teamName, teamPath: e.teamPath })
      }
    }
  }
  const resolveTeam = teamResolver(teams)

  // 2. Metric feeds, one week per request ($weeks_ago 0…weeksBack). Each week is written
  // as it arrives and replaces that week's stored values for the feed.
  if (fresh) store.transaction(() => store.clear())
  const configuredFeedIds = new Set(settings.dx.feeds.map((f) => f.id))
  const refreshedFeedIds = new Set<string>()
  const newDefs: MetricDef[] = []
  for (const feed of feeds) {
    try {
      const defs = await syncFeed(feed, baseUrl, dxToken, weeksBack, reload, today, resolveTeam, {
        warnings,
        stage
      })
      newDefs.push(...defs)
      refreshedFeedIds.add(feed.id)
    } catch (err) {
      warnings.push(`${feed.name}: ${(err as Error).message}`)
    }
  }
  if (refreshedFeedIds.size === 0) {
    throw new Error(`No DX datafeeds could be pulled. ${warnings.join(' · ')}`)
  }
  // History is kept for as long as possible: a metric only goes away (with its stored
  // values) when its feed is removed in Settings, not when a query stops returning a column.
  const newKeys = new Set(newDefs.map((d) => d.key))
  const metrics = [
    ...baseDefs.filter((d) => configuredFeedIds.has(d.feedId) && !newKeys.has(d.key)),
    ...newDefs
  ]
  const liveKeys = metrics.map((m) => m.key)

  // 3. Engineers = everyone on a DX team or with stored or new metrics
  const emails = new Set<string>([...teamByEmail.keys(), ...store.emailsWithPoints(liveKeys)])
  const engineers = new Map<string, Engineer>()
  for (const email of emails) {
    const prev = previousByEmail.get(email)
    const team = teamByEmail.get(email)
    engineers.set(email, {
      email,
      name: dxNames.get(email) ?? prev?.name ?? email.split('@')[0],
      teamId: team?.teamId ?? null,
      teamName: team?.teamName ?? 'No team',
      teamPath: team?.teamPath ?? [],
      bambooId: prev?.bambooId ?? null,
      jobTitle: prev?.jobTitle ?? '',
      department: prev?.department ?? '',
      level: prev?.level ?? 'Unknown',
      roleType: prev?.roleType ?? 'Other',
      employmentType: prev?.employmentType ?? 'Unknown',
      hireDate: prev?.hireDate ?? '',
      salary: prev?.salary ?? null,
      compensationHistory: prev?.compensationHistory ?? [],
      jobHistory: prev?.jobHistory ?? [],
      promotions: prev?.promotions ?? []
    })
  }

  // 4. BambooHR enrichment
  let hrTablesFetchedAt = fresh ? null : meta.hrTablesFetchedAt
  const bambooKey = getBambooApiKey()
  const { subdomain, levelField, roleTypeField, employmentTypeField, roleRules } = settings.bamboo
  if (bambooKey && subdomain) {
    try {
      stage('Loading BambooHR employees')
      const optionalFields = [levelField, roleTypeField, employmentTypeField].filter(Boolean)
      const report = await bambooApi.employeeReport(subdomain, bambooKey, [
        'displayName',
        'firstName',
        'lastName',
        'workEmail',
        'jobTitle',
        'department',
        'hireDate',
        ...optionalFields
      ])
      const byEmail = new Map<string, Row>()
      for (const row of report) {
        const email = String(row.workEmail ?? '')
          .trim()
          .toLowerCase()
        if (email) byEmail.set(email, row)
      }
      const field = (row: Row, name: string): string =>
        name && row[name] !== null && row[name] !== undefined ? String(row[name]).trim() : ''

      const matched: Engineer[] = []
      for (const engineer of engineers.values()) {
        const row = byEmail.get(engineer.email)
        if (!row) continue
        matched.push(engineer)
        engineer.bambooId = String(row.id)
        engineer.name =
          field(row, 'displayName') ||
          `${field(row, 'firstName')} ${field(row, 'lastName')}`.trim() ||
          engineer.name
        engineer.jobTitle = field(row, 'jobTitle')
        engineer.department = field(row, 'department')
        engineer.hireDate = field(row, 'hireDate')
        engineer.level = field(row, levelField) || deriveLevel(engineer.jobTitle)
        engineer.roleType =
          field(row, roleTypeField) || deriveRoleType(engineer.jobTitle, roleRules)
        engineer.employmentType = field(row, employmentTypeField) || 'Unknown'
      }
      const unmatched = engineers.size - matched.length
      if (unmatched > 0) {
        warnings.push(`${unmatched} DX engineers have no BambooHR record with the same work email`)
      }

      const stale =
        !hrTablesFetchedAt || Date.now() - Date.parse(hrTablesFetchedAt) > HR_TABLE_TTL_MS
      if (force || stale) {
        let compDenied = false
        let jobDenied = false
        let done = 0
        await mapLimit(matched, 4, async (engineer) => {
          const id = engineer.bambooId!
          const [comp, jobs] = await Promise.all([
            bambooApi.employeeTable(subdomain, bambooKey, id, 'compensation'),
            bambooApi.employeeTable(subdomain, bambooKey, id, 'jobInfo')
          ])
          if (comp === null) compDenied = true
          if (jobs === null) jobDenied = true
          engineer.compensationHistory = parseCompensation(comp ?? [])
          engineer.salary = currentSalary(engineer.compensationHistory, today)
          engineer.jobHistory = parseJobInfo(jobs ?? [])
          engineer.promotions = detectPromotions(engineer.jobHistory)
          stage(`Loading BambooHR salaries & promotions (${++done}/${matched.length})`)
        })
        if (compDenied) warnings.push('BambooHR API key cannot read the Compensation table')
        if (jobDenied) warnings.push('BambooHR API key cannot read the Job Information table')
        hrTablesFetchedAt = new Date().toISOString()
      }
    } catch (err) {
      warnings.push(`BambooHR not refreshed: ${(err as Error).message}`)
    }
  } else {
    warnings.push('BambooHR is not configured — levels, salaries and promotions are unavailable')
  }

  stage('Saving')
  store.transaction(() => {
    store.replaceTeams(teams)
    store.replaceMetricDefs(metrics)
    store.deletePointsExcept(liveKeys)
    store.replaceEngineers([...engineers.values()])
    store.setMeta({ lastSyncAt: new Date().toISOString(), isSample: false, hrTablesFetchedAt })
  })
}

type Feed = ReturnType<typeof getSettings>['dx']['feeds'][number]

/**
 * Fetches one feed week by week and stores each week, replacing what was stored for it.
 * Returns the feed's metric definitions. A query saved before $weeks_ago existed (DX
 * rejects the variable, or it returns the same recent weeks for every page) is stored once
 * as returned, and a full reload says it can't load history.
 */
async function syncFeed(
  feed: Feed,
  baseUrl: string,
  token: string,
  weeksBack: number,
  reload: boolean,
  today: string,
  resolveTeam: (raw: string) => string | null,
  out: { warnings: string[]; stage: (s: string) => void }
): Promise<MetricDef[]> {
  const store = dataStore.getStore()
  const feedToken = getFeedToken(feed.id) ?? ''
  let defs: MetricDef[] = []
  // Every period this run fetched, so a completed full reload can drop stale ones.
  const fetched = new Set<string>()
  let completed = false
  for (let weeksAgo = 0; weeksAgo <= weeksBack; weeksAgo++) {
    out.stage(
      weeksBack > 1
        ? `DX "${feed.name}": week ${weeksAgo + 1} of ${weeksBack + 1}`
        : `Pulling DX datafeed "${feed.name}"`
    )
    let rows: Row[]
    let paged = true
    try {
      rows = await dxApi.fetchDatafeed(baseUrl, token, feedToken, feed.variables, weeksAgo)
    } catch (err) {
      const rejected = err instanceof HttpError && [400, 422].includes(err.status)
      if (weeksAgo > 0 || !rejected) throw err
      rows = await dxApi.fetchDatafeed(baseUrl, token, feedToken, feed.variables)
      paged = false
    }
    const page = extractMetrics(feed, rows, today, resolveTeam)
    if (weeksAgo === 0) {
      defs = page.metrics
      out.warnings.push(...page.warnings)
    }
    const periods = [...page.points, ...page.teamPoints].map((p) => p.period)
    if (paged && weeksAgo === 0 && rows.length > 0 && !page.periodColumn) {
      // Without a period column every week would be stored under today's date.
      out.warnings.push(
        `${feed.name}: no period column, so only one week can be stored. In Settings, set its Period column to "week".`
      )
      paged = false
    }
    if (paged && !pageReachesWeek(periods, weekStart(today, weeksAgo))) {
      // The query ignores $weeks_ago; this page repeats recent weeks already stored.
      if (reload) {
        out.warnings.push(
          `${feed.name}: its query doesn't page by week ($weeks_ago), so history couldn't be reloaded. Update it from dx-queries/.`
        )
      }
      break
    }
    store.transaction(() => {
      store.deleteFeedPeriods(feed.id, periods, {
        emails: page.points.map((p) => p.email),
        teams: page.teamPoints.map((p) => p.team)
      })
      store.upsertPoints(page.points)
      store.upsertTeamPoints(page.teamPoints)
    })
    for (const p of periods) fetched.add(p)
    if (!paged) break
    if (weeksAgo === weeksBack) completed = true
    // Be gentle with the DX API when walking back through many weeks.
    if (weeksAgo < weeksBack) await new Promise((r) => setTimeout(r, 200))
  }
  if (reload && completed) {
    // Values stored in the reloaded range under periods DX didn't return (e.g. sync dates
    // saved before the feed had a period column) would show up as extra points.
    store.transaction(() =>
      store.deleteFeedPeriodsNotIn(feed.id, weekStart(today, weeksBack), [...fetched])
    )
  }
  return defs
}
