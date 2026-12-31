import { tableTerms, boundaries, type Cursor, type Part } from './context'
import { findTable, key, type Metadata, type Relation, type Field, type Relations } from './metadata'

export type Source = {
  table: Relation
  ref: string
  schema: string
  physical: boolean
}
type Scope = { sources: Source[]; own: Source[]; ctes: Relations; output: Field[] }

const unions = new Set(['UNION', 'INTERSECT', 'EXCEPT'])

export function commaList(tokens: Part[]) {
  const items: Part[][] = [[]]
  for (const t of tokens) {
    if (t.word === ',') items.push([])
    else items.at(-1)!.push(t)
  }
  return items
}

function rename(fields: Field[], names?: Part[]) {
  if (!names) return fields
  const result = fields.slice()
  for (const [i, item] of commaList(names).entries()) {
    const name = item[0]?.name
    if (name) result[i] = { ...result[i], name }
  }
  return result.filter(Boolean)
}

// Accept a plain reference or a named expression. Anonymous expressions
// don't reliably have the same output name across database engines.
function projections(tokens: Part[], sources: Source[], c: Cursor) {
  const start = tokens.findIndex((t) => t.word === 'SELECT')
  if (start < 0) return []
  const end = tokens.findIndex((t, i) => i > start && (t.word === 'FROM' || boundaries.has(t.word)))
  const list = tokens.slice(start + 1, end < 0 ? undefined : end)
  if (['DISTINCT', 'ALL'].includes(list[0]?.word)) list.shift()
  const output: Field[] = []
  for (const item of commaList(list)) {
    const last = item.at(-1)
    const prev = item.at(-2)
    if (!last) continue
    const qualifier = prev?.word === '.' ? item.at(-3)?.name : undefined
    const refs = qualifier ? sources.filter((s) => key(s.ref, c.kind) === key(qualifier, c.kind)) : sources
    if (last.word === '*' && (item.length === 1 || qualifier)) {
      for (const ref of refs) {
        for (const f of ref.table.fields) {
          if (output.length >= 50000) return output
          output.push(f)
        }
      }
    } else if (
      last.name &&
      (item.length === 1 ||
        qualifier ||
        prev?.word === 'AS' ||
        (prev &&
          prev.to < last.from &&
          (prev.items || prev.name || /^[0-9'"]/.test(prev.word)) &&
          last.word !== 'END'))
    ) {
      output.push({ name: last.name })
    }
  }
  return output
}

function tableSources(
  c: Cursor,
  meta: Metadata,
  tokens: Part[],
  ctes: Relations,
  subquery: (items: Part[]) => Field[],
) {
  const sources: Source[] = []
  for (const { namespace, token, alias, columns } of tableTerms(tokens, c.from)) {
    if (c.table && token.from === c.from) continue
    const schema = namespace ?? meta.schema
    let table: Relation
    let physical = false
    if (token.items) {
      const fields = subquery(token.items)
      if (!alias) continue
      table = { name: alias, fields: rename(fields, columns), note: '子查询' }
    } else {
      const name = token.name!
      const id = key(name, c.kind)
      const local = namespace ? undefined : ctes.get(id)
      table = local ?? findTable(meta.tables.get(key(schema, c.kind)), name, c.kind) ?? { name, fields: [] }
      physical = !local && !table.local
    }
    sources.push({ table, ref: alias ?? table.name, schema, physical })
  }
  return sources
}

// The caret selects one branch of a UNION. A derived table's output names
// always come from the first branch, irrespective of aliases in later ones.
function branch(tokens: Part[], pos: number) {
  let start = 0
  for (const [i, t] of tokens.entries()) {
    if (!unions.has(t.word)) continue
    if (t.from >= pos) return tokens.slice(start, i)
    start = i + 1
  }
  return tokens.slice(start)
}

export function scopeAt(c: Cursor, meta: Metadata) {
  let active: Scope | undefined
  function block(tokens: Part[], inherited: Relations, parents: Source[], depth: number): Field[] {
    if (depth > 32) return []
    const ctes = new Map(inherited)
    let i = 0
    if (tokens[i]?.word === 'WITH') {
      i++
      const recursive = tokens[i]?.word === 'RECURSIVE'
      if (recursive) i++
      while (tokens[i]?.name) {
        const name = tokens[i++].name!
        const names = tokens[i]?.items
        if (names) i++
        if (tokens[i++]?.word !== 'AS') break
        if (tokens[i]?.word === 'NOT') i++
        if (tokens[i]?.word === 'MATERIALIZED') i++
        const body = tokens[i++]?.items
        if (!body) break
        const id = key(name, c.kind)
        if (recursive) ctes.set(id, { name, fields: rename([], names), note: 'CTE' })
        const fields = block(body, ctes, [], depth + 1)
        ctes.set(id, { name, fields: rename(fields, names), note: 'CTE' })
        if (tokens[i]?.word !== ',') break
        i++
      }
    }
    const inside =
      tokens === c.tokens || (!!tokens.length && tokens[0].from <= c.from && c.from <= tokens.at(-1)!.to)
    let body = branch(tokens.slice(i), inside ? c.from : -1)
    // INSERT INTO destination (...) SELECT ... FROM source has two separate
    // name scopes, even though both portions are at the same nesting depth.
    if (body[0]?.word === 'INSERT') {
      const select = body.findIndex((t) => t.word === 'SELECT')
      if (select >= 0) body = c.from < body[select].from ? body.slice(0, select) : body.slice(select)
    }
    if (tokens === c.block && c.clause === 'ON') body = body.filter((t) => t.from < c.from)
    const derived = new Set<Part[]>()
    const own = tableSources(c, meta, body, ctes, (items) => {
      derived.add(items)
      return block(items, ctes, [], depth + 1)
    })
    const output = projections(body, own, c)
    const sources = own.concat(
      parents.filter((p) => !own.some((s) => key(s.ref, c.kind) === key(p.ref, c.kind))),
    )
    if (tokens === c.block) active = { sources, own, ctes, output }
    // Scalar/EXISTS subqueries can also see the outer range variables.
    let group = body.find((t) => t.items && t.from < c.from && c.from < t.to)
    while (group?.items && !derived.has(group.items)) {
      if (['SELECT', 'WITH'].includes(group.items[0]?.word)) {
        block(group.items, ctes, sources, depth + 1)
        break
      }
      group = group.items.find((t) => t.items && t.from < c.from && c.from < t.to)
    }
    return output
  }
  block(c.tokens, new Map(), [], 0)
  return active ?? { sources: [], own: [], ctes: new Map<string, Relation>(), output: [] }
}
