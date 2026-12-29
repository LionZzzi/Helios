import { parseBatch } from './batch'
import type { LineageDialect, DiagramNode } from './model'
import type { ImpactRow } from './impact'

export type LocalQuery = { title: string; sql: string; schema?: string; origin: string }
export type Reference = ImpactRow & { sql: string }

export async function findReferences(
  sources: LocalQuery[],
  dialect: LineageDialect,
  node: DiagramNode,
  column: string | undefined,
  signal: AbortSignal,
  database?: string,
) {
  const rows: Reference[] = []
  let skipped = 0
  let partial = 0
  let size = 0
  const inputs = sources.filter((source) => {
    if (!source.sql.trim() || source.sql.length > 250000 || size + source.sql.length > 2000000) {
      skipped++
      return false
    }
    size += source.sql.length
    return true
  })
  if (!inputs.length) return { rows, skipped, partial, checked: 0 }
  const results = await parseBatch(
    inputs.map((s) => s.sql),
    dialect,
    signal,
  )
  for (const [i, { result }] of results.entries()) {
    if (!result) {
      skipped++
      continue
    }
    if (result.warnings.length) partial++
    const source = inputs[i]
    const matches = result.nodes.filter(
      (n) =>
        (n.kind === 'table' || n.kind === 'view') &&
        n.name === node.name &&
        (!n.schema || !n.database || n.database === database) &&
        (n.schema || n.database || source.schema || node.schema) === node.schema &&
        result.edges.some((e) => e.from === n.id),
    )
    if (!matches.length) continue
    const reads = matches.flatMap((n) =>
      n.fields.filter((f) => !column || f.name === column || f.name === '*'),
    )
    if (column && !reads.length) continue
    const exact = reads.find((f) => f.name === column)
    const range = (exact ?? reads[0])?.ranges?.[0]
    const reason = column && !exact ? '通配符，列待核实' : '读取引用'
    rows.push({
      id: 'local:' + i,
      type: '本地 SQL',
      origin: source.origin,
      name: source.title,
      via: node.name + (column ? '.' + column : ''),
      depth: 1,
      reason: reason + (range ? ' · 第 ' + range.line + ' 行' : ''),
      sql: source.sql,
    })
  }
  return { rows, skipped, partial, checked: sources.length - skipped }
}
