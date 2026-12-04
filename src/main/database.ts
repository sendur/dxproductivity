// Encrypted local database (SQLite + SQLCipher). No Electron imports, so it can be unit
// tested; dataStore.ts supplies the file path and the Keychain-protected key.
import Database from 'better-sqlite3-multiple-ciphers'
import type {
  Engineer,
  MetricDef,
  SavedQuery,
  MetricPoint,
  TeamInfo,
  TeamMetricPoint
} from '../shared/types'

export type Db = Database.Database

const SCHEMA_VERSION = 2

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS teams (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS metrics (
    key TEXT PRIMARY KEY, feed_id TEXT NOT NULL, feed_name TEXT NOT NULL, name TEXT NOT NULL,
    category TEXT NOT NULL, grain TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS points (
    metric TEXT NOT NULL, email TEXT NOT NULL, period TEXT NOT NULL, value REAL NOT NULL,
    PRIMARY KEY (metric, email, period)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS points_period ON points (period);
  CREATE TABLE IF NOT EXISTS team_points (
    metric TEXT NOT NULL, team TEXT NOT NULL, period TEXT NOT NULL, value REAL NOT NULL,
    PRIMARY KEY (metric, team, period)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS team_points_period ON team_points (period);
  CREATE TABLE IF NOT EXISTS engineers (email TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS saved_queries (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, sql TEXT NOT NULL, updated_at TEXT NOT NULL
  );
`

/**
 * Opens (or creates) the database encrypted with a 32-byte hex key. Throws SQLITE_NOTADB
 * if the file exists but the key is wrong or the file is damaged.
 */
export function openDatabase(path: string, hexKey: string): Db {
  const db = new Database(path)
  try {
    db.pragma("cipher='sqlcipher'")
    db.pragma(`hexkey='${hexKey.replace(/[^0-9a-f]/gi, '')}'`)
    // The first real read is what verifies the key.
    db.prepare('SELECT count(*) FROM sqlite_master').get()
    db.pragma('journal_mode = WAL')
    // Deleted or overwritten content is zeroed in the file, not just marked free.
    db.pragma('secure_delete = ON')
    db.exec(SCHEMA)
    const stored = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
      { value: string } | undefined
    if (stored && Number(stored.value) < 2) removeSalaries(db)
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      'schema_version',
      String(SCHEMA_VERSION)
    )
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

/** Engineer fields that hold pay. Versions before 2 stored them; they're never kept now. */
const PAY_FIELDS = ['salary', 'compensationHistory']

/**
 * Version 2: the app no longer pulls salary information. Removes what earlier versions
 * stored, then rewrites the file so no copy is left in free pages or the WAL.
 */
function removeSalaries(db: Db): void {
  const paths = PAY_FIELDS.map((f) => `'$.${f}'`).join(', ')
  db.prepare(`UPDATE engineers SET data = json_remove(data, ${paths})`).run()
  db.pragma('wal_checkpoint(TRUNCATE)')
  db.exec('VACUUM')
  db.pragma('wal_checkpoint(TRUNCATE)')
}

export interface Meta {
  lastSyncAt: string | null
  isSample: boolean
  hrTablesFetchedAt: string | null
}

/**
 * Which periods to load: everything since a date, plus each metric's most recent period
 * even when it is older (so "Latest period" always has data). null = all history.
 */
export type Since = string | null

/** Typed access to the tables. Every write helper runs inside the caller's transaction. */
export class Store {
  constructor(readonly db: Db) {}

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  getMeta(): Meta {
    const rows = this.db.prepare('SELECT key, value FROM meta').all() as {
      key: string
      value: string | null
    }[]
    const m = new Map(rows.map((r) => [r.key, r.value]))
    return {
      lastSyncAt: m.get('lastSyncAt') ?? null,
      isSample: m.get('isSample') === '1',
      hrTablesFetchedAt: m.get('hrTablesFetchedAt') ?? null
    }
  }

  setMeta(patch: Partial<Meta>): void {
    const set = this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
    for (const [key, value] of Object.entries(patch)) {
      set.run(key, typeof value === 'boolean' ? (value ? '1' : '0') : value)
    }
  }

  getTeams(): TeamInfo[] {
    return (
      this.db.prepare('SELECT id, name, path FROM teams ORDER BY name').all() as {
        id: string
        name: string
        path: string
      }[]
    ).map((r) => ({ id: r.id, name: r.name, path: JSON.parse(r.path) }))
  }

  replaceTeams(teams: TeamInfo[]): void {
    this.db.prepare('DELETE FROM teams').run()
    const insert = this.db.prepare('INSERT OR REPLACE INTO teams (id, name, path) VALUES (?, ?, ?)')
    for (const t of teams) insert.run(t.id, t.name, JSON.stringify(t.path))
  }

  getMetricDefs(): MetricDef[] {
    return (
      this.db
        .prepare(
          'SELECT key, feed_id, feed_name, name, category, grain FROM metrics ORDER BY rowid'
        )
        .all() as Record<string, string>[]
    ).map((r) => ({
      key: r.key,
      feedId: r.feed_id,
      feedName: r.feed_name,
      name: r.name,
      category: r.category as MetricDef['category'],
      grain: r.grain as MetricDef['grain']
    }))
  }

  replaceMetricDefs(defs: MetricDef[]): void {
    this.db.prepare('DELETE FROM metrics').run()
    const insert = this.db.prepare(
      'INSERT OR REPLACE INTO metrics (key, feed_id, feed_name, name, category, grain) VALUES (?, ?, ?, ?, ?, ?)'
    )
    for (const d of defs) insert.run(d.key, d.feedId, d.feedName, d.name, d.category, d.grain)
  }

  /** Inserts new periods and replaces values for periods already stored. */
  upsertPoints(points: MetricPoint[]): void {
    const upsert = this.db.prepare(
      'INSERT OR REPLACE INTO points (metric, email, period, value) VALUES (?, ?, ?, ?)'
    )
    for (const p of points) upsert.run(p.metric, p.email, p.period, p.value)
  }

  upsertTeamPoints(points: TeamMetricPoint[]): void {
    const upsert = this.db.prepare(
      'INSERT OR REPLACE INTO team_points (metric, team, period, value) VALUES (?, ?, ?, ?)'
    )
    for (const p of points) upsert.run(p.metric, p.team, p.period, p.value)
  }

  /**
   * Before a re-fetched week is stored: removes the feed's values for those periods, for
   * the engineers (emails) and teams DX returned, so values DX no longer reports don't
   * linger. Anyone DX no longer returns (e.g. people who have left) keeps their history.
   */
  deleteFeedPeriods(
    feedId: string,
    periods: string[],
    returned: { emails: string[]; teams: string[] }
  ): void {
    if (periods.length === 0) return
    const prefix = `${feedId}:`
    const targets: [string, string, string[]][] = [
      ['points', 'email', returned.emails],
      ['team_points', 'team', returned.teams]
    ]
    for (const [table, idColumn, ids] of targets) {
      if (ids.length === 0) continue
      this.db
        .prepare(
          `DELETE FROM ${table} WHERE substr(metric, 1, length(?)) = ?
             AND period IN (SELECT value FROM json_each(?))
             AND ${idColumn} IN (SELECT value FROM json_each(?))`
        )
        .run(
          prefix,
          prefix,
          JSON.stringify([...new Set(periods)]),
          JSON.stringify([...new Set(ids)])
        )
    }
  }

  /**
   * After a full reload: removes the feed's values from `since` onward whose period DX
   * didn't return in the reload (`keep`), such as entries stored under a sync date.
   */
  deleteFeedPeriodsNotIn(feedId: string, since: string, keep: string[]): void {
    const prefix = `${feedId}:`
    for (const table of ['points', 'team_points']) {
      this.db
        .prepare(
          `DELETE FROM ${table} WHERE substr(metric, 1, length(?)) = ?
             AND period >= ? AND period NOT IN (SELECT value FROM json_each(?))`
        )
        .run(prefix, prefix, since, JSON.stringify([...new Set(keep)]))
    }
  }

  /** Drops stored values for metrics that no longer exist (e.g. a removed feed). */
  deletePointsExcept(liveMetricKeys: string[]): void {
    const keys = JSON.stringify(liveMetricKeys)
    for (const table of ['points', 'team_points']) {
      this.db
        .prepare(`DELETE FROM ${table} WHERE metric NOT IN (SELECT value FROM json_each(?))`)
        .run(keys)
    }
  }

  getPoints(since: Since): MetricPoint[] {
    return this.select('points', 'email', since) as MetricPoint[]
  }

  getTeamPoints(since: Since): TeamMetricPoint[] {
    return this.select('team_points', 'team', since) as TeamMetricPoint[]
  }

  private select(table: string, idColumn: string, since: Since): unknown[] {
    const columns = `metric, ${idColumn}, period, value`
    if (since === null) return this.db.prepare(`SELECT ${columns} FROM ${table}`).all()
    return this.db
      .prepare(
        `SELECT ${columns} FROM ${table} WHERE period >= ?
         UNION
         SELECT p.metric, p.${idColumn}, p.period, p.value FROM ${table} p
         JOIN (SELECT metric, MAX(period) AS latest FROM ${table} GROUP BY metric) l
           ON l.metric = p.metric AND l.latest = p.period`
      )
      .all(since)
  }

  /** Every engineer with stored values for any of these metrics. */
  emailsWithPoints(metricKeys: string[]): string[] {
    return (
      this.db
        .prepare(
          'SELECT DISTINCT email FROM points WHERE metric IN (SELECT value FROM json_each(?))'
        )
        .all(JSON.stringify(metricKeys)) as { email: string }[]
    ).map((r) => r.email)
  }

  getEngineers(): Engineer[] {
    return (this.db.prepare('SELECT data FROM engineers').all() as { data: string }[])
      .map((r) => JSON.parse(r.data) as Engineer)
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  replaceEngineers(engineers: Engineer[]): void {
    this.db.prepare('DELETE FROM engineers').run()
    const insert = this.db.prepare('INSERT OR REPLACE INTO engineers (email, data) VALUES (?, ?)')
    for (const e of engineers) {
      // Never stores pay, even from data written by an older version (e.g. its JSON files).
      const record = { ...e } as Record<string, unknown>
      for (const field of PAY_FIELDS) delete record[field]
      insert.run(e.email, JSON.stringify(record))
    }
  }

  // ---- Saved SQL queries (kept when synced data is deleted) ----

  getSavedQueries(): SavedQuery[] {
    return this.db
      .prepare(
        'SELECT id, name, sql, updated_at AS updatedAt FROM saved_queries ORDER BY name COLLATE NOCASE'
      )
      .all() as SavedQuery[]
  }

  saveQuery(query: SavedQuery): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO saved_queries (id, name, sql, updated_at) VALUES (?, ?, ?, ?)'
      )
      .run(query.id, query.name, query.sql, query.updatedAt)
  }

  deleteQuery(id: string): void {
    this.db.prepare('DELETE FROM saved_queries WHERE id = ?').run(id)
  }

  deleteAllQueries(): void {
    this.db.prepare('DELETE FROM saved_queries').run()
  }

  clear(): void {
    for (const table of ['teams', 'metrics', 'points', 'team_points', 'engineers']) {
      this.db.prepare(`DELETE FROM ${table}`).run()
    }
    this.setMeta({ lastSyncAt: null, isSample: false, hrTablesFetchedAt: null })
  }
}
