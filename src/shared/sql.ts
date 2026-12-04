// SQL helpers shared by the SQL view (which statement to run) and the main process.

/** Splits a script into statements on semicolons outside quotes and comments. */
export function splitStatements(sql: string): { text: string; from: number; to: number }[] {
  const out: { text: string; from: number; to: number }[] = []
  let start = 0
  let i = 0
  const push = (end: number): void => {
    const text = sql.slice(start, end)
    if (stripComments(text).trim()) out.push({ text: text.trim(), from: start, to: end })
  }
  while (i < sql.length) {
    const c = sql[i]
    if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c
      i++
      while (i < sql.length && sql[i] !== close) i++
      i++
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
    } else if (c === ';') {
      push(i)
      start = ++i
    } else {
      i++
    }
  }
  push(sql.length)
  return out
}

export function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
}

/** The statement containing the cursor, or the one just before it. */
export function statementAt(sql: string, pos: number): string | null {
  const statements = splitStatements(sql)
  const hit =
    statements.find((s) => pos >= s.from && pos <= s.to + 1) ??
    [...statements].reverse().find((s) => s.to <= pos)
  return hit?.text ?? null
}
