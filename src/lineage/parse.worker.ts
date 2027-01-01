import { analyze } from './analyze'
import { analyzeDraft } from './draft'
import type { LineageDialect } from './model'

function parse(sql: string, dialect: LineageDialect, variables?: Set<string>, draft = false) {
  try {
    if (sql.length > 250000) throw Error('SQL 超过 25 万字符，请分段分析。')
    const result = draft ? analyzeDraft(sql, dialect) : analyze(sql, dialect, variables)
    if (result.nodes.length > 200 || result.edges.length > 500)
      throw Error('对象或关系过多，请分段分析 SQL。')
    return { result }
  } catch (e) {
    return { error: e instanceof Error ? e.message : '无法解析这段 SQL。' }
  }
}
type Request = { sql: string; batch?: string[]; dialect: LineageDialect; variables?: Set<string> }
self.onmessage = ({ data }: MessageEvent<Request>) => {
  self.postMessage(
    data.batch
      ? data.batch.map((sql) => parse(sql, data.dialect, data.variables))
      : parse(data.sql, data.dialect, undefined, true),
  )
}
