import { keywordCompletionSource, MySQL, PostgreSQL } from '@codemirror/lang-sql'
import type { CompletionContext, CompletionSource } from '@codemirror/autocomplete'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { Kind } from '../types'
import { quoted } from '../connections'
import { cursorContext, type Cursor } from './context'
import { findTable, key, loadMetadata, type Target } from './metadata'
import { scopeAt } from './scope'
import { candidates, maxResults } from './rank'
import { joinConditions } from './joins'
import { addLocalTables } from './localTables'
import { vocabulary } from './vocabulary'

const reserved = new Set(
  'SELECT FROM JOIN LEFT RIGHT INNER OUTER ON AS INSERT INTO VALUES UPDATE SET DELETE CREATE DROP ALTER TABLE WHERE GROUP BY HAVING ORDER LIMIT OFFSET INDEX KEY PRIMARY FOREIGN DEFAULT USER WITH UNION AND OR NOT NULL CASE WHEN THEN ELSE END DISTINCT'.split(
    ' ',
  ),
)

export function escapeName(name: string, c: Pick<Cursor, 'kind' | 'quoted'>, forceQuote = c.quoted) {
  if (
    !forceQuote &&
    /^[\p{L}_][\p{L}\p{N}_$]*$/u.test(name) &&
    (c.kind === 'mysql' || name.toLowerCase() === name) &&
    !reserved.has(name.toUpperCase())
  )
    return name
  return quoted(c.kind, name)
}

// Reuse CodeMirror's incremental statement boundaries on large scripts.
// Never start scanning at an arbitrary offset inside a literal or comment.
export const scanLimit = 128_000
export function inputFor({ state, pos }: Pick<CompletionContext, 'state' | 'pos'>) {
  if (state.doc.length <= scanLimit) return { sql: state.doc.toString(), offset: 0 }
  const tree = ensureSyntaxTree(state, Math.min(state.doc.length, pos + 8192), 8) ?? syntaxTree(state)
  const node = tree.topNode.childBefore(pos)
  if (!node || node.name !== 'Statement') return
  const end = Math.max(node.to, pos)
  if (end - node.from > scanLimit || (pos > node.to && state.sliceDoc(node.to, pos).trim())) return
  return { sql: state.sliceDoc(node.from, end), offset: node.from }
}

export function sqlCompletion(kind: Kind, target: () => Target | undefined): CompletionSource {
  const keywords = keywordCompletionSource(kind === 'mysql' ? MySQL : PostgreSQL, true)
  return async (context) => {
    const input = inputFor(context)
    if (!input) return keywords(context)
    const c = cursorContext(input.sql, context.pos - input.offset, kind, context.explicit)
    if (!c) return null
    // Results depend on both sides of the cursor, including the FROM list.
    // Tell CodeMirror to discard this request on any edit while loading.
    context.addEventListener('abort', () => {}, { onDocChange: true })
    const source = target()
    const meta = await loadMetadata(c, source)
    if (context.aborted) return null
    addLocalTables(c, meta)
    const { add, result, getMatch } = candidates(c.prefix)
    const qualifier = c.qualifiers.at(-1)
    const schema = c.qualifiers.at(-2) ?? meta.schema
    const { sources, own, ctes, output } = scopeAt(c, meta)
    const qualified =
      c.qualifiers.length === 1 &&
      qualifier &&
      sources.find((s) => key(s.ref, kind) === key(qualifier, kind))
    const table = qualified
      ? qualified.table
      : qualifier && !c.table && findTable(meta.tables.get(key(schema, kind)), qualifier, kind)
    if (c.table || (qualifier && !table && c.qualifiers.length === 1)) {
      const tables = meta.tables.get(key(qualifier ?? meta.schema, kind))
      let count = 0
      for (const { name, note } of tables?.values() ?? []) {
        // The catalog arrives in table order. Once there is a prefix,
        // search the entire catalog, including names outside the first page.
        if (!c.prefix && count++ >= maxResults) break
        add({ label: name, type: 'class', detail: note }, 30, name, note)
      }
      if (!qualifier)
        for (const { name } of ctes.values()) add({ label: name, type: 'class', detail: 'CTE' }, 40)
      if (!qualifier)
        for (const name of meta.namespaces)
          add(
            {
              label: name,
              type: 'namespace',
              detail: kind === 'mysql' ? '数据库' : '模式',
              apply: escapeName(name, c),
            },
            10,
          )
    } else {
      if ((c.offerOn || c.previous === 'ON') && !qualifier && !c.quoted) {
        const joins = await joinConditions(own, kind, source, (name) => escapeName(name, c, false))
        if (context.aborted) return null
        for (const { label, constraint } of joins)
          add(
            {
              label: c.offerOn ? 'ON ' + label : label,
              type: 'interface',
              detail: constraint ? '外键 · ' + constraint : '按列名推测',
            },
            constraint ? 110 : 85,
          )
      }
      const visible = c.targetColumn ? own.slice(0, 1) : c.offerOn || c.expected ? [] : sources
      const fieldsFrom = qualifier ? (table ? [{ table, ref: '' }] : []) : visible
      for (const { table: relation, ref } of fieldsFrom) {
        const qualify = !qualifier && visible.length > 1
        if (!qualifier && c.prefix && !c.targetColumn)
          add({ label: ref, type: 'variable', detail: relation.name, apply: escapeName(ref, c) }, 10)
        for (const { name, ty, note } of relation.fields) {
          if (c.used.has(name)) continue
          const label = qualify ? ref + '.' + name : name
          const apply = (qualify ? escapeName(ref, c, false) + '.' : '') + escapeName(name, c)
          add(
            { label, apply, type: 'property', detail: [ty, note].filter(Boolean).join(' · ') },
            35,
            name,
            note,
          )
        }
      }
      if (
        !qualifier &&
        (c.clause === 'ORDER' || c.clause === 'GROUP' || (kind === 'mysql' && c.clause === 'HAVING'))
      )
        for (const { name } of output)
          add({ label: name, type: 'property', detail: '输出列', apply: escapeName(name, c) }, 40)
      if (!qualifier && !c.quoted && !c.targetColumn) {
        await vocabulary(c, add, context.explicit)
        if (c.prefix || context.explicit) {
          const words = await keywords(context)
          for (const word of words?.options ?? []) add(word, 0)
        }
      }
    }
    if (context.aborted) return null
    const options = result()
    for (const item of options) {
      if (item.type === 'class') item.apply = escapeName(item.label, c)
    }
    return options.length
      ? { from: c.from + input.offset, to: c.to + input.offset, options, filter: false, getMatch }
      : null
  }
}
