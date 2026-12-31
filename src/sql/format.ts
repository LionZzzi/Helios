import type { Kind } from '../types'
import { scanSql } from './scan'

const mysqlViewOptions = /^CREATE\s+(?:ALGORITHM|DEFINER|SQL SECURITY)\b/i

export async function editableViewSql(ddl: string, kind: Kind) {
  if (!/^CREATE\s+VIEW\b/i.test(ddl) && !(kind === 'mysql' && mysqlViewOptions.test(ddl)))
    throw Error('视图定义已变更，请刷新后重试')
  const sql = (await formatDdl(ddl, kind)) || ddl
  return sql.replace(/^CREATE\s+/i, 'CREATE OR REPLACE ')
}

export async function formatDdl(source: string, kind: Kind) {
  try {
    const { format } = await import('sql-formatter')
    const pretty = (sql: string) =>
      format(sql, {
        language: kind === 'postgres' ? 'postgresql' : 'mysql',
        keywordCase: 'upper',
        expressionWidth: 28,
      })

    // SHOW CREATE VIEW can include ALGORITHM, DEFINER and SQL SECURITY before
    // VIEW. Keep that header intact, even when a quoted name contains " AS ".
    if (kind === 'mysql' && mysqlViewOptions.test(source)) {
      const tokens = scanSql(source, kind).statements[0].tokens
      const as = tokens.find((t) => t.depth === 0 && t.word === 'AS')
      if (!as) return ''
      const check = /\s+WITH\s+(?:(?:CASCADED|LOCAL)\s+)?CHECK\s+OPTION\s*;?\s*$/i.exec(source)
      const body = pretty(source.slice(as.to, check?.index))
      return source.slice(0, as.to) + '\n' + body + (check ? '\n' + check[0].trim() : '')
    }
    return pretty(source)
  } catch {
    // Server-specific syntax can be valid even if the formatter cannot parse it.
    return ''
  }
}
