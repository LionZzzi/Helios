import { group, type Cursor, type Part } from './context'
import { findTable, key, registerLocal, type Metadata, type Field } from './metadata'
import { commaList, scopeAt } from './scope'

const constraint = new Set([
  'CONSTRAINT',
  'UNIQUE',
  'PRIMARY',
  'FOREIGN',
  'CHECK',
  'FULLTEXT',
  'SPATIAL',
  'EXCLUDE',
  'INDEX',
  'KEY',
])

function skipIfMissing(parts: Part[], i: number) {
  return parts[i]?.word === 'IF' && parts[i + 1]?.word === 'NOT' && parts[i + 2]?.word === 'EXISTS'
    ? i + 3
    : i
}

function definitions(items: Part[], alter: boolean) {
  const fields: Field[] = []
  for (const entry of commaList(items)) {
    let i = 0
    if (alter) {
      if (entry[i++]?.word !== 'ADD') continue
      if (entry[i]?.word === 'COLUMN') i++
      i = skipIfMissing(entry, i)
    }
    const token = entry[i]
    if (token?.name && !constraint.has(token.word)) {
      fields.push({ name: token.name, ty: entry[i + 1]?.name, definition: token })
    }
  }
  return fields
}

// This is a per-request overlay. No DDL is submitted and no shared catalog
// entry is changed, even when two tabs point at the same schema.
export function addLocalTables(c: Pick<Cursor, 'sql' | 'kind' | 'statements'>, meta: Metadata) {
  const copied = new Set<string>()
  for (const statement of c.statements) {
    const first = statement.tokens[0].word
    if (first !== 'CREATE' && first !== 'ALTER') continue
    const parts = group(c.sql, statement.tokens, c.kind)
    const alter = first === 'ALTER'
    let i = 1
    if (['TEMP', 'TEMPORARY', 'UNLOGGED'].includes(parts[i]?.word)) i++
    if (parts[i++]?.word !== 'TABLE') continue
    if (alter && parts[i]?.word === 'IF' && parts[i + 1]?.word === 'EXISTS') i += 2
    else i = skipIfMissing(parts, i)
    if (parts[i]?.word === 'ONLY') i++
    let schema = meta.schema
    if (parts[i]?.name && parts[i + 1]?.word === '.') {
      schema = parts[i].name!
      i += 2
    }
    const definition = parts[i++]
    const name = definition?.name
    if (!name) continue
    const ns = key(schema, c.kind)
    const tables = meta.tables.get(ns)
    const existing = alter ? findTable(tables, name, c.kind) : tables?.get(name)
    if (!alter && existing?.local) continue
    let fields: Field[] = []
    if (alter) {
      const added = definitions(parts.slice(i), true)
      if (!added.length) continue
      fields = [...(existing?.fields ?? [])]
      const seen = new Set(fields.map((f) => key(f.name, c.kind)))
      for (const field of added) {
        const k = key(field.name, c.kind)
        if (!seen.has(k)) fields.push(field)
        seen.add(k)
      }
    } else if (parts[i]?.items) {
      fields = definitions(parts[i].items!, false)
    } else if (parts[i]?.word === 'AS') {
      const body = parts[i + 1]?.items ?? parts.slice(i + 1)
      fields = scopeAt(
        { kind: c.kind, tokens: body, block: body, clause: undefined, from: -1, table: false },
        meta,
      ).output
    } else continue
    if (!copied.has(ns)) {
      meta.tables.set(ns, new Map(meta.tables.get(ns)))
      copied.add(ns)
    }
    registerLocal(meta.tables.get(ns)!, {
      name: existing?.name ?? name,
      fields,
      local: !alter || !existing || existing.local,
      definition: alter ? existing?.definition : definition,
      note: '当前脚本',
    })
  }
}
