import { tableTerms, boundaries, type Cursor, type Part } from './context'
import {
  findField,
  findTable,
  key,
  type Metadata,
  type Relation,
  type Field,
  type Relations,
} from './metadata'

export type Source = {
  table: Relation
  ref: string
  schema: string
  physical: boolean
  token: Part
  alias?: Part
  known: boolean
}
export type Scope = { sources: Source[]; own: Source[]; ctes: Relations; output: Field[] }
type Context = Pick<Cursor, 'kind' | 'from' | 'tokens' | 'block' | 'table' | 'clause'>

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
    if (name) result[i] = { ...result[i], name, definition: item[0] }
  }
  return result.filter(Boolean)
}

// Accept a plain reference or a named expression. Anonymous expressions
// don't reliably have the same output name across database engines.
function projections(tokens: Part[], sources: Source[], c: Context) {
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
          !['END', 'NULL', 'TRUE', 'FALSE'].includes(last.word) &&
          !['AND', 'OR', 'IS', 'NOT', 'IN', 'LIKE', 'THEN', 'ELSE', 'WHEN', 'BETWEEN', 'COLLATE'].includes(
            prev.word,
          )))
    ) {
      const path = item.slice(
        0,
        item.length === 1 || qualifier ? item.length : prev?.word === 'AS' ? -2 : -1,
      )
      const column = path.at(-1)?.name
      let field: Field | undefined
      if (column && (path.length === 1 || (path.length === 3 && path[1].word === '.'))) {
        const owners =
          path.length === 1
            ? sources
            : sources.filter((s) => key(s.ref, c.kind) === key(path[0].name ?? '', c.kind))
        if (owners.length === 1) field = findField(owners[0].table, column, c.kind)
      }
      output.push({ name: last.name, definition: last, ty: field?.ty, note: field?.note })
    }
  }
  return output
}

function tableSources(
  c: Context,
  meta: Metadata,
  tokens: Part[],
  ctes: Relations,
  subquery: (items: Part[]) => Field[],
) {
  const sources: Source[] = []
  for (const { namespace, token, alias, aliasToken, columns, call } of tableTerms(tokens, c.from)) {
    if (c.table && token.from === c.from) continue
    const schema = namespace ?? meta.schema
    let table: Relation
    let physical = false
    let known = true
    if (call) {
      table = { name: token.name!, fields: rename([], columns), note: '表函数', definition: aliasToken }
      known = !!columns
    } else if (token.items) {
      const fields = subquery(token.items)
      if (!alias) continue
      table = { name: alias, fields: rename(fields, columns), note: '子查询', definition: aliasToken }
    } else {
      const name = token.name!
      const id = key(name, c.kind)
      const local = namespace ? undefined : ctes.get(id)
      const match = local ?? findTable(meta.tables.get(key(schema, c.kind)), name, c.kind)
      known = !!match
      table = match ?? { name, fields: [] }
      physical = !local && !table.local
    }
    sources.push({ table, ref: alias ?? table.name, schema, physical, token, alias: aliasToken, known })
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

// Completion visits the caret branch. Inspection visits each branch once,
// sharing the same CTE, derived-table and correlated-subquery resolution.
export function scopeAt(c: Context, meta: Metadata, visit?: (scope: Scope, body: Part[]) => void) {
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
        const definition = tokens[i++]
        const name = definition.name!
        const names = tokens[i]?.items
        if (names) i++
        if (tokens[i++]?.word !== 'AS') break
        if (tokens[i]?.word === 'NOT') i++
        if (tokens[i]?.word === 'MATERIALIZED') i++
        const body = tokens[i++]?.items
        if (!body) break
        const id = key(name, c.kind)
        if (recursive) ctes.set(id, { name, fields: rename([], names), note: 'CTE', definition })
        const fields = block(body, ctes, [], depth + 1)
        ctes.set(id, { name, fields: rename(fields, names), note: 'CTE', definition })
        if (tokens[i]?.word !== ',') break
        i++
      }
    }
    const inside =
      tokens === c.tokens || (!!tokens.length && tokens[0].from <= c.from && c.from <= tokens.at(-1)!.to)
    if (visit) {
      let output: Field[] | undefined
      for (let j = i; j <= tokens.length; j++) {
        if (j < tokens.length && !unions.has(tokens[j].word)) continue
        const part = tokens.slice(i, j)
        if (part[0]?.word === 'INSERT') {
          const select = part.findIndex((t) => t.word === 'SELECT')
          if (select > 0) bind(part.splice(0, select))
        }
        const fields = bind(part)
        output ??= fields
        i = j + 1
        if (['ALL', 'DISTINCT'].includes(tokens[i]?.word)) i++
      }
      return output ?? []
    }
    let body = branch(tokens.slice(i), inside ? c.from : -1)
    // INSERT INTO destination (...) SELECT ... FROM source has two separate
    // name scopes, even though both portions are at the same nesting depth.
    if (body[0]?.word === 'INSERT') {
      const select = body.findIndex((t) => t.word === 'SELECT')
      if (select >= 0) body = c.from < body[select].from ? body.slice(0, select) : body.slice(select)
    }
    if (tokens === c.block && c.clause === 'ON') body = body.filter((t) => t.from < c.from)
    return bind(body)

    function bind(body: Part[]) {
      const derived = new Set<Part[]>()
      const own = tableSources(c, meta, body, ctes, (items) => {
        derived.add(items)
        return block(items, ctes, [], depth + 1)
      })
      const output = projections(body, own, c)
      const sources = own.concat(
        parents.filter((p) => !own.some((s) => key(s.ref, c.kind) === key(p.ref, c.kind))),
      )
      const scope = { sources, own, ctes, output }
      if (tokens === c.block) active = scope
      visit?.(scope, body)
      // Scalar/EXISTS subqueries can also see the outer range variables.
      const groups = [body]
      while (groups.length) {
        for (const part of groups.pop()!) {
          if (!part.items || derived.has(part.items)) continue
          if (!visit && !(part.from < c.from && c.from < part.to)) continue
          if (['SELECT', 'WITH'].includes(part.items[0]?.word)) block(part.items, ctes, sources, depth + 1)
          else groups.push(part.items)
        }
      }
      return output
    }
  }
  block(c.tokens, new Map(), [], 0)
  return active ?? { sources: [], own: [], ctes: new Map<string, Relation>(), output: [] }
}
