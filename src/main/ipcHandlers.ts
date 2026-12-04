import { dialog, ipcMain, type BrowserWindow } from 'electron'
import { writeFileSync } from 'fs'
import * as secureStore from './secureStore'
import * as settingsStore from './settingsStore'
import * as dataStore from './dataStore'
import * as sync from './sync'
import * as updater from './updater'
import * as dxApi from './dxApi'
import * as sqlService from './sqlService'
import { randomUUID } from 'crypto'
import * as bambooApi from './bambooApi'
import { normalizeSubdomain } from './urls'
import { buildSampleDataset } from './sampleData'
import type { AppSettings, ConnectionTestResult, SavedQuery, SecretsUpdate } from '../shared/types'

export function registerIpcHandlers(getMainWindow: () => BrowserWindow | null): void {
  const send = (channel: string, payload?: unknown): void =>
    getMainWindow()?.webContents.send(channel, payload)

  let wasRunning = false
  sync.onStatus((status) => {
    send('sync:status', status)
    if (wasRunning && !status.running) send('data:updated')
    wasRunning = status.running
  })

  updater.onStatus((status) => send('update:status', status))
  ipcMain.handle('update:status', () => updater.getStatus())
  ipcMain.handle('update:check', () => updater.check())
  ipcMain.handle('update:install', () => updater.install())

  ipcMain.handle('settings:get', () => settingsStore.getSettings())

  ipcMain.handle('settings:save', (_event, settings: AppSettings, secrets: SecretsUpdate) => {
    // Settings are validated first (DX URL, BambooHR subdomain); nothing is stored if they fail.
    const saved = settingsStore.saveSettings(settings)
    secureStore.updateSecrets(secrets)
    // New schedule or keys: recompute the next sync (and run it shortly if it's due).
    sync.startScheduler()
    return saved
  })

  // SQL view: read-only queries in a worker; saved queries live in the encrypted database.
  ipcMain.handle('sql:schema', () => sqlService.getSchema())
  ipcMain.handle('sql:run', (_event, sql: string) => sqlService.run(sql))
  ipcMain.handle('sql:stop', () => sqlService.stop())
  ipcMain.handle('sql:listSaved', () => dataStore.getStore().getSavedQueries())
  ipcMain.handle('sql:save', (_event, query: { id?: string; name: string; sql: string }) => {
    const name = String(query?.name ?? '')
      .trim()
      .slice(0, 200)
    const sql = String(query?.sql ?? '')
    if (!name) throw new Error('Give the query a name')
    if (sql.length > 100_000) throw new Error('Query is too long')
    const saved: SavedQuery = {
      id: typeof query.id === 'string' && query.id ? query.id : randomUUID(),
      name,
      sql,
      updatedAt: new Date().toISOString()
    }
    dataStore.getStore().saveQuery(saved)
    return saved
  })
  ipcMain.handle('sql:deleteSaved', (_event, id: string) =>
    dataStore.getStore().deleteQuery(String(id))
  )

  ipcMain.handle('secrets:status', () => secureStore.getSecretStatus())

  ipcMain.handle('secrets:clearAll', () => {
    secureStore.clearSecrets()
    dataStore.clear()
    dataStore.getStore().deleteAllQueries()
    sync.stop()
    send('data:updated')
  })

  ipcMain.handle(
    'test:dx',
    async (_event, baseUrl: string, token: string): Promise<ConnectionTestResult> => {
      const useToken = token || secureStore.getDxApiToken()
      if (!useToken) return { ok: false, message: 'Enter a DX API token first' }
      try {
        const teams = await dxApi.listTeams(baseUrl, useToken)
        return { ok: true, message: `Connected — ${teams.length} teams found` }
      } catch (err) {
        return { ok: false, message: (err as Error).message }
      }
    }
  )

  ipcMain.handle(
    'test:feed',
    async (
      _event,
      args: { baseUrl: string; feedId: string; feedToken: string; variables: string }
    ): Promise<ConnectionTestResult> => {
      const dxToken = secureStore.getDxApiToken()
      const feedToken = args.feedToken || secureStore.getFeedToken(args.feedId)
      if (!dxToken) return { ok: false, message: 'Save a DX API token first' }
      if (!feedToken) return { ok: false, message: 'Enter the feed token first' }
      try {
        const rows = await dxApi.fetchDatafeed(args.baseUrl, dxToken, feedToken, args.variables)
        const columns = rows[0] ? Object.keys(rows[0]).join(', ') : 'none'
        return { ok: true, message: `${rows.length} rows · columns: ${columns}` }
      } catch (err) {
        return { ok: false, message: (err as Error).message }
      }
    }
  )

  ipcMain.handle(
    'test:bamboo',
    async (_event, subdomain: string, apiKey: string): Promise<ConnectionTestResult> => {
      const key = apiKey || secureStore.getBambooApiKey()
      try {
        const sub = normalizeSubdomain(subdomain)
        if (!sub) return { ok: false, message: 'Enter your BambooHR company subdomain first' }
        if (!key) return { ok: false, message: 'Enter a BambooHR API key first' }
        const fields = await bambooApi.listFields(sub, key)
        return { ok: true, message: `Connected — ${fields.length} fields available`, fields }
      } catch (err) {
        return { ok: false, message: (err as Error).message }
      }
    }
  )

  ipcMain.handle('data:get', (_event, since: string | null) => dataStore.getDataset(since))

  ipcMain.handle('data:loadSample', () => {
    dataStore.replaceAll(buildSampleDataset(), null)
    send('data:updated')
  })

  ipcMain.handle('data:clear', () => {
    dataStore.clear()
    send('data:updated')
  })

  ipcMain.handle('sync:status', () => sync.getStatus())

  ipcMain.handle('sync:reload', (_event, weeks: number) =>
    // Up to 5 years, one request per DX feed per week.
    sync.runSync({ reloadWeeks: Math.max(2, Math.min(260, Math.round(Number(weeks) || 0))) })
  )

  ipcMain.handle('sync:now', () => sync.runSync({ forceBamboo: true }))

  ipcMain.handle('export:csv', async (_event, filename: string, csv: string) => {
    const window = getMainWindow()
    const options = {
      defaultPath: filename,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    }
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    writeFileSync(result.filePath, csv, 'utf-8')
    return true
  })
}
