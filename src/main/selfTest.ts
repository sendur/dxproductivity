import { app } from 'electron'
import { randomBytes } from 'crypto'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openDatabase } from './database'

/**
 * `--self-test`: checks that the packaged app can create, encrypt and reopen a database with
 * its SQLite module, then exits without opening a window or touching user data. Used by the
 * release build, since the app's fuses block running it as plain Node.
 */
export function runSelfTest(): void {
  const dir = mkdtempSync(join(tmpdir(), 'dxproductivity-selftest-'))
  try {
    const path = join(dir, 'test.db')
    const key = randomBytes(32).toString('hex')
    const db = openDatabase(path, key)
    db.prepare("INSERT INTO meta (key, value) VALUES ('probe', 'self-test-marker')").run()
    const { v } = db.prepare('SELECT sqlite_version() AS v').get() as { v: string }
    db.close()
    if (readFileSync(path).includes('self-test-marker'))
      throw new Error('database is not encrypted')
    const reopened = openDatabase(path, key)
    reopened.close()
    console.log(`self-test ok: Electron ${process.versions.electron}, SQLite ${v}, encrypted`)
    app.exit(0)
  } catch (err) {
    console.error('self-test failed:', err)
    app.exit(1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
