import type { DiagramNode, LineageResult, LineageField, FieldSource, Condition } from './model'
import { fieldGraph } from './fields'

// View column aliases can be specified outside the SELECT. Bind by ordinal
// only after all source objects, projected names and arity have been checked.
export function mapView(
  view: DiagramNode,
  sources: DiagramNode[],
  result: LineageResult,
  keepPositions = false,
) {
  if (!view.metadata || view.write || result.warnings.length || result.statements?.length !== 1)
    return false
  const output = result.nodes.find((n) => n.kind === 'result')
  if (!output) return false
  const physical = new Map<string, DiagramNode>()
  const nodes: DiagramNode[] = result.nodes.map((node) => {
    if (node.kind !== 'table') return node
    const schema = node.schema || node.database
    const matches = sources.filter(
      (s) => s.name === node.name && (!schema || (s.schema ?? s.database ?? s.catalogSchema) === schema),
    )
    if (matches.length !== 1 || !matches[0].metadata) return node
    physical.set(node.id, matches[0])
    return { ...node, metadata: matches[0].metadata }
  })
  if (nodes.some((n) => n.kind === 'table' && !physical.has(n.id))) return false
  const mapped = projectColumns(nodes, physical, output, view.metadata.columns)
  if (!mapped?.every((field) => !!field)) return false
  if (!keepPositions)
    for (const column of mapped) column.ranges = view.fields.find((f) => f.name === column.name)?.ranges
  // Retain explicit SQL references missing from the catalog as unresolved.
  view.fields = [
    ...mapped,
    ...view.fields.filter((f) => f.name !== '*' && !mapped.some((m) => m.name === f.name)),
  ]
  view.fromView = true
  view.criteria = result.nodes.flatMap((n) => (n.criteria ?? []).map((c) => n.name + ' · ' + c))
  return true
}

// A definition may contain private CTEs and subqueries. Trace them back to
// catalog columns before attaching the projection to a view or procedure.
export function projectColumns(
  nodes: DiagramNode[],
  physical: Map<string, DiagramNode>,
  output: DiagramNode,
  columns?: { name: string }[],
) {
  const graph = fieldGraph(nodes)
  const rows = graph.rows.get(output.id)!
  // Preserve ordinals even if an individual expression fails. Views require
  // all columns, while a procedure can still report its other assignments.
  if ((columns && rows.length !== columns.length) || rows.some((row) => row.name === '*')) return
  return rows.map((row, i): LineageField | undefined => {
    const roots: FieldSource[] = []
    const seen = new Set([row])
    for (const current of seen) {
      if (current.issue || current.pending) return
      const origin = physical.get(current.nodeId)
      if (origin) {
        if (!current.column && origin.kind !== 'procedure') return
        roots.push({ nodeId: origin.id, column: current.name })
      } else for (const parent of graph.up.get(current) ?? []) seen.add(parent)
    }
    const name = columns?.[i].name ?? row.name
    const field = output.fields[row.sqlIndex!]
    if (!field) return
    const direct =
      field.direct &&
      [...seen].every(
        (r) => physical.has(r.nodeId) || nodes.find((n) => n.id === r.nodeId)?.fields[r.sqlIndex!]?.direct,
      )
    const conditions: Condition[] = []
    for (const influence of graph.influences) {
      if (!influence.targets.some((r) => seen.has(r))) continue
      const inputs = new Set([influence.source])
      for (const input of inputs) {
        const origin = physical.get(input.nodeId)
        if (origin && (input.column || origin.kind === 'procedure'))
          conditions.push({ nodeId: origin.id, column: input.name, role: influence.condition.role })
        for (const parent of graph.up.get(input) ?? []) inputs.add(parent)
      }
    }
    return {
      name,
      sources: roots,
      conditions,
      direct,
      ranges: field.ranges,
      expression: row.expanded ? row.name : field.expression,
      transformation: field.transformation,
    }
  })
}
