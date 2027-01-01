import { w } from '../work'
import type { Target } from './enrich'
import type { LocalQuery } from './references'

export function workspaceQueries(target: Target): LocalQuery[] {
  const matches = (q: { id: string; db: string }) => q.id === target.id && q.db === target.db
  return [
    ...w.tabs.filter((t) => t.type === 'query' && matches(t)).map((t) => ({ ...t, origin: '打开的查询' })),
    ...w.library.filter(matches).map((t) => ({ ...t, origin: 'SQL 库' })),
    ...w.history
      .filter((t) => matches(t) && !t.error)
      .map((t) => ({ ...t, origin: '执行历史 ' + (t.date ?? '') + ' ' + t.time })),
  ].map((q) => ({
    title: q.title,
    sql: q.sql,
    origin: q.origin,
    schema: target.kind === 'postgres' ? q.schema || 'public' : target.db,
  }))
}
