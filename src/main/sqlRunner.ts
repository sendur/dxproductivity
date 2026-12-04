// Raw SQL for the SQL view. Queries never touch the database file: they run on an
// in-memory copy of the synced data with salaries and compensation removed, refreshed
// whenever the data changes. Runs in a separate process (sqlWorker.ts). No Electron
// imports, so it can be unit tested.
import Database from 'better-sqlite3-multiple-ciphers'
import type { SqlResult, SqlSchema } from '../shared/types'
import { splitStatements, stripComments } from '../shared/sql'

type Db = Database.Database

/** Most rows a query returns to the window; the rest are counted, not sent. */
export const MAX_ROWS = 5000

/** Friendlier views over the copied tables. */
export const VIEWS: Record<string, string> = {
  v_engineers: `
    SELECT email,
      json_extract(data, '$.name') AS name,
      json_extract(data, '$.teamName') AS team,
      json_extract(data, '$.teamPath[0]') AS team_group,
      json_extract(data, '$.level') AS level,
      json_extract(data, '$.roleType') AS role_type,
      json_extract(data, '$.employmentType') AS employment_type,
      json_extract(data, '$.jobTitle') AS job_title,
      json_extract(data, '$.department') AS department,
      json_extract(data, '$.hireDate') AS hire_date,
      json_array_length(data, '$.promotions') AS promotions
    FROM engineers`,
  v_metric_values: `
    SELECT p.period AS week, p.email,
      json_extract(e.data, '$.name') AS engineer,
      json_extract(e.data, '$.teamName') AS team,
      json_extract(e.data, '$.level') AS level,
      json_extract(e.data, '$.roleType') AS role_type,
      m.feed_name AS feed, m.name AS metric, m.category, p.value, p.metric AS metric_key
    FROM points p
    JOIN metrics m ON m.key = p.metric
    LEFT JOIN engineers e ON e.email = p.email`,
  v_team_metric_values: `
    SELECT p.period AS week, p.team, m.feed_name AS feed, m.name AS metric, m.category,
      p.value, p.metric AS metric_key
    FROM team_points p
    JOIN metrics m ON m.key = p.metric`,
  v_promotions: `
    SELECT e.email, json_extract(e.data, '$.name') AS engineer,
      json_extract(j.value, '$.date') AS date,
      json_extract(j.value, '$.fromTitle') AS from_title,
      json_extract(j.value, '$.toTitle') AS to_title
    FROM engineers e, json_each(e.data, '$.promotions') j`,
  v_job_history: `
    SELECT e.email, json_extract(e.data, '$.name') AS engineer,
      json_extract(j.value, '$.date') AS date,
      json_extract(j.value, '$.jobTitle') AS job_title,
      json_extract(j.value, '$.department') AS department,
      json_extract(j.value, '$.division') AS division,
      json_extract(j.value, '$.location') AS location
    FROM engineers e, json_each(e.data, '$.jobHistory') j`
}

/** The tables copied for querying. App internals and saved queries are left out. */
const COPIED_TABLES = ['teams', 'metrics', 'points', 'team_points', 'engineers']

/**
 * Engineer fields copied for querying. A list of what's allowed (not of what's removed),
 * so salary, compensation history and any field added later stay out.
 */
const ENGINEER_FIELDS = [
  'email',
  'name',
  'teamId',
  'teamName',
  'teamPath',
  'bambooId',
  'jobTitle',
  'department',
  'level',
  'roleType',
  'employmentType',
  'hireDate',
  'jobHistory',
  'promotions'
]

export function withoutCompensation(json: string): string {
  const engineer = JSON.parse(json) as Record<string, unknown>
  return JSON.stringify(
    Object.fromEntries(ENGINEER_FIELDS.filter((k) => k in engineer).map((k) => [k, engineer[k]]))
  )
}

/**
 * The SQL view's data. `source` reads the encrypted database and is never given to a
 * query; queries run on `db`, an in-memory copy without salaries.
 */
export class SqlSession {
  private readonly source: Db
  private db: Db | null = null
  private version = -1

  constructor(path: string, hexKey: string) {
    const source = new Database(path, { readonly: true, fileMustExist: true })
    try {
      source.pragma("cipher='sqlcipher'")
      source.pragma(`hexkey='${hexKey.replace(/[^0-9a-f]/gi, '')}'`)
      source.prepare('SELECT count(*) FROM sqlite_master').get()
    } catch (err) {
      source.close()
      throw err
    }
    this.source = source
  }

