import { parseBatch } from './batch'
import { mapView } from './views'
import { message, run } from '../api'
import { demoId, type Kind, type Table } from '../types'
import type { DiagramEdge, DiagramNode, LineageMetadata, LineageResult } from './model'

export type Target = { id: string; db: string; schema: string; kind: Kind }
export type Supplement = { nodes: DiagramNode[]; edges: DiagramEdge[]; warnings: string[] }

function resolve(node: DiagramNode, target: Target): Table | undefined {
  const { id, db, kind, schema } = target
  if (id === demoId) {
    if ([node.schema, node.database].some((s) => s && s !== 'main' && s !== db)) return
    return { name: node.name, schema: 'main' }
  }
  // The same two-part SQL name means schema.table in PostgreSQL and
  // database.table in MySQL, even if the initial offline dialect differed.
  const qualifier = node.schema || node.database
  if (node.database && node.schema && node.database !== db) return
  if (kind === 'mysql' && qualifier && qualifier !== db) return
  return { name: node.name, schema: kind === 'mysql' ? db : qualifier || schema || 'public' }
}

const keyOf = (table: Table) => JSON.stringify([table.schema, table.name])

// Keep the SQL result immutable. Fetch each physical object at most once, including
// upstream relations revealed by views. Never pass SQL text to the session.
export async function enrich(
  result: LineageResult,
  target: Target,
  signal: AbortSignal,
  options: { definitions?: boolean; downstream?: string } = {},
): Promise<Supplement> {
  const nodes: DiagramNode[] = result.nodes.map((node) => ({ ...node }))
  const edges: DiagramEdge[] = [...result.edges]
  const warnings: string[] = []
  const objects = new Map<string, { table: Table; refs: DiagramNode[] }>()
  const limit = 50
  for (const node of nodes) {
    if (node.kind !== 'table' && node.kind !== 'view') continue
    const table = resolve(node, target)
    if (!table) {
      node.issue = '对象不在所选数据库内'
      continue
    }
    const key = keyOf(table)
    const item = objects.get(key)
    if (item) item.refs.push(node)
    else objects.set(key, { table, refs: [node] })
  }

  function catalogObject(table: Table) {
    const key = keyOf(table)
    const known = objects.get(key)
    if (known) return known.refs[0]
    if (objects.size >= limit) {
      warnings.push('已达到 50 个对象上限，部分依赖未检查')
      return
    }
    const node: DiagramNode = {
      ...table,
      kind: 'table',
      id: 'catalog:' + key,
      origin: 'database',
      fields: [],
    }
    objects.set(key, { table, refs: [node] })
    nodes.push(node)
    return node
  }
  const definitions = new Map<DiagramNode, string>()
  const scan = new Set([options.downstream])
  let count = 0
  // Map iteration also visits the dependencies added below. The schema/name
  // index terminates cycles and protects the graph from duplicate nodes.
  for (const { table, refs } of objects.values()) {
    if (signal.aborted) break
    if (target.kind === 'mysql' && target.id !== demoId && table.schema !== target.db) {
      for (const ref of refs) ref.issue = '上游位于其他数据库，未读取字段'
      continue
    }
    if (++count > limit) {
      for (const ref of refs) ref.issue = '已达到本次元数据读取上限'
      continue
    }
    try {
      const metadata = await run<LineageMetadata>(target.id, target.db, {
        action: 'lineageMetadata',
        table,
      })
      if (signal.aborted) break
      let definition: string | null = null
      if (
        options.definitions &&
        metadata.kind === 'view' &&
        !metadata.warning &&
        refs.some((n) => !n.write)
      ) {
        try {
          definition = await run<string | null>(target.id, target.db, { action: 'viewDefinition', table })
          if (!definition) warnings.push(table.name + ' · 视图定义不可见，仅表级')
        } catch {
          warnings.push(table.name + ' · 无法读取视图定义，仅表级')
        }
      }
      if (signal.aborted) break
      for (const node of refs) {
        node.metadata = metadata
        node.catalogSchema = table.schema
        if (definition && !node.write) definitions.set(node, definition)
        if (scan.has(node.id)) {
          try {
            const consumers = await run<Table[]>(target.id, target.db, { action: 'viewConsumers', table })
            if (signal.aborted) break
            for (const child of consumers) {
              const consumer = catalogObject(child)
              if (!consumer) break
              if (consumer === node) continue
              if (edges.length >= 500) {
                warnings.push('依赖过多，部分下游未展开')
                break
              }
              if (!edges.some((e) => e.from === node.id && e.to === consumer.id))
                edges.push({ from: node.id, to: consumer.id, origin: 'database' })
              scan.add(consumer.id)
            }
          } catch {
            warnings.push(node.name + ' · 下游视图未检查，请核对权限和版本')
          }
        }
        if (node.write) continue
        if (metadata.warning) warnings.push(node.name + ' · ' + metadata.warning)
        for (const dependency of metadata.dependencies) {
          if (edges.length >= 500) {
            warnings.push('依赖过多，部分上游未展开。')
            break
          }
          const upstream = catalogObject(dependency)
          if (!upstream) break
          const from = upstream.id
          if (from !== node.id && !edges.some((e) => e.from === from && e.to === node.id))
            edges.push({ from, to: node.id, origin: 'database' })
        }
      }
    } catch (e) {
      for (const node of refs) node.issue = message(e).slice(0, 200)
    }
  }
  if (definitions.size && !signal.aborted) {
    try {
      const results = await parseBatch([...definitions.values()], target.kind, signal)
      for (const [i, node] of [...definitions.keys()].entries()) {
        const sources = edges
          .filter((e) => e.to === node.id)
          .map((e) => nodes.find((n) => n.id === e.from)!)
        const parsed = results[i]?.result
        if (!parsed || !mapView(node, sources, parsed))
          warnings.push(node.name + ' · 无法核对视图列，仅表级')
      }
    } catch {
      warnings.push('视图定义解析失败，仅展示表级依赖')
    }
  }
  for (const edge of edges) {
    if (edge.origin && !nodes.find((n) => n.id === edge.to)?.fromView) {
      const input = nodes.find((n) => n.id === edge.from)
      if (input) input.incompleteDownstream = true
    }
  }
  return { nodes, edges, warnings: [...new Set(warnings)] }
}
