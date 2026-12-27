import { analyze } from './analyze'
import type { LineageDialect } from './model'

// The parser has no database bridge. It only sees the text and dialect.
self.onmessage = ({ data }: MessageEvent<{ sql: string; dialect: LineageDialect }>) => {
  try {
    const result = analyze(data.sql, data.dialect)
    if (result.nodes.length > 200 || result.edges.length > 500)
      throw Error('对象或关系过多，请分段分析 SQL。')
    self.postMessage({ result })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '无法解析这段 SQL。' })
  }
}
