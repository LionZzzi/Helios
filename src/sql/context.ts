import type { Kind } from '../types'
import { scanSql, type Token } from './scan'

export type Part = {
  word: string
  from: number
  to: number
  name?: string
  items?: Part[]
}

function identifierQuote(kind: Kind) {
  return kind === 'postgres' ? '"' : '\x60'
}

function identifier(text: string, kind: Kind) {
  const q = identifierQuote(kind)
  if (text.startsWith(q)) {
    return text.slice(1, text.length > 1 && text.endsWith(q) ? -1 : undefined).replaceAll(q + q, q)
  }
  if (/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(text)) return kind === 'postgres' ? text.toLowerCase() : text
}

// Keep an unfinished parenthesis open to the end of this statement. A call,
// nested SELECT or column list then occupies just one slot in its parent.
export function group(sql: string, tokens: Token[], kind: Kind) {
  const root: Part[] = []
  const stack = [root]
  for (const token of tokens) {
    const { word, from, to } = token
    if (word === ')' && stack.length > 1) {
      stack.pop()
      stack.at(-1)!.at(-1)!.to = to
      continue
    }
    const part: Part = { word, from, to, name: identifier(sql.slice(from, to), kind) }
    stack.at(-1)!.push(part)
    if (word === '(') {
      part.to = sql.length + 1
      part.items = []
      stack.push(part.items)
    }
  }
  return root
}

export const boundaries = new Set(
  'WHERE ON GROUP ORDER HAVING LIMIT OFFSET RETURNING UNION EXCEPT INTERSECT SET VALUES FOR USING WINDOW FETCH INTO SELECT'.split(
    ' ',
  ),
)
const joins = new Set('JOIN STRAIGHT_JOIN INNER OUTER CROSS LEFT RIGHT FULL NATURAL'.split(' '))
const introducers = new Set(['FROM', 'JOIN', 'STRAIGHT_JOIN', 'UPDATE', 'INTO'])

// Use the same table and alias rules to plan metadata reads and to bind
// columns. The unfinished word at the caret might be a clause, not an alias.
export function* tableTerms(tokens: Part[], editing: number) {
  let inList = false
  for (let i = 0; i < tokens.length; i++) {
    const { word } = tokens[i]
    // These words are operators or locking clauses here, not table introducers.
    if (word === 'FROM' && tokens[i - 1]?.word === 'DISTINCT') continue
    if (word === 'UPDATE' && ['FOR', 'KEY', 'DO', 'DUPLICATE'].includes(tokens[i - 1]?.word)) continue
    if (boundaries.has(word)) inList = false
    if (!introducers.has(word) && !(inList && word === ',')) continue
    inList = true
    let next = i + 1
    if (tokens[next]?.word === 'ONLY' || tokens[next]?.word === 'LATERAL') next++
    const qualified = tokens[next]?.name && tokens[next + 1]?.word === '.'
    const namespace = qualified ? tokens[next].name : undefined
    if (qualified) next += 2
    const token = tokens[next]
    if (!token || boundaries.has(token.word) || joins.has(token.word)) continue
    if (!token.name && !token.items) continue
    next++
    const call = !!token.name && !!tokens[next]?.items && word !== 'INTO'
    if (call) next++
    if (tokens[next]?.word === 'AS') next++
    const aliasPart = tokens[next]
    const alias =
      aliasPart?.name &&
      aliasPart.from !== editing &&
      !boundaries.has(aliasPart.word) &&
      !joins.has(aliasPart.word)
        ? aliasPart.name
        : undefined
    yield {
      namespace,
      token,
      call,
      alias,
      aliasToken: alias ? aliasPart : undefined,
      columns: tokens[next + 1]?.items,
    }
    i = next - 1
  }
}

