import { existsSync, renameSync, unlinkSync } from 'fs'
import { getOrCreateDbKey, readEncryptedJson, readJson, userDataFile } from './secureStore'
import { openDatabase, Store, type Since } from './database'
import type {
  Dataset,
  Engineer,
  MetricDef,
  MetricPoint,
  TeamInfo,
  TeamMetricPoint
} from '../shared/types'

// All synced data lives in one SQLCipher-encrypted SQLite file. The key is random and kept
// in the OS keychain (see getOrCreateDbKey).
export const DB_FILE = 'dxproductivity.db'

let store: Store | null = null
let warning: string | null = null

export function getStore(): Store {
  if (store) return store
  const path = userDataFile(DB_FILE)
  const key = getOrCreateDbKey()
  try {
    store = new Store(openDatabase(path, key))
  } catch (err) {
    if ((err as { code?: string }).code !== 'SQLITE_NOTADB') throw err
    // The file can't be decrypted with our key (key lost or file damaged). Keep it aside
    // rather than deleting it, and start a fresh database.
    const aside = userDataFile(`dxproductivity.unreadable-${Date.now()}.db`)
    renameSync(path, aside)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(path + suffix)) unlinkSync(path + suffix)
    }
    warning = `The local database couldn't be decrypted and was moved to ${aside}. A fresh one was created; the next sync refills it from DX (older history is not recoverable).`
    store = new Store(openDatabase(path, key))
  }
  migrateLegacyFiles(store)
  return store
}

/** Set when the database had to be recreated; shown once in the sync warnings. */
export function takeStorageWarning(): string | null {
  const w = warning
  warning = null
  return w
}

interface LegacyMetricsFile {
  teams?: TeamInfo[]
  metrics?: MetricDef[]
  points?: MetricPoint[]
  teamPoints?: TeamMetricPoint[]
  lastSyncAt?: string | null
  isSample?: boolean
}

/** Imports the JSON files earlier versions wrote, then deletes them (one was unencrypted). */
function migrateLegacyFiles(target: Store): void {
  const metricsPath = userDataFile('metrics.json')
  const peoplePath = userDataFile('people.json')
  if (!existsSync(metricsPath) && !existsSync(peoplePath)) return
  const metrics = readJson<LegacyMetricsFile>('metrics.json', {})
  const people = readEncryptedJson<{ engineers?: Engineer[]; hrTablesFetchedAt?: string | null }>(
    'people.json',
    {}
  )
  target.transaction(() => {
    target.replaceTeams(metrics.teams ?? [])
    target.replaceMetricDefs(
      (metrics.metrics ?? []).map((m) => ({ ...m, grain: m.grain ?? 'engineer' }))
    )
    target.upsertPoints(metrics.points ?? [])
    target.upsertTeamPoints(metrics.teamPoints ?? [])
    target.replaceEngineers(people.engineers ?? [])
    target.setMeta({
      lastSyncAt: metrics.lastSyncAt ?? null,
      isSample: !!metrics.isSample,
      hrTablesFetchedAt: people.hrTablesFetchedAt ?? null
    })
  })
  for (const path of [metricsPath, peoplePath]) if (existsSync(path)) unlinkSync(path)
}

export function getDataset(since: Since): Dataset {
  const s = getStore()
  const meta = s.getMeta()
  return {
    engineers: s.getEngineers(),
    teams: s.getTeams(),
    metrics: s.getMetricDefs(),
    points: s.getPoints(since),
    teamPoints: s.getTeamPoints(since),
    lastSyncAt: meta.lastSyncAt,
    isSample: meta.isSample
  }
}

/** Replaces everything with the given dataset (used for sample data). */
export function replaceAll(dataset: Dataset, hrTablesFetchedAt: string | null): void {
  const s = getStore()
  s.transaction(() => {
    s.clear()
    s.replaceTeams(dataset.teams)
    s.replaceMetricDefs(dataset.metrics)
    s.upsertPoints(dataset.points)
    s.upsertTeamPoints(dataset.teamPoints)
    s.replaceEngineers(dataset.engineers)
    s.setMeta({ lastSyncAt: dataset.lastSyncAt, isSample: dataset.isSample, hrTablesFetchedAt })
  })
}

export function clear(): void {
  const s = getStore()
  s.transaction(() => s.clear())
}
