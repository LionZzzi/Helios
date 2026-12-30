import type { LineageDialect, SqlRange } from './model'

type Token = SqlRange & { word: string; depth: number }
export type Statement = { tokens: Token[]; start: number; end: number; line: number }

// Keep offsets in the original document (UTF-16, like CodeMirror). Separators
// inside comments, quoted identifiers and PostgreSQL dollar strings are data.
export function statementsOf(sql: string, dialect: LineageDialect) {
  const result: Statement[] = []
  let tokens: Token[] = []
  let depth = 0,
    line = 1,
    i = 0
  function finish() {
    if (tokens.length)
      result.push({ tokens, start: tokens[0].from, line: tokens[0].line, end: tokens.at(-1)!.to })
    tokens = []
    depth = 0
  }
  const pg = dialect === 'postgres'
  const identifier = /[\p{L}\p{N}_$]+/uy
  const dollar = /\$(?:[a-z_]\w*)?\$/iy
  while (i < sql.length) {
    const from = i,
      startLine = line,
      c = sql[i++]
    if (c === '\n') {
      line++
      continue
    }
    if (/\s/.test(c)) continue
    if (c === ';') {
      finish()
      continue
    }
    if (
      (c === '-' && sql[i] === '-' && (pg || !sql[i + 1] || /\s/.test(sql[i + 1]))) ||
      (!pg && c === '#')
    ) {
      const end = sql.indexOf('\n', i)
      i = end < 0 ? sql.length : end
      continue
    }
    if (c === '/' && sql[i] === '*') {
      i++
      let count = 1
      while (i < sql.length && count) {
        if (pg && sql.startsWith('/*', i)) {
          count++
          i += 2
        } else if (sql.startsWith('*/', i)) {
          count--
          i += 2
        } else if (sql[i++] === '\n') line++
      }
      if (count) throw Error('SQL 解析失败，注释未闭合（第 ' + startLine + ' 行）')
      continue
    }
    dollar.lastIndex = from
    const tag = pg && c === '$' && dollar.exec(sql)?.[0]
    identifier.lastIndex = from
    if (tag) {
      const end = sql.indexOf(tag, from + tag.length)
      i = end < 0 ? sql.length : end + tag.length
    } else if (c === "'" || c === '"' || c === '\u0060') {
      const escapes = !pg || (c === "'" && /[eE]/.test(sql[from - 1] ?? ''))
      while (i < sql.length) {
        const ch = sql[i++]
        if (ch === '\\' && escapes && i < sql.length) i++
        else if (ch === c) {
          if (sql[i] !== c) break
          i++
        }
      }
    } else if (identifier.test(sql)) i = identifier.lastIndex
    const value = sql.slice(from, i)
    line += value.split('\n').length - 1
    if (c === ')') depth--
    tokens.push({ word: value.toUpperCase(), from, to: i, line: startLine, depth })
    if (c === '(') depth++
  }
  finish()
  return result
}

const joinStarts = new Set(['JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'NATURAL', 'STRAIGHT_JOIN'])

// MySQL serializes a chain as FROM ((a JOIN b) LEFT JOIN c). node-sql-parser
// 5.4 expects the leading parentheses to close together. Only unwrap a JOIN
// on the left of another JOIN, preserving subqueries, right operands and offsets.
export function mysqlJoinFallback(sql: string, { tokens, start, end }: Statement) {
  const groups: { open: number; leading: boolean; joined: boolean }[] = []
  let text: string[] | undefined
  for (const [i, token] of tokens.entries()) {
    const group = groups.at(-1)
    const { word } = token
    if (word === '(') {
      const leading = tokens[i - 1]?.word === 'FROM' || (group?.open === i - 1 && group.leading)
      groups.push({ open: i, leading, joined: false })
    } else if (word === ')') {
      groups.pop()
      if (
        group?.leading &&
        group.joined &&
        tokens[group.open - 1].word === '(' &&
        joinStarts.has(tokens[i + 1]?.word)
      ) {
        text ??= sql.slice(start, end).split('')
        text[tokens[group.open].from - start] = ' '
        text[token.from - start] = ' '
      }
    } else if (group?.leading) {
      if (word === 'JOIN' || word === 'STRAIGHT_JOIN') group.joined = true
      if (word === ',' || word === 'SELECT' || word === 'WITH' || word === 'UNION') group.leading = false
    }
  }
  return text?.join('')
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
export function positions(statement: Statement) {
  const { tokens } = statement
  const lists: SqlRange[][] = []
  const references = new Map<string, Token[]>()
  for (const [i, t] of tokens.entries()) {
    const name = t.word.replace(/^(["\u0060])(.+)\1$/, '$2')
    const items = references.get(name) ?? []
    items.push(t)
    references.set(name, items)
    if (t.word !== 'SELECT' && t.word !== 'SET') continue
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
          from: statement.start + loc.start.offset,
          to: statement.start + loc.end.offset,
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
