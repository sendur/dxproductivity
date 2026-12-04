import { app, utilityProcess } from 'electron'
import { randomBytes } from 'crypto'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDatabase } from './database'
import sqlWorkerPath from './sqlWorker?modulePath'

/**
 * `--self-test`: checks that the packaged app can create, encrypt and reopen a database with
 * its SQLite module, then exits without opening a window or touching user data. Used by the
 * release build, since the app's fuses block running it as plain Node.
 */
export async function runSelfTest(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'dxproductivity-selftest-'))
  try {
    const path = join(dir, 'test.db')
    const key = randomBytes(32).toString('hex')
    const db = openDatabase(path, key)
    db.prepare("INSERT INTO meta (key, value) VALUES ('probe', 'self-test-marker')").run()
    db.prepare('INSERT INTO engineers (email, data) VALUES (?, ?)').run(
      'probe@example.com',
      JSON.stringify({ email: 'probe@example.com', name: 'Probe', salary: { annual: 123456 } })
    )
    const { v } = db.prepare('SELECT sqlite_version() AS v').get() as { v: string }
    db.close()
    if (readFileSync(path).includes('self-test-marker'))
      throw new Error('database is not encrypted')
    const reopened = openDatabase(path, key)
    reopened.close()
    await checkSqlProcess(path, key)
    console.log(
      `self-test ok: Electron ${process.versions.electron}, SQLite ${v}, encrypted, SQL view read-only without salaries`
    )
    app.exit(0)
  } catch (err) {
    console.error('self-test failed:', err)
    app.exit(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The SQL view's query process starts from the packaged app, reads, and refuses writes. */
async function checkSqlProcess(path: string, key: string): Promise<void> {
  const child = utilityProcess.fork(sqlWorkerPath, [], { stdio: 'ignore' })
  const ask = (
    id: number,
    sql: string
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SQL process did not answer')), 15_000)
      const onMessage = (msg: { id: number; ok: boolean }): void => {
        if (msg.id !== id) return
        clearTimeout(timer)
        child.off('message', onMessage)
        resolve(msg)
      }
      child.on('message', onMessage)
      child.postMessage({ id, kind: 'query', sql })
    })
  try {
    child.postMessage({ kind: 'init', path, key })
    const read = await ask(1, 'SELECT data FROM engineers')
    if (!read.ok) throw new Error(`SQL view query failed: ${read.error}`)
    if (JSON.stringify(read.result).includes('123456')) throw new Error('SQL view exposed a salary')
    if (!JSON.stringify(read.result).includes('Probe')) throw new Error('SQL view returned no data')
    const write = await ask(2, 'DELETE FROM engineers')
    if (write.ok) throw new Error('SQL view allowed a write')
  } finally {
    child.kill()
  }
}
