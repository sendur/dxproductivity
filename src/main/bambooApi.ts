import { requestJson, HttpError } from './http'
import { isPayField, type Row } from './transform'

// BambooHR API: https://documentation.bamboohr.com/reference — HTTP Basic auth with the
// API key as the username and any password.

function baseUrl(subdomain: string): string {
  return `https://api.bamboohr.com/api/gateway.php/${encodeURIComponent(subdomain)}/v1`
}

function authHeader(apiKey: string): Record<string, string> {
  return { Authorization: `Basic ${Buffer.from(`${apiKey}:x`).toString('base64')}` }
}

type FieldMeta = { alias?: string; name?: string; id?: string | number }

function fieldKey(f: FieldMeta): string {
  return f.alias || (f.id !== undefined ? String(f.id) : '')
}

async function fieldMeta(subdomain: string, apiKey: string): Promise<FieldMeta[]> {
  return requestJson<FieldMeta[]>(`${baseUrl(subdomain)}/meta/fields`, {
    headers: authHeader(apiKey),
    label: 'BambooHR fields'
  })
}

/** Field names (aliases or ids) for Settings suggestions. Pay fields are left out. */
export async function listFields(subdomain: string, apiKey: string): Promise<string[]> {
  return (await fieldMeta(subdomain, apiKey))
    .filter((f) => !isPayField(f.alias ?? '') && !isPayField(f.name ?? ''))
    .map(fieldKey)
    .filter(Boolean)
    .sort()
}

/** Aliases and ids of fields whose alias or display name refers to pay. */
export async function payFieldKeys(subdomain: string, apiKey: string): Promise<Set<string>> {
  return new Set(
    (await fieldMeta(subdomain, apiKey))
      .filter((f) => isPayField(f.alias ?? '') || isPayField(f.name ?? ''))
      .map(fieldKey)
  )
}

/** One row per current employee with the requested fields (plus id). */
export async function employeeReport(
  subdomain: string,
  apiKey: string,
  fields: string[]
): Promise<Row[]> {
  const body = await requestJson<{ employees?: Row[] }>(
    `${baseUrl(subdomain)}/reports/custom?format=JSON&onlyCurrent=true`,
    {
      method: 'POST',
      headers: authHeader(apiKey),
      body: { title: 'DX Productivity sync', fields: [...new Set(['id', ...fields])] },
      label: 'BambooHR employee report'
    }
  )
  return body.employees ?? []
}

/**
 * The BambooHR tables the app may read. Pay tables (compensation, bonus, commission…)
 * are deliberately not listed: the app never requests salary information.
 */
export const ALLOWED_TABLES = ['jobInfo'] as const

/**
 * Rows of a tabular field (job information) for one employee, or null when the API key
 * isn't allowed to read that table.
 */
export async function employeeTable(
  subdomain: string,
  apiKey: string,
  employeeId: string,
  table: (typeof ALLOWED_TABLES)[number]
): Promise<Row[] | null> {
  if (!(ALLOWED_TABLES as readonly string[]).includes(table)) {
    throw new Error(`BambooHR table "${table}" is not allowed`)
  }
  try {
    const rows = await requestJson<Row[] | Record<string, Row>>(
      `${baseUrl(subdomain)}/employees/${encodeURIComponent(employeeId)}/tables/${table}`,
      { headers: authHeader(apiKey), label: `BambooHR ${table}` }
    )
    return Array.isArray(rows) ? rows : Object.values(rows)
  } catch (err) {
    // 404 = this employee has no rows in the table.
    if (err instanceof HttpError && err.status === 404) return []
    if (err instanceof HttpError && err.status === 403) return null
    throw err
  }
}
