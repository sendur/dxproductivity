// Raw SQL over the local database, for the SQL view. Runs on its own read-only connection
// (inside a worker thread, see sqlWorker.ts), so queries can't change or delete data. No
// Electron imports, so it can be unit tested.
import Database from 'better-sqlite3-multiple-ciphers'
import type { SqlResult, SqlSchema } from '../shared/types'
import { splitStatements, stripComments } from '../shared/sql'

type Db = Database.Database

/** Most rows a query returns to the window; the rest are counted, not sent. */
export const MAX_ROWS = 5000

/**
 * Friendlier views over the stored tables. They're TEMP, so they exist only on the
 * read-only connection and are never written to the database file.
 */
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
      json_extract(data, '$.salary.annual') AS salary_annual,
      json_extract(data, '$.salary.currency') AS salary_currency,
      json_array_length(data, '$.promotions') AS promotions
    FROM main.engineers`,
  v_metric_values: `
    SELECT p.period AS week, p.email,
      json_extract(e.data, '$.name') AS engineer,
      json_extract(e.data, '$.teamName') AS team,
      json_extract(e.data, '$.level') AS level,
      json_extract(e.data, '$.roleType') AS role_type,
      m.feed_name AS feed, m.name AS metric, m.category, p.value, p.metric AS metric_key
    FROM main.points p
    JOIN main.metrics m ON m.key = p.metric
    LEFT JOIN main.engineers e ON e.email = p.email`,
  v_team_metric_values: `
    SELECT p.period AS week, p.team, m.feed_name AS feed, m.name AS metric, m.category,
      p.value, p.metric AS metric_key
    FROM main.team_points p
    JOIN main.metrics m ON m.key = p.metric`,
  v_promotions: `
    SELECT e.email, json_extract(e.data, '$.name') AS engineer,
      json_extract(j.value, '$.date') AS date,
      json_extract(j.value, '$.fromTitle') AS from_title,
      json_extract(j.value, '$.toTitle') AS to_title
    FROM main.engineers e, json_each(e.data, '$.promotions') j`,
  v_compensation: `
    SELECT e.email, json_extract(e.data, '$.name') AS engineer,
      json_extract(j.value, '$.startDate') AS start_date,
      json_extract(j.value, '$.amount') AS amount,
      json_extract(j.value, '$.currency') AS currency,
      json_extract(j.value, '$.paidPer') AS paid_per,
      json_extract(j.value, '$.annual') AS annual,
      json_extract(j.value, '$.reason') AS reason,
      json_extract(j.value, '$.type') AS type
    FROM main.engineers e, json_each(e.data, '$.compensationHistory') j`,
  v_job_history: `
    SELECT e.email, json_extract(e.data, '$.name') AS engineer,
      json_extract(j.value, '$.date') AS date,
      json_extract(j.value, '$.jobTitle') AS job_title,
      json_extract(j.value, '$.department') AS department,
      json_extract(j.value, '$.division') AS division,
      json_extract(j.value, '$.location') AS location
    FROM main.engineers e, json_each(e.data, '$.jobHistory') j`
}

/** Tables kept out of the SQL view: app internals and saved queries. */
const HIDDEN_TABLES = new Set(['meta', 'saved_queries'])

/** Opens the database read-only with its key and adds the views. */
export function openReadonly(path: string, hexKey: string): Db {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    db.pragma("cipher='sqlcipher'")
    db.pragma(`hexkey='${hexKey.replace(/[^0-9a-f]/gi, '')}'`)
    db.prepare('SELECT count(*) FROM sqlite_master').get()
    for (const [name, body] of Object.entries(VIEWS)) {
      db.exec(`CREATE TEMP VIEW IF NOT EXISTS ${name} AS ${body}`)
    }
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

/** Tables, views and columns (for autocomplete), plus values worth completing in quotes. */
export function describeSchema(db: Db): SqlSchema {
  const objects = db
    .prepare(
      `SELECT name, 'view' AS type FROM temp.sqlite_master WHERE type = 'view'
       UNION ALL
       SELECT name, type FROM main.sqlite_master
       WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'`
    )
    .all() as { name: string; type: 'table' | 'view' }[]
  const tables = objects
    .filter((o) => !HIDDEN_TABLES.has(o.name))
    .map((o) => ({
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
      ...distinct('SELECT DISTINCT name FROM main.metrics'),
      ...distinct('SELECT DISTINCT feed_name FROM main.metrics'),
      ...distinct('SELECT DISTINCT category FROM main.metrics'),
      ...distinct('SELECT DISTINCT name FROM main.teams'),
      ...distinct(`SELECT DISTINCT json_extract(data, '$.level') FROM main.engineers`),
      ...distinct(`SELECT DISTINCT json_extract(data, '$.roleType') FROM main.engineers`)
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
