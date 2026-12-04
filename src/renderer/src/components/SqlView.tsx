import { useCallback, useEffect, useRef, useState } from 'react'
import { SqlEditor, type SqlEditorHandle } from './SqlEditor'
import { toCsv } from '../utils/analytics'
import { statementAt } from '../../../shared/sql'
import type { SavedQuery, SqlResult, SqlSchema } from '../../../shared/types'

const EXAMPLES: { name: string; sql: string }[] = [
  {
    name: 'What’s in the database',
    sql: `-- Every metric with how many weeks and engineers it covers
SELECT feed, metric, category,
  count(DISTINCT week) AS weeks, min(week) AS first_week, max(week) AS last_week,
  count(DISTINCT email) AS engineers
FROM v_metric_values
GROUP BY feed, metric, category
ORDER BY feed, metric;`
  },
  {
    name: 'Weekly trend for one metric',
    sql: `-- Type inside the quotes to pick a metric name
SELECT week, round(avg(value), 2) AS average, round(sum(value), 2) AS total,
  count(*) AS engineers
FROM v_metric_values
WHERE metric = 'Prs Merged'
GROUP BY week
ORDER BY week;`
  },
  {
    name: 'Team averages, last 12 weeks',
    sql: `SELECT team, metric, round(avg(value), 2) AS average, count(DISTINCT email) AS engineers
FROM v_metric_values
WHERE week >= date('now', '-84 days')
GROUP BY team, metric
ORDER BY team, metric;`
  },
  {
    name: 'Level vs. metric, last 90 days',
    sql: `SELECT e.level, count(DISTINCT e.email) AS engineers,
  round(avg(e.salary_annual)) AS avg_salary,
  round(avg(v.value), 2) AS avg_prs_merged
FROM v_engineers e
JOIN v_metric_values v ON v.email = e.email
WHERE v.metric = 'Prs Merged' AND v.week >= date('now', '-90 days')
GROUP BY e.level
ORDER BY e.level;`
  },
  {
    name: 'Promotions, last 12 months',
    sql: `SELECT p.date, p.engineer, p.from_title, p.to_title, e.team
FROM v_promotions p
JOIN v_engineers e ON e.email = p.email
WHERE p.date >= date('now', '-1 year')
ORDER BY p.date DESC;`
  },
  {
    name: 'Team DORA by week',
    sql: `SELECT week, team, metric, value
FROM v_team_metric_values
WHERE category = 'DORA'
ORDER BY week DESC, team, metric
LIMIT 500;`
  }
]

/** Columns blurred by "Hide compensation". */
const COMP_COLUMN = /salary|annual|amount|compensation/i

// Kept while the app is open, so switching views doesn't lose the draft.
let draft = {
  text: EXAMPLES[0].sql,
  baseline: EXAMPLES[0].sql,
  savedId: null as string | null,
  name: ''
}

