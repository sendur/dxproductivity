// Runs SQL-view queries in a separate utility process with a time limit. A process (not a
// worker thread) because SQLite can't be interrupted from JavaScript: stopping a runaway
// query means killing the process that runs it.
import { utilityProcess, type UtilityProcess } from 'electron'
import workerPath from './sqlWorker?modulePath'
import { getOrCreateDbKey, userDataFile } from './secureStore'
import { getStore, DB_FILE } from './dataStore'
import type { SqlResult, SqlSchema } from '../shared/types'

/** Queries running longer than this are stopped. */
export const QUERY_TIMEOUT_MS = 60_000

interface Pending {
  child: UtilityProcess
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

let child: UtilityProcess | null = null
let nextId = 1
const pending = new Map<number, Pending>()

function getChild(): UtilityProcess {
  if (child) return child
  getStore() // creates or migrates the database before the read-only connection opens it
  const c = utilityProcess.fork(workerPath, [], { serviceName: 'SQL queries', stdio: 'ignore' })
  // The key goes over the process's private message channel, never on disk or argv.
  c.postMessage({ kind: 'init', path: userDataFile(DB_FILE), key: getOrCreateDbKey() })
  c.on('message', (msg: { id: number; ok: boolean; result?: unknown; error?: string }) => {
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.result)
    else p.reject(new Error(msg.error))
  })
  c.on('exit', () => {
    if (child === c) child = null
    rejectAll(c, new Error('The query process stopped unexpectedly'))
  })
  child = c
  return c
}

function request<T>(kind: 'schema' | 'query', sql?: string): Promise<T> {
  const c = getChild()
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (child === c) stop(`Query stopped after ${QUERY_TIMEOUT_MS / 1000} seconds`)
    }, QUERY_TIMEOUT_MS)
    pending.set(id, { child: c, resolve: resolve as (v: unknown) => void, reject, timer })
    c.postMessage({ id, kind, sql })
  })
}

export function getSchema(): Promise<SqlSchema> {
  return request<SqlSchema>('schema')
}

export function run(sql: string): Promise<SqlResult> {
  if (typeof sql !== 'string' || sql.length > 100_000) {
    return Promise.reject(new Error('Query is too long'))
  }
  return request<SqlResult>('query', sql)
}

/** Stops whatever is running (the next query starts a fresh process). */
export function stop(reason = 'Query stopped'): void {
  const c = child
  if (!c) return
  child = null
  rejectAll(c, new Error(reason))
  c.kill()
}

/** Fails the requests sent to one process (not those sent to a newer one). */
function rejectAll(c: UtilityProcess, err: Error): void {
  for (const [id, p] of pending) {
    if (p.child !== c) continue
    clearTimeout(p.timer)
    p.reject(err)
    pending.delete(id)
  }
}
