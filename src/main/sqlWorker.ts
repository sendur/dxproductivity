// Child process for the SQL view (an Electron utility process). Holds its own read-only
// connection, so a slow query never blocks the app, and Stop can kill the process even
// while SQLite is busy (see sqlService.ts).
import { describeSchema, openReadonly, runQuery } from './sqlRunner'

type Db = ReturnType<typeof openReadonly>
type Message =
  | { kind: 'init'; path: string; key: string }
  | { id: number; kind: 'schema' | 'query'; sql?: string }

let db: Db | null = null
let openError: string | null = null
const port = process.parentPort

port.on('message', (event: { data: Message }) => {
  const msg = event.data
  if (msg.kind === 'init') {
    try {
      db = openReadonly(msg.path, msg.key)
    } catch (err) {
      openError = `Couldn't open the database: ${(err as Error).message}`
    }
    return
  }
  try {
    if (!db) throw new Error(openError ?? 'Database is not open')
    const result = msg.kind === 'schema' ? describeSchema(db) : runQuery(db, msg.sql ?? '')
    port.postMessage({ id: msg.id, ok: true, result })
  } catch (err) {
    port.postMessage({ id: msg.id, ok: false, error: (err as Error).message })
  }
})