export function SqlView(): React.JSX.Element {
  const editor = useRef<SqlEditorHandle | null>(null)
  const [schema, setSchema] = useState<SqlSchema | null>(null)
  const [saved, setSaved] = useState<SavedQuery[]>([])
  const [savedId, setSavedId] = useState<string | null>(draft.savedId)
  const [name, setName] = useState(draft.name)
  const [text, setText] = useState(draft.text)
  // The text as last opened or saved; edits after that count as unsaved changes.
  const [baseline, setBaseline] = useState(draft.baseline)
  const [result, setResult] = useState<SqlResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [openTables, setOpenTables] = useState<Set<string>>(new Set())

  const current = saved.find((q) => q.id === savedId) ?? null
  const dirty = text !== baseline || (current !== null && current.name !== name.trim())

  useEffect(() => {
    draft = { text, baseline, savedId, name }
  }, [text, baseline, savedId, name])

  const loadSchema = useCallback(() => {
    window.api.sql
      .schema()
      .then(setSchema)
      .catch((err: Error) => setError(err.message))
  }, [])

  useEffect(() => {
    loadSchema()
    window.api.sql.listSaved().then(setSaved)
    return window.api.data.onUpdated(loadSchema)
  }, [loadSchema])

  const flash = (message: string): void => {
    setNotice(message)
    setTimeout(() => setNotice(null), 2500)
  }

  const run = async (): Promise<void> => {
    const ed = editor.current
    if (!ed || running) return
    const { selection, cursor } = ed.selectionOrCursor()
    const statement = selection ?? statementAt(ed.getText(), cursor)
    if (!statement) return
    setRunning(true)
    setError(null)
    try {
      setResult(await window.api.sql.run(statement))
    } catch (err) {
      setResult(null)
      setError(cleanError(err))
    } finally {
      setRunning(false)
    }
  }

  const open = (sql: string, id: string | null, queryName: string): void => {
    if (dirty && !confirm('Discard your changes to the current query?')) return
    editor.current?.setText(sql)
    setText(sql)
    setBaseline(sql)
    setSavedId(id)
    setName(queryName)
    setResult(null)
    setError(null)
    editor.current?.focus()
  }

  const save = async (asNew: boolean): Promise<void> => {
    const queryName = name.trim()
    if (!queryName) {
      setError('Give the query a name first (the box at the top left).')
      document.querySelector<HTMLInputElement>('.sql-name')?.focus()
      return
    }
    // Saving under another saved query's name replaces that query.
    const sameName = saved.find(
      (q) => q.name.toLowerCase() === queryName.toLowerCase() && (asNew || q.id !== savedId)
    )
    if (sameName && !confirm(`Replace the saved query "${sameName.name}"?`)) return
    try {
      const q = await window.api.sql.save({
        id: sameName?.id ?? (asNew ? undefined : (savedId ?? undefined)),
        name: queryName,
        sql: editor.current?.getText() ?? text
      })
      setSaved(await window.api.sql.listSaved())
      setSavedId(q.id)
      setName(q.name)
      setBaseline(q.sql)
      flash('Saved ✓')
    } catch (err) {
      setError(cleanError(err))
    }
  }

  const remove = async (q: SavedQuery): Promise<void> => {
    if (!confirm(`Delete the saved query "${q.name}"?`)) return
    await window.api.sql.deleteSaved(q.id)
    setSaved(await window.api.sql.listSaved())
    if (savedId === q.id) setSavedId(null)
  }

  const exportCsv = (): void => {
    if (!result) return
    window.api.exportCsv(`${name.trim() || 'query'}.csv`, toCsv(result.columns, result.rows))
  }

  const insert = (word: string): void => {
    const ed = editor.current
    if (!ed) return
    const { cursor } = ed.selectionOrCursor()
    const t = ed.getText()
    const next = t.slice(0, cursor) + word + t.slice(cursor)
    ed.setText(next)
    setText(next)
    ed.focus()
  }

  return (
    <div className="sql-layout">
      <aside className="sql-side card">
        <div className="sql-side-section">
          <div className="sql-side-title">
            Saved queries
            <button className="btn small" onClick={() => open('', null, '')}>
              + New
            </button>
          </div>
          {saved.length === 0 && <p className="muted small">None yet. Write a query and Save.</p>}
          {saved.map((q) => (
            <div key={q.id} className={`sql-item${q.id === savedId ? ' active' : ''}`}>
              <button className="sql-item-open" onClick={() => open(q.sql, q.id, q.name)}>
                {q.name}
              </button>
              <button
                className="sql-item-delete"
                aria-label={`Delete ${q.name}`}
                title="Delete"
                onClick={() => remove(q)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <div className="sql-side-section">
          <div className="sql-side-title">Examples</div>
          {EXAMPLES.map((ex) => (
            <div key={ex.name} className="sql-item">
              <button className="sql-item-open" onClick={() => open(ex.sql, null, '')}>
                {ex.name}
              </button>
            </div>
          ))}
        </div>
        <div className="sql-side-section">
          <div className="sql-side-title">Tables</div>
          {schema?.tables.map((t) => (
            <div key={t.name} className="sql-table">
              <div className="sql-table-row">
                <button
                  className="sql-caret"
                  aria-label={`Show columns of ${t.name}`}
                  onClick={() =>
                    setOpenTables((s) => {
                      const n = new Set(s)
                      if (n.has(t.name)) n.delete(t.name)
                      else n.add(t.name)
                      return n
                    })
                  }
                >
                  {openTables.has(t.name) ? '▾' : '▸'}
                </button>
                <button className="sql-item-open mono" onClick={() => insert(t.name)}>
                  {t.name}
                </button>
                <span className="muted small">{t.type}</span>
              </div>
              {openTables.has(t.name) && (
                <div className="sql-columns">
                  {t.columns.map((c) => (
                    <button key={c.name} className="mono" onClick={() => insert(c.name)}>
                      {c.name}
                      {c.type && <span className="muted"> {c.type.toLowerCase()}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </aside>

      <section className="sql-main">
        <div className="toolbar">
          <input
            className="sql-name"
            type="text"
            placeholder="Untitled query"
            aria-label="Query name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn" onClick={() => save(false)} disabled={!dirty && !!savedId}>
            Save
          </button>
          {savedId && (
            <button className="btn" onClick={() => save(true)}>
              Save as new
            </button>
          )}
          {notice && <span className="saved-flash">{notice}</span>}
          <span className="spacer" />
          {running ? (
            <button className="btn" onClick={() => window.api.sql.stop()}>
              Stop
            </button>
          ) : null}
          <button className="btn primary" onClick={run} disabled={running}>
            {running ? 'Running…' : 'Run'} <kbd>{isMac() ? '⌘' : 'Ctrl'}↵</kbd>
          </button>
        </div>

        <div className="sql-editor-wrap">
          <SqlEditor
            initial={draft.text}
            schema={schema}
            onRun={run}
            onChange={setText}
            handleRef={editor}
          />
        </div>
        <p className="muted small sql-hint">
          Read-only. Runs the statement under the cursor, or the selected text. Autocomplete
          suggests tables and columns as you type (Ctrl+Space to open it); inside quotes it suggests
          metric, team and level names. Start with the <span className="mono">v_</span> views.
        </p>

        <div className="card sql-results">
          <div className="card-header">
            <h2>Results</h2>
            <span className="muted">
              {result &&
                `${result.rows.length.toLocaleString()}${result.truncated ? '+' : ''} rows · ${result.ms} ms${
                  result.truncated
                    ? ` · showing the first ${result.rows.length.toLocaleString()}`
                    : ''
                }`}
            </span>
            <span className="spacer" />
            <button className="btn small" onClick={exportCsv} disabled={!result?.rows.length}>
              Export CSV
            </button>
          </div>
          {error && <div className="sql-error">{error}</div>}
          {!error && !result && <p className="muted">Run a query to see results here.</p>}
          {result && result.columns.length === 0 && <p className="muted">No columns returned.</p>}
          {result && result.columns.length > 0 && (
            <div className="table-wrap sql-table-wrap">
              <table>
                <thead>
                  <tr>
                    {result.columns.map((c, i) => (
                      <th key={i} className={isNumeric(result, i) ? 'num' : ''}>
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, r) => (
                    <tr key={r}>
                      {row.map((v, i) => (
                        <td
                          key={i}
                          className={[
                            typeof v === 'number' ? 'num' : '',
                            COMP_COLUMN.test(result.columns[i]) ? 'comp' : ''
                          ].join(' ')}
                        >
                          {v === null ? <span className="muted">NULL</span> : String(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {result.rows.length === 0 && <p className="muted">No rows.</p>}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

function isNumeric(result: SqlResult, column: number): boolean {
  const first = result.rows.find((r) => r[column] !== null)
  return typeof first?.[column] === 'number'
}

function isMac(): boolean {
  return navigator.userAgent.includes('Mac')
}

/** Electron prefixes errors from the main process with the IPC channel; drop that. */
function cleanError(err: unknown): string {
  return String((err as Error)?.message ?? err).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    ''
  )
}
