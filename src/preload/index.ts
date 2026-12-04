import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  AppSettings,
  ConnectionTestResult,
  Dataset,
  SavedQuery,
  SecretStatus,
  SecretsUpdate,
  SqlResult,
  SqlSchema,
  SyncStatus,
  UpdateStatus
} from '../shared/types'

function subscribe<T>(channel: string, fn: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => fn(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api = {
  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
    save: (settings: AppSettings, secrets: SecretsUpdate): Promise<AppSettings> =>
      ipcRenderer.invoke('settings:save', settings, secrets),
    secretStatus: (): Promise<SecretStatus> => ipcRenderer.invoke('secrets:status'),
    clearAll: (): Promise<void> => ipcRenderer.invoke('secrets:clearAll')
  },
  test: {
    dx: (baseUrl: string, token: string): Promise<ConnectionTestResult> =>
      ipcRenderer.invoke('test:dx', baseUrl, token),
    feed: (args: {
      baseUrl: string
      feedId: string
      feedToken: string
      variables: string
    }): Promise<ConnectionTestResult> => ipcRenderer.invoke('test:feed', args),
    bamboo: (subdomain: string, apiKey: string): Promise<ConnectionTestResult> =>
      ipcRenderer.invoke('test:bamboo', subdomain, apiKey)
  },
  data: {
    /** since: YYYY-MM-DD (each metric's latest period is always included), or null for all history. */
    get: (since: string | null): Promise<Dataset> => ipcRenderer.invoke('data:get', since),
    loadSample: (): Promise<void> => ipcRenderer.invoke('data:loadSample'),
    clear: (): Promise<void> => ipcRenderer.invoke('data:clear'),
    onUpdated: (fn: () => void): (() => void) => subscribe('data:updated', fn)
  },
  sync: {
    status: (): Promise<SyncStatus> => ipcRenderer.invoke('sync:status'),
    now: (): Promise<SyncStatus> => ipcRenderer.invoke('sync:now'),
    /**
     * Full reload: re-fetch this many weeks from every DX feed (replacing stored weeks), all
     * teams, and all BambooHR data.
     */
    fullReload: (weeks: number): Promise<SyncStatus> => ipcRenderer.invoke('sync:reload', weeks),
    onStatus: (fn: (status: SyncStatus) => void): (() => void) => subscribe('sync:status', fn)
  },
  update: {
    status: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:status'),
    check: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:check'),
    install: (): Promise<void> => ipcRenderer.invoke('update:install'),
    onStatus: (fn: (status: UpdateStatus) => void): (() => void) => subscribe('update:status', fn)
  },
  sql: {
    /** Tables, views and columns for autocomplete. */
    schema: (): Promise<SqlSchema> => ipcRenderer.invoke('sql:schema'),
    /** Runs one read-only statement against the local database. */
    run: (sql: string): Promise<SqlResult> => ipcRenderer.invoke('sql:run', sql),
    stop: (): Promise<void> => ipcRenderer.invoke('sql:stop'),
    listSaved: (): Promise<SavedQuery[]> => ipcRenderer.invoke('sql:listSaved'),
    save: (query: { id?: string; name: string; sql: string }): Promise<SavedQuery> =>
      ipcRenderer.invoke('sql:save', query),
    deleteSaved: (id: string): Promise<void> => ipcRenderer.invoke('sql:deleteSaved', id)
  },
  exportCsv: (filename: string, csv: string): Promise<boolean> =>
    ipcRenderer.invoke('export:csv', filename, csv)
}

export type Api = typeof api

// The window is sandboxed with context isolation on, so `window.api` is the renderer's only
// way to reach the main process.
contextBridge.exposeInMainWorld('api', api)
