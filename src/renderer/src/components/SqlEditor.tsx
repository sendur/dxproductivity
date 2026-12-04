import { useEffect, useLayoutEffect, useRef } from 'react'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import { basicSetup } from 'codemirror'
import { sql, SQLite } from '@codemirror/lang-sql'
import { syntaxTree } from '@codemirror/language'
import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import type { SqlSchema } from '../../../shared/types'

export interface SqlEditorHandle {
  getText: () => string
  setText: (text: string) => void
  /** The selected text, or the statement under the cursor. */
  selectionOrCursor: () => { selection: string | null; cursor: number }
  focus: () => void
}

const theme = EditorView.theme({
  '&': {
    fontSize: '13px',
    backgroundColor: 'var(--surface-1)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border)',
    borderRadius: '8px',
    height: '100%'
  },
  '&.cm-focused': { outline: '2px solid var(--accent)', outlineOffset: '-1px' },
  '.cm-scroller': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    lineHeight: '1.5'
  },
  '.cm-gutters': {
    backgroundColor: 'var(--surface-2)',
    color: 'var(--text-muted)',
    border: 'none',
    borderRadius: '8px 0 0 8px'
  },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '.cm-cursor': { borderLeftColor: 'var(--text-primary)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--surface-1)',
    border: '1px solid var(--border)',
    boxShadow: 'var(--shadow)'
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--accent)',
    color: 'var(--accent-ink)'
  },
  '.cm-completionDetail': { color: 'var(--text-muted)', marginLeft: '8px' }
})

/** Inside a quoted string: metric, feed, category, team, level and role names. */
function valueCompletions(values: string[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1)
    if (node.name !== 'String') return null
    const text = ctx.state.sliceDoc(node.from, ctx.pos)
    if (!text.startsWith("'")) return null
    return {
      from: node.from + 1,
      options: values.map((v) => ({ label: v, type: 'text', apply: v.replace(/'/g, "''") })),
      validFor: /^[^']*$/
    }
  }
}

function language(schema: SqlSchema | null): Extension[] {
  const lang = sql({
    dialect: SQLite,
    upperCaseKeywords: true,
    schema: Object.fromEntries(
      (schema?.tables ?? []).map((t) => [
        t.name,
        t.columns.map((c) => ({ label: c.name, type: 'property', detail: c.type || undefined }))
      ])
    ),
    tables: (schema?.tables ?? []).map((t) => ({
      label: t.name,
      type: t.type === 'view' ? 'class' : 'type',
      detail: t.type
    }))
  })
  return [lang, SQLite.language.data.of({ autocomplete: valueCompletions(schema?.values ?? []) })]
}

export function SqlEditor({
  initial,
  schema,
  onRun,
  onChange,
  handleRef
}: {
  initial: string
  schema: SqlSchema | null
  onRun: () => void
  onChange: (text: string) => void
  handleRef: React.MutableRefObject<SqlEditorHandle | null>
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const langSlot = useRef(new Compartment())
  const callbacks = useRef({ onRun, onChange })
  useLayoutEffect(() => {
    callbacks.current = { onRun, onChange }
  })

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  callbacks.current.onRun()
                  return true
                }
              }
            ])
          ),
          basicSetup,
          langSlot.current.of(language(null)),
          theme,
          placeholder('SELECT * FROM v_metric_values LIMIT 100'),
          EditorView.lineWrapping,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callbacks.current.onChange(u.state.doc.toString())
          })
        ]
      })
    })
    view.current = v
    handleRef.current = {
      getText: () => v.state.doc.toString(),
      setText: (text) =>
        v.dispatch({
          changes: { from: 0, to: v.state.doc.length, insert: text },
          selection: { anchor: text.length }
        }),
      selectionOrCursor: () => {
        const r = v.state.selection.main
        return {
          selection: r.empty ? null : v.state.sliceDoc(r.from, r.to),
          cursor: r.head
        }
      },
      focus: () => v.focus()
    }
    return () => {
      v.destroy()
      view.current = null
      handleRef.current = null
    }
    // The editor is created once; text changes go through handleRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    view.current?.dispatch({ effects: langSlot.current.reconfigure(language(schema)) })
  }, [schema])

  return <div className="sql-editor" ref={host} />
}