  /** The query database, re-copied if the stored data changed since the last copy. */
  current(): Db {
    const version = this.source.pragma('data_version', { simple: true }) as number
    if (this.db && version === this.version) return this.db
    const next = copyWithoutCompensation(this.source)
    this.db?.close()
    this.db = next
    this.version = version
    return next
  }

  schema(): SqlSchema {
    return describeSchema(this.current())
  }

  query(sql: string): SqlResult {
    return runQuery(this.current(), sql)
  }

  close(): void {
    this.db?.close()
    this.source.close()
  }
}

function copyWithoutCompensation(source: Db): Db {
  const db = new Database(':memory:')
  const created = source
    .prepare(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table'
       AND name IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(COPIED_TABLES)) as { name: string; sql: string }[]
  db.transaction(() => {
    for (const { name, sql } of created) {
      db.exec(sql)
      const read = source.prepare(`SELECT * FROM ${name}`).raw(true)
      const width = read.columns().length
      const insert = db.prepare(`INSERT INTO ${name} VALUES (${Array(width).fill('?').join(', ')})`)
      const dataColumn =
        name === 'engineers' ? read.columns().findIndex((c) => c.name === 'data') : -1
      for (const row of read.iterate() as Iterable<unknown[]>) {
        if (dataColumn >= 0) row[dataColumn] = withoutCompensation(String(row[dataColumn]))
        insert.run(row)
      }
    }
    for (const [name, body] of Object.entries(VIEWS)) {
      db.exec(`CREATE VIEW ${name} AS ${body}`)
    }
  })()
  return db
}

/** Tables, views and columns (for autocomplete), plus values worth completing in quotes. */
export function describeSchema(db: Db): SqlSchema {
  const objects = db
    .prepare(
      `SELECT name, type FROM sqlite_master
       WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
       ORDER BY type = 'table', rowid`
    )
    .all() as { name: string; type: 'table' | 'view' }[]
  const tables = objects.map((o) => ({
    name: o.name,
    type: o.type,
    columns: (
      db.prepare('SELECT name, type FROM pragma_table_info(?)').all(o.name) as {
        name: string
        type: string
      }[]
    ).map((c) => ({ name: c.name, type: c.type }))
  }))
  const distinct = (sql: string): string[] =>
    (db.prepare(sql).raw(true).all() as [unknown][])
      .map((r) => r[0])
      .filter((v): v is string => typeof v === 'string' && v !== '')
  const values = [
    ...new Set([
      ...distinct('SELECT DISTINCT name FROM metrics'),
      ...distinct('SELECT DISTINCT feed_name FROM metrics'),
      ...distinct('SELECT DISTINCT category FROM metrics'),
      ...distinct('SELECT DISTINCT name FROM teams'),
      ...distinct(`SELECT DISTINCT json_extract(data, '$.level') FROM engineers`),
      ...distinct(`SELECT DISTINCT json_extract(data, '$.roleType') FROM engineers`)
    ])
  ].sort((a, b) => a.localeCompare(b))
  return { tables, values }
}

/** Runs one read-only statement and returns up to MAX_ROWS rows. */
export function runQuery(db: Db, sql: string): SqlResult {
  const statements = splitStatements(sql)
  if (statements.length === 0) throw new Error('Nothing to run')
  if (statements.length > 1) {
    throw new Error('Run one statement at a time (put the cursor in it, or select it)')
  }
  const text = statements[0].text
  if (/^pragma\b/i.test(stripComments(text).trim())) {
    throw new Error('PRAGMA statements are not allowed. Use pragma_table_info(…) in a SELECT.')
  }
  const started = performance.now()
  const stmt = db.prepare(text)
  if (!stmt.readonly || !stmt.reader) {
    throw new Error('Only read-only queries are allowed (SELECT, WITH … SELECT, EXPLAIN)')
  }
  const columns = stmt.columns().map((c) => c.name)
  const rows: (string | number | null)[][] = []
  let truncated = false
  // Stops reading once past the limit, so a huge result isn't computed in full.
  for (const row of stmt.raw(true).iterate() as Iterable<unknown[]>) {
    if (rows.length === MAX_ROWS) {
      truncated = true
      break
    }
    rows.push(row.map(cell))
  }
  return { columns, rows, truncated, ms: Math.round(performance.now() - started) }
}

function cell(value: unknown): string | number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' || typeof value === 'string') return value
  if (typeof value === 'bigint') return Number(value)
  if (Buffer.isBuffer(value)) return `<blob ${value.length} bytes>`
  return String(value)
}
