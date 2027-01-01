import type { LineageDialect, SqlRange } from './model'
import { scanSql, type Token, type Statement } from '../sql/scan'

export type { Statement }
export function statementsOf(sql: string, dialect: LineageDialect) {
  return scanSql(sql, dialect).statements
}

const joinStarts = new Set(['JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'NATURAL', 'STRAIGHT_JOIN'])

// MySQL's catalog uses syntax that node-sql-parser 5.4 cannot always read.
// Rewrite only the parser input, never the editor text or its token ranges.
export function mysqlFallback(sql: string, { tokens, start, end }: Statement) {
  const groups: { open: number; leading: boolean; joined: boolean }[] = []
  // MySQL quotes window names in catalog definitions, while the parser
  // accepts only bare names here. Keep quoted columns and literals intact.
  const windowNames = new Map<string, string>()
  const windowClauses = new Set<number>()
  let used: Set<string> | undefined
  let nextName = 0
  let text: string[] | undefined
  function replace(token: Token, value: string) {
    text ??= sql.slice(start, end).split('')
    text.fill('', token.from - start, token.to - start)
    text[token.from - start] = value
  }
  for (const [i, token] of tokens.entries()) {
    const group = groups.at(-1)
    const { word, depth } = token
    if (word === 'WINDOW') windowClauses.add(depth)
    if (word === ')') windowClauses.delete(depth + 1)
    if (terminators.has(word) && word !== 'WINDOW') windowClauses.delete(depth)
    const previous = tokens[i - 1]?.word
    if (
      word.startsWith('`') &&
      word.endsWith('`') &&
      word.length > 2 &&
      (previous === 'OVER' ||
        (windowClauses.has(depth) &&
          (previous === 'WINDOW' || previous === ',') &&
          tokens[i + 1]?.word === 'AS' &&
          tokens[i + 2]?.word === '('))
    ) {
      used ??= new Set(tokens.map((t) => t.word))
      let temporary: string
      do {
        temporary = 'HW' + nextName++
      } while (used.has(temporary))
      const original = sql.slice(token.from, token.to)
      windowNames.set(temporary, original)
      replace(token, temporary + '\n'.repeat(original.split('\n').length - 1))
    }
    if (word === '(') {
      const leading = tokens[i - 1]?.word === 'FROM' || (group?.open === i - 1 && group.leading)
      groups.push({ open: i, leading, joined: false })
    } else if (word === ')') {
      groups.pop()
      if (!group?.leading || !group.joined) continue
      const before = tokens[group.open - 1].word
      const after = tokens[i + 1]
      // Unwrap only the left operand of a chain like FROM ((a JOIN b) LEFT JOIN c).
      if (before === '(' && joinStarts.has(after?.word)) {
        replace(tokens[group.open], ' ')
        replace(token, ' ')
      } else if (before === 'FROM' && after?.word === ')' && after.from === token.to) {
        // Otherwise the parser consumes the enclosing query's ')' as part of the JOIN.
        replace(token, ') ')
      }
    } else if (word === 'CHARSET' && group && tokens[group.open - 1]?.word === 'CAST') {
      // CAST(value AS CHAR[(length)] CHARSET name)
      const type = tokens[i - 1].word === ')' ? i - 4 : i - 1
      if (tokens[type]?.word === 'CHAR' && tokens[type - 1]?.word === 'AS') replace(token, 'CHARACTER SET')
    } else if (group?.leading) {
      if (word === 'JOIN' || word === 'STRAIGHT_JOIN') group.joined = true
      if (word === ',' || word === 'SELECT' || word === 'WITH' || word === 'UNION') group.leading = false
    }
  }
  if (!text) return
  const input = text.join('')
  if (input.length === text.length && !windowNames.size) return { input, windowNames }
  // Translate AST offsets back to the original UTF-16 document after insertions.
  const offsets = new Uint32Array(input.length + 1)
  let offset = 0
  for (const [i, part] of text.entries()) {
    offsets.fill(i, offset, offset + part.length)
    offset += part.length
  }
  offsets[offset] = text.length
  return { input, offsets, windowNames }
}

// Restore only window slots in the parsed tree, before formatting expressions.
export function restoreWindowNames(ast: unknown, names: Map<string, string>) {
  if (!names.size || !ast || typeof ast !== 'object') return
  const node = ast as { type?: string; as_window_specification?: unknown; expr?: { name: string }[] }
  if (node.type === 'window') {
    const ref = node.as_window_specification
    if (typeof ref === 'string' && names.has(ref)) node.as_window_specification = names.get(ref)
    if (Array.isArray(node.expr)) for (const def of node.expr) def.name = names.get(def.name) ?? def.name
  }
  for (const child of Object.values(ast)) restoreWindowNames(child, names)
}

function span(first: Token, last: Token): SqlRange {
  return { from: first.from, to: last.to, line: first.line }
}
const terminators = new Set([
  'FROM',
  'INTO',
  'WHERE',
  'GROUP',
  'ORDER',
  'HAVING',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'WINDOW',
  'LIMIT',
  'RETURNING',
  'FOR',
  'OFFSET',
])
// PostgreSQL's AST lacks locations on bare references. Index the projection
// lists in SQL order, keeping nested SELECTs and commas in functions separate.
export function positions(statement: Statement, offsets?: Uint32Array) {
  const { tokens } = statement
  const lists: SqlRange[][] = []
  const references = new Map<string, Token[]>()
  for (const [i, t] of tokens.entries()) {
    const name = t.word.replace(/^(["\u0060])(.+)\1$/, '$2')
    const items = references.get(name) ?? []
    items.push(t)
    references.set(name, items)
    if (t.word !== 'SELECT' && (t.word !== 'SET' || tokens[i - 1]?.word === 'CHARACTER')) continue
    const list: SqlRange[] = []
    lists.push(list)
    let first = i + 1
    for (let j = first; j <= tokens.length; j++) {
      const u = tokens[j]
      if (u && u.depth > t.depth) continue
      const end = !u || u.depth < t.depth || terminators.has(u.word)
      if (!end && u.word !== ',') continue
      if (j > first) list.push(span(tokens[first], tokens[j - 1]))
      if (end) break
      first = j + 1
    }
  }
  let index = 0
  return {
    next: () => lists[index++] ?? [],
    reference(
      value: unknown,
      column: string,
      qualifier: string,
      range?: SqlRange,
      clause?: string,
    ): SqlRange | undefined {
      const loc = (value as { loc?: { start: { offset: number; line: number }; end: { offset: number } } })
        .loc
      if (loc)
        return {
          from: statement.start + (offsets?.[loc.start.offset] ?? loc.start.offset),
          to: statement.start + (offsets?.[loc.end.offset] ?? loc.end.offset),
          line: statement.line + loc.start.line - 1,
        }
      const candidates = references.get(column.toUpperCase())
      if (!candidates) return
      const start =
        range?.from ?? (clause ? tokens.find((t) => t.word === clause)?.to : undefined) ?? statement.start
      const item = candidates.find(
        (t) =>
          t.from >= start &&
          t.to <= (range?.to ?? statement.end) &&
          (!qualifier || isQualified(t, qualifier)),
      )
      return item && span(item, item)
    },
  }
  function isQualified(t: Token, qualifier: string) {
    const i = tokens.indexOf(t)
    return (
      tokens[i - 1]?.word === '.' &&
      tokens[i - 2]?.word.replace(/["\u0060]/g, '') === qualifier.split('.').at(-1)!.toUpperCase()
    )
  }
}
