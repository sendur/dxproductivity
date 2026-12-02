import { app, net } from 'electron'
import { spawn, execFileSync } from 'child_process'
import { accessSync, constants, mkdtempSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { pickUpdate, swapScript, type ReleaseInfo } from './updateCheck'
import { isAllowedDownloadHost, isReleaseAssetUrl } from './urls'
import type { UpdateStatus } from '../shared/types'

// Self-updater for the unsigned Mac build. Apple's built-in updater (Squirrel.Mac) only
// accepts signed apps, so this checks GitHub Releases itself, downloads the zip for this
// Mac's architecture, and swaps the .app bundle after the app quits.

const LATEST_RELEASE = 'https://api.github.com/repos/sendur/dxproductivity/releases/latest'
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

let status: UpdateStatus = {
  currentVersion: app.getVersion(),
  supported: false,
  state: 'idle',
  available: null,
  error: null,
  progress: 0,
  lastCheckedAt: null
}
let release: ReleaseInfo | null = null
let listener: (status: UpdateStatus) => void = () => {}

function setStatus(patch: Partial<UpdateStatus>): void {
  status = { ...status, ...patch }
  listener(status)
}

export function getStatus(): UpdateStatus {
  return status
}

export function onStatus(fn: (status: UpdateStatus) => void): void {
  listener = fn
}

/** The running .app bundle, e.g. /Applications/DX Productivity.app */
function appBundle(): string {
  return resolve(dirname(app.getPath('exe')), '..', '..')
}

/** Only an installed Mac build updates itself; `npm run dev` never does. */
export function start(): void {
  if (!app.isPackaged || process.platform !== 'darwin') return
  setStatus({ supported: true })
  void check()
  setInterval(() => void check(), CHECK_EVERY_MS)
}

export async function check(): Promise<UpdateStatus> {
  if (!status.supported || status.state === 'downloading' || status.state === 'installing') {
    return status
  }
  setStatus({ state: 'checking', error: null })
  // GitHub answers in a fraction of a second; keep "Checking…" up long enough to be seen.
  const minimumShown = new Promise((r) => setTimeout(r, 700))
  try {
    const response = await net.fetch(LATEST_RELEASE, {
      headers: { Accept: 'application/vnd.github+json' }
    })
    await minimumShown
    if (response.status === 404) {
      setStatus({ state: 'idle', available: null, lastCheckedAt: new Date().toISOString() })
      return status
    }
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`)
    release = pickUpdate(await response.json(), app.getVersion(), process.arch)
    setStatus({
      state: 'idle',
      available: release
        ? { version: release.version, notes: release.notes, pageUrl: release.pageUrl }
        : null,
      lastCheckedAt: new Date().toISOString()
    })
  } catch (err) {
    await minimumShown
    setStatus({ state: 'idle', error: `Couldn't check for updates: ${(err as Error).message}` })
  }
  return status
}

export async function install(): Promise<void> {
  if (!release || status.state === 'downloading' || status.state === 'installing') return
  const bundle = appBundle()
  try {
    if (bundle.startsWith('/Volumes/')) {
      throw new Error('Drag DX Productivity into Applications first, then update from there.')
    }
    try {
      accessSync(dirname(bundle), constants.W_OK)
    } catch {
      throw new Error(`No permission to replace the app in ${dirname(bundle)}.`)
    }

    setStatus({ state: 'downloading', progress: 0, error: null })
    const work = mkdtempSync(join(tmpdir(), 'dxproductivity-update-'))
    const zipPath = join(work, release.assetName)
    if (!isReleaseAssetUrl(release.assetUrl))
      throw new Error('Refusing an update from outside GitHub')
    const response = await net.fetch(release.assetUrl)
    if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status})`)
    // GitHub redirects downloads to its file hosts; anywhere else means something is wrong.
    if (!isAllowedDownloadHost(response.url)) {
      throw new Error(`Refusing an update served from ${new URL(response.url).hostname}`)
    }
    const chunks: Uint8Array[] = []
    let received = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      received += value.length
      if (release.assetSize) setStatus({ progress: Math.min(1, received / release.assetSize) })
    }
    writeFileSync(zipPath, Buffer.concat(chunks))

    setStatus({ state: 'installing', progress: 1 })
    const unpacked = join(work, 'app')
    // ditto keeps the bundle's symlinks and code signature intact, unlike most unzip tools.
    execFileSync('/usr/bin/ditto', ['-x', '-k', zipPath, unpacked])
    const newApp = readdirSync(unpacked).find((f) => f.endsWith('.app'))
    if (!newApp) throw new Error('The downloaded update has no app inside')
    const newAppPath = join(unpacked, newApp)
    // Without a Developer ID the app isn't notarized; clear the download quarantine flag so
    // Gatekeeper doesn't block the relaunch.
    execFileSync('/usr/bin/xattr', ['-cr', newAppPath])

    const script = join(work, 'swap.sh')
    writeFileSync(script, swapScript(process.pid, bundle, newAppPath), { mode: 0o755 })
    spawn('/bin/bash', [script], { detached: true, stdio: 'ignore' }).unref()
    app.quit()
  } catch (err) {
    setStatus({ state: 'idle', progress: 0, error: (err as Error).message })
  }
}
