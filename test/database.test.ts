import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { openDatabase, Store } from '../src/main/database'
import type { Engineer, MetricDef } from '../src/shared/types'

const KEY = randomBytes(32).toString('hex')

function engineer(email: string, name: string): Engineer {
  return {
    email,
    name,
    teamId: 't',
    teamName: 'Payments',
    teamPath: ['Eng', 'Payments'],
    bambooId: '1',
    jobTitle: 'Engineer',
    department: '',
    level: 'L4',
    roleType: 'Backend',
    employmentType: 'Full-Time',
    hireDate: '2019-04-12',
    jobHistory: [],
    promotions: []
  }
}

const def = (key: string, grain: MetricDef['grain'] = 'engineer'): MetricDef => ({
  key,
  feedId: key.split(':')[0],
  feedName: 'Feed',
  name: key,
  category: 'Speed',
  grain
})

let dir: string
let path: string
let store: Store

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dxp-db-'))
  path = join(dir, 'test.db')
  store = new Store(openDatabase(path, KEY))
})

afterEach(() => {
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('encryption', () => {
  it('stores nothing readable on disk and rejects the wrong key', () => {
    store.transaction(() => {
      store.replaceEngineers([engineer('ava@acme.com', 'Ava Kim')])
      store.upsertPoints([
        { metric: 'f:prs', email: 'ava@acme.com', period: '2026-10-05', value: 4 }
      ])
    })
    store.db.pragma('wal_checkpoint(TRUNCATE)')
    const raw = readFileSync(path)
    expect(raw.subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3')
    for (const secret of ['ava@acme.com', 'Ava Kim', '2019-04-12']) {
      expect(raw.includes(secret)).toBe(false)
    }
    store.db.close()
    expect(() => openDatabase(path, randomBytes(32).toString('hex'))).toThrow(/not a database/)
    store = new Store(openDatabase(path, KEY))
    expect(store.getEngineers()[0].name).toBe('Ava Kim')
  })
})

describe('history', () => {
  it('adds new periods, replaces re-synced ones, and keeps the rest across reopen', () => {
    store.upsertPoints([
      { metric: 'f:prs', email: 'a', period: '2026-01-05', value: 1 },
      { metric: 'f:prs', email: 'a', period: '2026-01-12', value: 2 }
    ])
    store.upsertPoints([{ metric: 'f:prs', email: 'a', period: '2026-01-12', value: 5 }])
    store.db.close()
    store = new Store(openDatabase(path, KEY))
    expect(store.getPoints(null).map((p) => [p.period, p.value])).toEqual([
      ['2026-01-05', 1],
      ['2026-01-12', 5]
    ])
  })

  it('deletes values only for metrics that are no longer configured', () => {
    store.upsertPoints([
      { metric: 'keep:x', email: 'a', period: '2026-01-05', value: 1 },
      { metric: 'gone:x', email: 'a', period: '2026-01-05', value: 2 }
    ])
    store.upsertTeamPoints([
      { metric: 'keep:t', team: 'Web', period: '2026-01-05', value: 3 },
      { metric: 'gone:t', team: 'Web', period: '2026-01-05', value: 4 }
    ])
    store.deletePointsExcept(['keep:x', 'keep:t'])
    expect(store.getPoints(null).map((p) => p.metric)).toEqual(['keep:x'])
    expect(store.getTeamPoints(null).map((p) => p.metric)).toEqual(['keep:t'])
  })

  it('replaces a returned week, leaving other feeds, weeks and people alone', () => {
    store.upsertPoints([
      { metric: 'f1:prs', email: 'a', period: '2026-11-23', value: 1 },
      { metric: 'f1:cycle', email: 'a', period: '2026-11-23', value: 9 },
      { metric: 'f1:prs', email: 'a', period: '2026-11-16', value: 2 },
      { metric: 'f10:prs', email: 'a', period: '2026-11-23', value: 3 },
      { metric: 'f1:prs', email: 'left@x', period: '2026-11-23', value: 5 }
    ])
    store.upsertTeamPoints([{ metric: 'f1:deploys', team: 'Web', period: '2026-11-23', value: 4 }])
    store.deleteFeedPeriods('f1', ['2026-11-23'], { emails: ['a'], teams: ['Web'] })
    expect(
      store
        .getPoints(null)
        .map((p) => `${p.metric} ${p.email} ${p.period}`)
        .sort()
    ).toEqual([
      'f10:prs a 2026-11-23', // other feed untouched
      'f1:prs a 2026-11-16', // other week untouched
      'f1:prs left@x 2026-11-23' // someone DX no longer returns keeps their history
    ])
    expect(store.getTeamPoints(null)).toEqual([])
  })

  it('after a full reload, drops periods in the range that DX did not return', () => {
    store.upsertPoints([
      { metric: 'f1:prs', email: 'a', period: '2026-11-23', value: 1 },
      { metric: 'f1:prs', email: 'a', period: '2026-12-03', value: 9 }, // stored under a sync date
      { metric: 'f1:prs', email: 'a', period: '2026-01-05', value: 2 }, // older than the range
      { metric: 'f10:prs', email: 'a', period: '2026-12-03', value: 3 } // another feed
    ])
    store.upsertTeamPoints([{ metric: 'f1:deploys', team: 'Web', period: '2026-12-03', value: 4 }])
    store.deleteFeedPeriodsNotIn('f1', '2026-09-07', ['2026-11-23', '2026-11-30'])
    expect(
      store
        .getPoints(null)
        .map((p) => `${p.metric} ${p.period}`)
        .sort()
    ).toEqual(['f10:prs 2026-12-03', 'f1:prs 2026-01-05', 'f1:prs 2026-11-23'])
    expect(store.getTeamPoints(null)).toEqual([])
  })

  it('removes salaries stored by older versions when the database is opened', () => {
    const legacy = { ...engineer('ava@acme.com', 'Ava Kim'), salary: { annual: 187654 } }
    store.db
      .prepare('INSERT INTO engineers (email, data) VALUES (?, ?)')
      .run(
        legacy.email,
        JSON.stringify({ ...legacy, compensationHistory: [{ amount: 187654, reason: 'Merit' }] })
      )
    store.db.prepare("UPDATE meta SET value = '1' WHERE key = 'schema_version'").run()
    store.db.close()
    store = new Store(openDatabase(path, KEY))
    const data = (store.db.prepare('SELECT data FROM engineers').get() as { data: string }).data
    expect(data).toContain('Ava Kim')
    expect(data).not.toMatch(/187654|salary|compensation|Merit/)
    expect(store.getEngineers()[0].name).toBe('Ava Kim')
  })

  it('never stores pay fields, even when given them', () => {
    store.replaceEngineers([
      { ...engineer('a@x.com', 'A'), salary: { annual: 1 }, compensationHistory: [] } as Engineer
    ])
    const data = (store.db.prepare('SELECT data FROM engineers').get() as { data: string }).data
    expect(JSON.parse(data)).not.toHaveProperty('salary')
    expect(JSON.parse(data)).not.toHaveProperty('compensationHistory')
  })

  it('loads a window plus each metric’s latest period, even when it is older', () => {
    store.upsertPoints([
      { metric: 'fresh', email: 'a', period: '2026-09-01', value: 1 },
      { metric: 'fresh', email: 'a', period: '2026-11-01', value: 2 },
      { metric: 'stale', email: 'a', period: '2025-01-01', value: 3 },
      { metric: 'stale', email: 'a', period: '2025-06-01', value: 4 }
    ])
    const loaded = store.getPoints('2026-10-01').map((p) => `${p.metric}@${p.period}`)
    expect(loaded.sort()).toEqual(['fresh@2026-11-01', 'stale@2025-06-01'])
    expect(store.getPoints(null)).toHaveLength(4)
  })

  it('finds engineers who have stored values', () => {
    store.upsertPoints([
      { metric: 'm1', email: 'a', period: '2026-01-05', value: 1 },
      { metric: 'm2', email: 'b', period: '2026-01-05', value: 1 }
    ])
    expect(store.emailsWithPoints(['m1'])).toEqual(['a'])
  })
})

describe('metadata, teams, metrics and engineers', () => {
  it('round-trips everything and clears it', () => {
    store.transaction(() => {
      store.replaceTeams([{ id: '1', name: 'Web', path: ['Eng', 'Web'] }])
      store.replaceMetricDefs([def('f:prs'), def('d:deploys', 'team')])
      store.replaceEngineers([engineer('b@x', 'Bea'), engineer('a@x', 'Al')])
      store.setMeta({ lastSyncAt: '2026-11-30T10:00:00Z', isSample: true, hrTablesFetchedAt: null })
    })
    expect(store.getTeams()).toEqual([{ id: '1', name: 'Web', path: ['Eng', 'Web'] }])
    expect(store.getMetricDefs()).toEqual([def('f:prs'), def('d:deploys', 'team')])
    expect(store.getEngineers().map((e) => e.name)).toEqual(['Al', 'Bea'])
    expect(store.getMeta()).toEqual({
      lastSyncAt: '2026-11-30T10:00:00Z',
      isSample: true,
      hrTablesFetchedAt: null
    })
    store.clear()
    expect(store.getEngineers()).toEqual([])
    expect(store.getMeta()).toEqual({ lastSyncAt: null, isSample: false, hrTablesFetchedAt: null })
  })
})
