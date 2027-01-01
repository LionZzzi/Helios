import { tableTerms, type Cursor, type Part } from './context'
import type { Catalog, JoinKey, Kind } from '../types'

export type Field = { name: string; ty?: string; note?: string; definition?: Part }
export type Relation = {
  name: string
  local?: boolean
  note?: string
  fields: Field[]
  definition?: Part
}
export type Relations = Map<string, Relation>
export type Target = {
  schema: string
  namespaces: readonly string[]
  catalog: (schema: string) => Promise<Catalog>
  joinKeys?: (schema: string) => Promise<JoinKey[]>
}

export function key(name: string, kind: Kind) {
  return kind === 'mysql' ? name.toLowerCase() : name
}

// Each catalog relation is immutable. ALTER and local definitions create new
// relations, so indexes shared by inspection and projection are never stale.
const fieldIndexes = {
  postgres: new WeakMap<Relation, Map<string, Field>>(),
  mysql: new WeakMap<Relation, Map<string, Field>>(),
}
export function findField(table: Relation, name: string, kind: Kind) {
  let fields = fieldIndexes[kind].get(table)
  if (!fields) {
    fields = new Map(table.fields.map((f) => [key(f.name, kind), f]))
    fieldIndexes[kind].set(table, fields)
  }
  return fields.get(key(name, kind))
}

// Index a server response once. Local statements always get their own maps.
const index = new WeakMap<Catalog, Relations>()
function relations(rows: Catalog) {
  let tables = index.get(rows)
  if (!tables) {
    tables = new Map()
    for (const [name, column, ty, note, description] of rows) {
      let table = tables.get(name)
      if (!table) {
        table = { name, fields: [], note: description ?? undefined }
        tables.set(name, table)
      }
      table.fields.push({ name: column, ty, note: note ?? undefined })
    }
    index.set(rows, tables)
  }
  return tables
}

// MySQL table case sensitivity varies by server. Preserve distinct names
// and only allow a folded lookup when it identifies exactly one table.
const folded = new WeakMap<Relations, Map<string, Relation | undefined>>()
export function findTable(tables: Relations | undefined, name: string, kind: Kind) {
  const exact = tables?.get(name)
  if (!tables || exact || kind !== 'mysql') return exact
  let names = folded.get(tables)
  if (!names) {
    names = new Map()
    for (const table of tables.values()) {
      const id = table.name.toLowerCase()
      names.set(id, names.has(id) ? undefined : table)
    }
    folded.set(tables, names)
  }
  return names.get(name.toLowerCase())
}

export function registerLocal(tables: Relations, table: Relation) {
  folded.delete(tables)
  tables.set(table.name, table)
}

export type Metadata = {
  schema: string
  namespaces: readonly string[]
  tables: Map<string, Relations>
  // A script overlay can supply names without a complete server-side catalog.
  checked: Set<string>
}

// Fetch only namespaces explicitly qualified in this statement. The names
// have to be visible on this connection, even for a pasted script.
export async function loadMetadata(
  c: Pick<Cursor, 'kind' | 'tokens' | 'block' | 'from' | 'qualifiers' | 'table'>,
  target?: Target,
  statements = [c.tokens],
): Promise<Metadata> {
  const meta: Metadata = {
    schema: target?.schema ?? '',
    namespaces: target?.namespaces ?? [],
    tables: new Map(),
    checked: new Set(),
  }
  if (!target) return meta
  const wanted = new Set<string>()
  const available = new Map(meta.namespaces.map((name) => [key(name, c.kind), name]))
  available.set(key(meta.schema, c.kind), meta.schema)
  function include(name?: string) {
    if (!name || wanted.size >= 5) return
    const canonical = available.get(key(name, c.kind))
    if (canonical !== undefined) wanted.add(canonical)
  }
  if (c.table || c.qualifiers.length) wanted.add(meta.schema)
  const qualifier = c.qualifiers[0]
  let alias = false
  const groups = [...statements]
  while (groups.length) {
    const tokens = groups.pop()!
    for (const part of tokens) if (part.items) groups.push(part.items)
    if (tokens !== c.tokens && !['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE'].includes(tokens[0]?.word))
      continue
    for (const term of tableTerms(tokens, c.from)) {
      wanted.add(meta.schema)
      include(term.namespace)
      if (
        tokens === c.block &&
        term.alias &&
        qualifier &&
        key(term.alias, c.kind) === key(qualifier, c.kind)
      )
        alias = true
    }
  }
  if (!alias || c.table || c.qualifiers.length > 1) include(qualifier)
  await Promise.all(
    [...wanted].map(async (name) => {
      try {
        const rows = await target.catalog(name)
        // With no explicit PG schema use the server's current_schema(), which
        // can differ from public. The key rows carry physical schema names.
        const actual = name || rows[0]?.[5] || ''
        if (!name) meta.schema = actual
        meta.tables.set(key(actual, c.kind), relations(rows))
        // The desktop command returns at most 50,000 rows without a truncation flag.
        if (rows.length < 50_000) meta.checked.add(key(actual, c.kind))
      } catch {
        // A failed request must not hide other schemas or script definitions.
      }
    }),
  )
  return meta
}
