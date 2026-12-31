import type { JoinKey, Kind } from '../types'
import { type Field, key, type Target } from './metadata'
import type { Source } from './scope'

type Predicate = { label: string; constraint?: string }

function family(field: Field) {
  const type = field.ty?.toLowerCase().split(/[\s(]/)[0]
  if (!type) return
  if (/^(?:tinyint|smallint|mediumint|int|integer|bigint|serial|bigserial|int[248])$/.test(type))
    return 'integer'
  if (/^(?:char|varchar|character|text)$/.test(type)) return 'text'
  return type
}

function singular(name: string) {
  return name
    .toLowerCase()
    .replace(/ies$/, 'y')
    .replace(/([^s])s$/, '$1')
}

function reference(source: Source, name: string, quote: (name: string) => string) {
  return quote(source.ref) + '.' + quote(name)
}

function declared(
  owner: Source,
  other: Source,
  rows: JoinKey[],
  kind: Kind,
  quote: (name: string) => string,
) {
  const match = (a: string, b: string) => key(a, kind) === key(b, kind)
  const groups = new Map<string, JoinKey[]>()
  for (const row of rows) {
    const [schema, name, constraint, , target, table] = row
    if (
      !match(owner.schema, schema) ||
      owner.table.name !== name ||
      !match(other.schema, target) ||
      other.table.name !== table
    )
      continue
    const pairs = groups.get(constraint) ?? []
    pairs.push(row)
    groups.set(constraint, pairs)
  }
  const predicates: Predicate[] = []
  for (const [constraint, pairs] of groups) {
    // A partial composite key can produce a very different join.
    if (
      !pairs.every(
        (row) =>
          owner.table.fields.some((f) => f.name === row[3]) &&
          other.table.fields.some((f) => f.name === row[6]),
      )
    )
      continue
    const label = pairs
      .map((row) => reference(owner, row[3], quote) + ' = ' + reference(other, row[6], quote))
      .join(' AND ')
    predicates.push({ label, constraint })
  }
  return predicates
}

function inferred(left: Source, right: Source, quote: (name: string) => string) {
  const a = new Map(left.table.fields.map((f) => [f.name.toLowerCase(), f]))
  const b = new Map(right.table.fields.map((f) => [f.name.toLowerCase(), f]))
  const result: Predicate[] = []
  function pair(x?: Field, y?: Field) {
    if (!x || !y || (x.ty && y.ty && family(x) !== family(y))) return
    result.push({ label: reference(left, x.name, quote) + ' = ' + reference(right, y.name, quote) })
  }
  pair(a.get(singular(right.table.name) + '_id'), b.get('id'))
  pair(a.get('id'), b.get(singular(left.table.name) + '_id'))
  for (const [name, field] of a) {
    if (name.endsWith('_id')) pair(field, b.get(name))
  }
  return result
}

export async function joinConditions(
  sources: Source[],
  kind: Kind,
  target: Target | undefined,
  quote: (name: string) => string,
) {
  const last = sources.at(-1)
  if (!last || sources.length < 2) return []
  const keys = new Map<string, JoinKey[]>()
  const schemas = new Set(sources.filter((s) => s.physical && s.table.fields.length).map((s) => s.schema))
  if (last.physical && target?.joinKeys) {
    const read = target.joinKeys
    await Promise.all(
      [...schemas].map(async (schema) => {
        try {
          keys.set(schema, await read(schema))
        } catch {
          // Missing catalog privileges should still allow labeled guesses.
        }
      }),
    )
  }
  const results: Predicate[] = []
  for (const earlier of sources.slice(0, -1)) {
    if (earlier.ref === last.ref) continue
    const confirmed =
      earlier.physical && last.physical
        ? [
            ...declared(earlier, last, keys.get(earlier.schema) ?? [], kind, quote),
            ...declared(last, earlier, keys.get(last.schema) ?? [], kind, quote),
          ]
        : []
    results.push(...(confirmed.length ? confirmed : inferred(earlier, last, quote)))
  }
  return results
}
