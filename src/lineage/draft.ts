import { group } from '../sql/context'
import { scanSql } from '../sql/scan'
import { analyze } from './analyze'
import { procedureStatements } from './procedures'
import type { LineageDialect, LineageResult } from './model'

// Definition copies retain their complete, editable text. For syntax the
// SELECT parser does not accept, keep the original document coordinates.
export function analyzeDraft(sql: string, dialect: LineageDialect): LineageResult {
  if (!/\bCREATE\b/i.test(sql)) return analyze(sql, dialect)
  const { statements } = scanSql(sql, dialect)
  const header = statements[0]?.tokens
  if (header?.[0]?.word !== 'CREATE') return analyze(sql, dialect)
  if (header[1]?.word === 'MATERIALIZED' && header[2]?.word === 'VIEW' && dialect === 'postgres') {
    const t = header[1]
    return analyze(sql.slice(0, t.from) + ' '.repeat(t.to - t.from) + sql.slice(t.to), dialect)
  }
  if (header[1]?.word === 'TABLE' && statements.length === 1 && !header.some((t) => t.word === 'SELECT')) {
    const parts = group(sql, header, dialect)
    const open = parts.findIndex((t) => t.items)
    const name = parts[open - 1]?.name
    if (name && parts[open].to <= sql.length) {
      const qualifier = parts[open - 2]?.word === '.' ? parts[open - 3]?.name : undefined
      const items = parts[open].items ?? []
      const columns = items.filter((_, i) => i === 0 || items[i - 1].word === ',')
      const fields = columns.flatMap((t) => {
        const name = t.name
        if (
          !name ||
          [
            'CONSTRAINT',
            'PRIMARY',
            'KEY',
            'INDEX',
            'CHECK',
            'FOREIGN',
            'UNIQUE',
            'EXCLUDE',
            'SPATIAL',
            'FULLTEXT',
            'LIKE',
          ].includes(t.word)
        )
          return []
        return [
          {
            name,
            expression: name,
            sources: [],
            ranges: [{ from: t.from, to: t.to, line: sql.slice(0, t.from).split('\n').length }],
          },
        ]
      })
      if (fields.length)
        return {
          nodes: [
            {
              id: 'n1',
              kind: 'table',
              name,
              fields,
              statement: 1,
              write: 'CREATE',
              ...(dialect === 'mysql' ? { database: qualifier } : { schema: qualifier }),
            },
          ],
          edges: [],
          statements: [{ index: 1, operation: 'CREATE', line: header[0].line }],
          warnings: ['建表定义仅展示声明的字段，没有可追溯的来源查询。'],
        }
    }
  }
  const type = header.find(
    (t) => !t.depth && ['TABLE', 'VIEW', 'PROCEDURE', 'FUNCTION', 'TRIGGER', 'INDEX'].includes(t.word),
  )
  if (type?.word !== 'PROCEDURE') return analyze(sql, dialect)
  const offsets: number[] = []
  const { parts, variables, warnings } = procedureStatements(sql, dialect, offsets)
  const input = sql.replace(/[^\n]/g, ' ').split('')
  let included = 0
  for (const [i, part] of parts.entries()) {
    const offset = offsets[i]
    if (offset < 0 || !part) continue
    for (let j = 0; j < part.length; j++) input[offset + j] = part[j]
    const end = offset + part.length
    const semicolon = sql.indexOf(';', end)
    if (semicolon >= 0) input[semicolon] = ';'
    included++
  }
  if (!included) throw Error('未找到可直接定位的静态 SQL，请将待分析语句复制到草稿中。')
  const result = analyze(input.join(''), dialect, variables?.names)
  result.warnings.unshift(
    '只分析过程内可定位的静态 SQL。写入按文本顺序展示，未模拟分支、循环及调用。',
    ...warnings,
  )
  return result
}
