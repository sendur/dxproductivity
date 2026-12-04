import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { openDatabase, Store } from '../src/main/database'
import { MAX_ROWS, SqlSession } from '../src/main/sqlRunner'
import { splitStatements, statementAt } from '../src/shared/sql'
import type { Engineer } from '../src/shared/types'

const KEY = randomBytes(32).toString('hex')
let dir: string
let path: string
let store: Store

const ava: Engineer = {
  email: 'ava@x.com',
  name: 'Ava Kim',
  teamId: 't1',
  teamName: 'Web',
  teamPath: ['Eng', 'Web'],
  bambooId: '1',
  jobTitle: 'Senior Engineer',
  department: 'Eng',
  level: 'L5',
  roleType: 'Frontend',
  employmentType: 'Full-Time',
  hireDate: '2022-01-01',
  salary: {
    annual: 180000,
    currency: 'USD',
    rawAmount: 180000,
    paidPer: 'Year',
    effectiveDate: '',
    reason: ''
  },
  compensationHistory: [],
  jobHistory: [],
  promotions: [{ date: '2026-03-01', fromTitle: 'Engineer', toTitle: 'Senior Engineer' }]
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dxp-sql-'))
  path = join(dir, 'test.db')
  store = new Store(openDatabase(path, KEY))
  store.replaceMetricDefs([
    {
      key: 'f1:prs',
      feedId: 'f1',
      feedName: 'Delivery',
      name: 'Prs Merged',
      category: 'Speed',
      grain: 'engineer'
    }
  ])
  store.replaceEngineers([ava])
  store.upsertPoints([
    { metric: 'f1:prs', email: 'ava@x.com', period: '2026-11-23', value: 3 },
    { metric: 'f1:prs', email: 'ava@x.com', period: '2026-11-30', value: 5 }
  ])
  store.saveQuery({ id: 'q1', name: 'Mine', sql: 'SELECT 1', updatedAt: '2026-12-01' })
})

afterEach(() => {
  store.db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('SQL runner', () => {
  it('queries the friendly views', () => {
    const sql = new SqlSession(path, KEY)
    const r = sql.query(
      `SELECT week, engineer, team, level, metric, value FROM v_metric_values ORDER BY week;`
    )
    expect(r.columns).toEqual(['week', 'engineer', 'team', 'level', 'metric', 'value'])
    expect(r.rows).toEqual([
      ['2026-11-23', 'Ava Kim', 'Web', 'L5', 'Prs Merged', 3],
      ['2026-11-30', 'Ava Kim', 'Web', 'L5', 'Prs Merged', 5]
    ])
    expect(sql.query('SELECT to_title, date FROM v_promotions').rows).toEqual([
      ['Senior Engineer', '2026-03-01']
    ])
    expect(sql.query('SELECT level, team_group FROM v_engineers').rows).toEqual([['L5', 'Eng']])
    sql.close()
  })

  it('refuses anything that writes, attaches or sets pragmas', () => {
    const sql = new SqlSession(path, KEY)
    for (const statement of [
      'DELETE FROM points',
      "UPDATE engineers SET data = '{}'",
      'DROP TABLE points',
      "INSERT INTO meta VALUES ('a', 'b')",
      "ATTACH DATABASE '/tmp/x.db' AS x",
      'CREATE TEMP TABLE t (a)',
      'DROP VIEW v_engineers',
      "PRAGMA hexkey = '00'",
      '  -- comment\n pragma table_info(points)',
      'VACUUM'
    ]) {
      expect(() => sql.query(statement), statement).toThrow()
    }
    expect(() => sql.query('SELECT 1; DELETE FROM points')).toThrow(/one statement/)
    expect(sql.query('SELECT count(*) FROM points').rows).toEqual([[2]])
    sql.close()
  })

  it('stops at the row limit', () => {
    const sql = new SqlSession(path, KEY)
    const r = sql.query(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n`
    )
    expect(r.rows).toHaveLength(MAX_ROWS)
    expect(r.truncated).toBe(true)
    sql.close()
  })

  it('describes tables and views for autocomplete, hiding app internals', () => {
    const sql = new SqlSession(path, KEY)
    const schema = sql.schema()
    const names = schema.tables.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['points', 'engineers', 'v_metric_values']))
    expect(names).not.toContain('meta')
    expect(names).not.toContain('saved_queries')
    expect(
      schema.tables.find((t) => t.name === 'v_metric_values')!.columns.map((c) => c.name)
    ).toContain('engineer')
    expect(schema.values).toEqual(expect.arrayContaining(['Prs Merged', 'Delivery', 'Speed', 'L5']))
    sql.close()
  })

  it('never exposes salaries or compensation, in any table or view', () => {
    store.replaceEngineers([
      {
        ...ava,
        compensationHistory: [
          {
            startDate: '2025-01-01',
            amount: 170000,
            currency: 'USD',
            paidPer: 'Year',
            annual: 170000,
            reason: 'Merit',
            type: 'Salary'
          }
        ]
      }
    ])
    const sql = new SqlSession(path, KEY)
    const everything = sql
      .schema()
      .tables.map((t) => JSON.stringify(sql.query(`SELECT * FROM ${t.name}`)))
      .join('\n')
    expect(everything).toContain('Ava Kim')
    expect(everything).not.toMatch(/180000|170000|salary|compensation|Merit/i)
    expect(sql.schema().tables.map((t) => t.name)).not.toContain('v_compensation')
    expect(sql.query("SELECT json_extract(data, '$.jobTitle') FROM engineers").rows).toEqual([
      ['Senior Engineer']
    ])
    sql.close()
  })

  it('picks up new data after a sync', () => {
    const sql = new SqlSession(path, KEY)
    expect(sql.query('SELECT count(*) FROM points').rows).toEqual([[2]])
    store.upsertPoints([{ metric: 'f1:prs', email: 'ava@x.com', period: '2026-12-07', value: 1 }])
    expect(sql.query('SELECT count(*) FROM points').rows).toEqual([[3]])
    sql.close()
  })

  it('saves, lists and deletes queries', () => {
    store.saveQuery({ id: 'q2', name: 'another', sql: 'SELECT 2', updatedAt: '2026-12-02' })
    store.saveQuery({ id: 'q1', name: 'Mine', sql: 'SELECT 11', updatedAt: '2026-12-03' })
    expect(store.getSavedQueries().map((q) => [q.name, q.sql])).toEqual([
      ['another', 'SELECT 2'],
      ['Mine', 'SELECT 11']
    ])
    store.clear() // deleting synced data keeps saved queries
    store.deleteQuery('q2')
    expect(store.getSavedQueries().map((q) => q.id)).toEqual(['q1'])
  })
})

describe('statement splitting', () => {
  it('splits on semicolons outside quotes and comments', () => {
    const sql = "SELECT 'a;b' AS x; -- c;d\nSELECT 2 /* ; */;\n\n"
    expect(splitStatements(sql).map((s) => s.text)).toEqual([
      "SELECT 'a;b' AS x",
      '-- c;d\nSELECT 2 /* ; */'
    ])
  })
  it('finds the statement under the cursor', () => {
    const sql = 'SELECT 1;\nSELECT 2;\n'
    expect(statementAt(sql, 3)).toBe('SELECT 1')
    expect(statementAt(sql, 12)).toBe('SELECT 2')
    expect(statementAt(sql, sql.length)).toBe('SELECT 2')
  })
})