export function cursorContext(sql: string, pos: number, kind: Kind, explicit: boolean) {
  const { current, suppressed, statements } = scanSql(sql, kind, pos)
  if (suppressed) return
  const active = current.find((t) => t.from < pos && pos <= t.to)
  const typed = active ? sql.slice(active.from, pos) : ''
  const prefix = identifier(typed, kind) ?? ''
  const quoted = typed.startsWith(identifierQuote(kind))
  const from = prefix || quoted ? active!.from : pos
  const to = from < pos ? active!.to : pos
  const tokens = group(sql, current, kind)
  let block = tokens
  let nested = tokens
  for (;;) {
    const child = nested.find((t) => t.items && t.from < from && from < t.to)?.items
    if (!child) break
    nested = child
    if (['SELECT', 'WITH'].includes(child[0]?.word)) block = child
  }
  const before = nested.filter((t) => t.to <= from)
  const qualifiers: string[] = []
  while (before.at(-1)?.word === '.' && before.at(-2)?.name) {
    before.pop()
    qualifiers.unshift(before.pop()!.name!)
  }
  const previous = before.at(-1)?.word
  const clause = block
    .filter(
      (t) =>
        t.to <= from &&
        /^(SELECT|FROM|JOIN|WHERE|ON|GROUP|ORDER|HAVING|LIMIT|RETURNING|UPDATE|INTO|SET|VALUES|USING|UNION)$/.test(
          t.word,
        ),
    )
    .at(-1)?.word
  const table =
    nested === block &&
    (['FROM', 'JOIN', 'STRAIGHT_JOIN', 'UPDATE', 'INTO', 'TABLE'].includes(previous ?? '') ||
      (previous === ',' && clause === 'FROM'))
  const insertColumns = clause === 'INTO' && nested !== block && block.some((t) => t.items === nested)
  const setTarget =
    kind === 'postgres' && clause === 'SET' && nested === block && (previous === 'SET' || previous === ',')
  const used = new Set(insertColumns ? before.map((t) => t.name).filter(Boolean) : [])
  const expected =
    previous === 'GROUP' || previous === 'ORDER'
      ? 'BY'
      : ['LEFT', 'RIGHT', 'OUTER', 'INNER', 'CROSS', 'FULL', 'NATURAL'].includes(previous ?? '')
        ? 'JOIN'
        : previous === 'INSERT'
          ? 'INTO'
          : previous === 'DELETE'
            ? 'FROM'
            : undefined
  const whitespace = /\s/.test(sql[pos - 1] ?? '')
  let offerOn = false
  if (
    nested === block &&
    clause === 'JOIN' &&
    !table &&
    previous !== 'AS' &&
    before.at(-1)?.name &&
    !qualifiers.length &&
    !quoted &&
    (whitespace || /^on?$/i.test(prefix))
  ) {
    const join = before.map((t) => t.word).lastIndexOf('JOIN')
    const modifiers = before.slice(Math.max(0, join - 3), join)
    const next = block.find((t) => t.from >= to)
    offerOn =
      !modifiers.some((t) => t.word === 'CROSS' || t.word === 'NATURAL') &&
      next?.word !== 'ON' &&
      next?.word !== 'USING'
  }
  if (!explicit && !prefix && !quoted && !qualifiers.length) {
    if ((!whitespace && !(insertColumns && sql[pos - 1] === '(')) || /[\p{L}\p{N}_$]/u.test(sql[pos] ?? ''))
      return
    if (
      !table &&
      !expected &&
      !offerOn &&
      !insertColumns &&
      !['SELECT', 'DISTINCT', 'ON', 'WHERE', 'BY', 'HAVING', 'SET', 'AND', 'OR', 'RETURNING', ','].includes(
        previous ?? '',
      )
    )
      return
  }
  return {
    sql,
    kind,
    from,
    to,
    prefix,
    quoted,
    qualifiers,
    clause,
    table,
    expected,
    offerOn,
    targetColumn: insertColumns || setTarget,
    used,
    tokens,
    block,
    previous,
    statements,
  }
}
export type Cursor = NonNullable<ReturnType<typeof cursorContext>>
