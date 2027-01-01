import { quoted } from '../connections'
import type { JoinKey, Kind, Table } from '../types'

export type Catalog = {
  columns: [
    schema: string,
    table: string,
    name: string,
    type: string,
    nullable: string,
    comment: string | null,
    tableComment: string | null,
  ][]
  keys: [schema: string, table: string, index: string, column: string | null, kind: 'PK' | 'UK'][]
  foreignKeys: [
    ...JoinKey,
    update: string | null,
    remove: string | null,
    match: string | null,
    referencedIndex?: string | null,
  ][]
}
export type Field = {
  name: string
  type: string
  comment: string
  nullable: boolean
  pk: boolean
  fk: boolean
  virtual: boolean
  unique: boolean
  linked: boolean
}
export type Entity = Table & {
  id: string
  comment: string
  fields: Map<string, Field>
  keys: { name: string; primary: boolean; columns: string[] }[]
  relations: Relation[]
}
export type Pair = [source: string, target: string]
export type Virtual = { from: string; to: string; pairs: Pair[]; name: string }
export type Relation = {
  id: string
  name: string
  from: Entity
  to: Entity
  pairs: Pair[]
  virtual: boolean
  update?: string
  remove?: string
  source: string
  target: string
}
export const tableId = (schema: string, name: string) => JSON.stringify([schema, name])
export const qualified = (t: Table) => t.schema + '.' + t.name

function rule(value: string | null) {
  if (!value) return
  const actions: Record<string, string> = {
    a: 'NO ACTION',
    r: 'RESTRICT',
    c: 'CASCADE',
    n: 'SET NULL',
    d: 'SET DEFAULT',
  }
  return actions[value] ?? value
}

function unique(t: Entity, fields: string[]) {
  return t.keys.some((key) => key.columns.every((name) => fields.includes(name)))
}

// A constraint is one relation, even when several pairs of columns take part.
// Keep case-sensitive components separate, including dots inside identifiers.
export function diagram(rows: Catalog, virtual: Virtual[] = []) {
  const tables = new Map<string, Entity>()
  for (const [schema, table, name, type, nullable, comment, note] of rows.columns) {
    const id = tableId(schema, table)
    let t = tables.get(id)
    if (!t) {
      t = {
        id,
        schema,
        name: table,
        fields: new Map(),
        keys: [],
        comment: note?.trim() ?? '',
        relations: [],
      }
      tables.set(id, t)
    }
    t.fields.set(name, {
      name,
      type,
      nullable: nullable === 'YES',
      comment: comment?.trim() ?? '',
      pk: false,
      fk: false,
      virtual: false,
      unique: false,
      linked: false,
    })
  }
  const keys = new Map<string, { t: Entity; name: string; primary: boolean; columns: (string | null)[] }>()
  for (const [schema, table, name, column, kind] of rows.keys) {
    const t = tables.get(tableId(schema, table))
    if (!t) continue
    const id = JSON.stringify([t.id, name])
    const key = keys.get(id) ?? { t, name, primary: kind === 'PK', columns: [] }
    key.columns.push(column)
    keys.set(id, key)
  }
  for (const { t, name, primary, columns } of keys.values()) {
    // An expression key or an inaccessible component never proves uniqueness.
    if (!columns.every((c): c is string => c !== null && t.fields.has(c))) continue
    t.keys.push({ name, primary, columns })
    for (const c of columns) {
      const field = t.fields.get(c)!
      if (primary) field.pk = true
      else field.unique = true
    }
  }
  type Constraint = Virtual & {
    update?: string
    remove?: string
    full?: boolean
    referencedIndex?: string | null
  }
  const constraints = new Map<string, Constraint>()
  for (const [
    schema,
    table,
    name,
    col,
    otherSchema,
    other,
    ref,
    update,
    remove,
    match,
    referencedIndex,
  ] of rows.foreignKeys) {
    const from = tableId(schema, table)
    const to = tableId(otherSchema, other)
    const id = JSON.stringify([from, name, to])
    const key = constraints.get(id) ?? {
      from,
      to,
      name,
      update: rule(update),
      remove: rule(remove),
      full: match === 'f',
      referencedIndex,
      pairs: [],
    }
    key.pairs.push([col, ref])
    constraints.set(id, key)
  }
  const relations: Relation[] = []
  let omitted = 0
  const invalid: Virtual[] = []
  function add(id: string, link: Constraint, local: boolean) {
    const { pairs, name, update, remove } = link
    const from = tables.get(link.from),
      to = tables.get(link.to)
    if (!from || !to || !pairs.length || !pairs.every(([a, b]) => from.fields.has(a) && to.fields.has(b))) {
      if (local) invalid.push(link)
      else omitted++
      return
    }
    const src = pairs.map(([a]) => a)
    const dest = pairs.map(([, b]) => b)
    // MySQL KEY_COLUMN_USAGE can return just the granted columns of a
    // composite FK. Verify the actual referenced index, even if a prefix
    // also happens to be unique. Never generate a partial JOIN.
    if (
      link.referencedIndex !== undefined &&
      !to.keys.some(
        (key) =>
          key.name === link.referencedIndex &&
          key.columns.length === dest.length &&
          key.columns.every((c, i) => c === dest[i]),
      )
    ) {
      omitted++
      return
    }
    const nullable = (c: string) => from.fields.get(c)!.nullable
    const optional = link.full ? src.every(nullable) : src.some(nullable)
    const source = unique(from, src) ? '0..1' : '0..N'
    const target = unique(to, dest) ? (optional ? '0..1' : '1') : '?'
    const relation = {
      id,
      name,
      from,
      to,
      pairs,
      update,
      remove,
      virtual: local,
      source: local ? '?' : source,
      target: local ? '?' : target,
    }
    relations.push(relation)
    from.relations.push(relation)
    if (to !== from) to.relations.push(relation)
    for (const [a, b] of pairs) {
      if (local) from.fields.get(a)!.virtual = true
      else from.fields.get(a)!.fk = true
      from.fields.get(a)!.linked = to.fields.get(b)!.linked = true
    }
  }
  for (const [id, key] of constraints) add(id, key, false)
  for (const link of virtual) add(JSON.stringify([link.from, link.to, link.pairs, 'virtual']), link, true)
  return { tables, relations, omitted, invalid }
}

export function neighbors(table: Entity, depth: number) {
  const seen = new Set([table.id])
  let layer = [table]
  for (let i = 0; i < depth; i++) {
    const next: Entity[] = []
    for (const t of layer) {
      for (const r of t.relations) {
        const other = t === r.from ? r.to : r.from
        if (!seen.has(other.id)) {
          seen.add(other.id)
          next.push(other)
        }
      }
    }
    layer = next
  }
  return seen
}

export function joinSql(kind: Kind, relation: Relation) {
  const q = (s: string) => quoted(kind, s)
  const path = (table: Entity) => q(table.schema) + '.' + q(table.name)
  const conditions = relation.pairs.map(([a, b]) => 'a.' + q(a) + ' = b.' + q(b))
  return (
    'SELECT a.*, b.*\nFROM ' +
    path(relation.from) +
    ' AS a\nJOIN ' +
    path(relation.to) +
    ' AS b\n  ON ' +
    conditions.join('\n AND ') +
    ';'
  )
}
