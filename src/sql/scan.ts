import type { Kind } from '../types'

export type Token = { from: number; to: number; line: number; word: string; depth: number }
export type Statement = { tokens: Token[]; start: number; end: number; line: number }

// Keep offsets in the original document (UTF-16, like CodeMirror). Separators
// inside comments, quoted identifiers and PostgreSQL dollar strings are data.
export function scanSql(sql: string, dialect: Kind, cursor = -1) {
  let current: Token[] = []
  let suppressed = false
  let start = 0
  // Completion also runs at the end of unfinished strings and comments.
  function literal(from: number, to: number, closed: boolean) {
    if (cursor > from && (cursor < to || (!closed && cursor === to))) suppressed = true
  }
  const result: Statement[] = []
  let tokens: Token[] = []
  let depth = 0,
    line = 1,
    i = 0
  function finish(end: number) {
    if (cursor >= start && cursor <= end) current = tokens
    start = end + 1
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
      finish(from)
      continue
    }
    if (
      (c === '-' && sql[i] === '-' && (pg || !sql[i + 1] || /\s/.test(sql[i + 1]))) ||
      (!pg && c === '#')
    ) {
      const end = sql.indexOf('\n', i)
      i = end < 0 ? sql.length : end
      literal(from, i, false)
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
      literal(from, i, count === 0)
      if (count && cursor < 0) throw Error('SQL 解析失败，注释未闭合（第 ' + startLine + ' 行）')
      continue
    }
    dollar.lastIndex = from
    const tag = pg && c === '$' && dollar.exec(sql)?.[0]
    identifier.lastIndex = from
    if (tag) {
      const end = sql.indexOf(tag, from + tag.length)
      i = end < 0 ? sql.length : end + tag.length
      literal(from, i, end >= 0)
    } else if (c === "'" || c === '"' || c === '\u0060') {
      let closed = false
      const escapes = !pg || (c === "'" && /[eE]/.test(sql[from - 1] ?? ''))
      while (i < sql.length) {
        const ch = sql[i++]
        if (ch === '\\' && escapes && i < sql.length) i++
        else if (ch === c) {
          if (sql[i] !== c) {
            closed = true
            break
          }
          i++
        }
      }
      if (c === "'" || (!pg && c === '"')) literal(from, i, closed)
    } else if (identifier.test(sql)) i = identifier.lastIndex
    const value = sql.slice(from, i)
    line += value.split('\n').length - 1
    if (c === ')') depth--
    tokens.push({ word: value.toUpperCase(), from, to: i, line: startLine, depth })
    if (c === '(') depth++
  }
  finish(sql.length)
  return { statements: result, current, suppressed }
}
