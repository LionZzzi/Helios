import { parseBatch } from './batch'
import { fieldGraph } from './fields'
import { resolveWrites } from './projections'
import { mapView } from './views'
import { message, run } from '../api'
import { quoted } from '../connections'
import type { Kind, Table } from '../types'
import type { DiagramEdge, DiagramNode, LineageMetadata, LineageResult } from './model'

export type Target = { id: string; db: string; schema: string; kind: Kind }
export type Supplement = { nodes: DiagramNode[]; edges: DiagramEdge[]; warnings: string[] }
type ViewInput = { sql: string; result: LineageResult; selected: string }
type CatalogEntry = { metadata?: LineageMetadata; definition?: string | null; issue?: string }

function resolve(node: DiagramNode, target: Target): Table | undefined {
  const { db, kind, schema } = target
  // The same two-part SQL name means schema.table in PostgreSQL and
  // database.table in MySQL, even if the selected SQL dialect differed.
  const qualifier = node.schema || node.database
  if (node.database && node.schema && node.database !== db) return
  if (kind === 'mysql' && qualifier && qualifier !== db) return
  return { name: node.name, schema: kind === 'mysql' ? db : qualifier || schema || 'public' }
}

const keyOf = (table: Table) => JSON.stringify([table.schema, table.name])
const limit = 50

// Only an explicit tree action can replace the generated SELECT. Parse the
// editable CREATE statement itself so all projection ranges point into it.
async function viewInput(
  table: Table,
  target: Target,
  signal: AbortSignal,
  load: (table: Table) => Promise<CatalogEntry>,
): Promise<ViewInput | undefined> {
  const { metadata, definition } = await load(table)
  if (signal.aborted || !metadata || !definition || metadata.dependencies.length >= limit) return
  const path = [table.schema, table.name].map((name) => quoted(target.kind, name)).join('.')
  const sql = 'CREATE VIEW ' + path + ' AS\n' + definition
  const [parsed] = await parseBatch([sql], target.kind, signal)
  const result = parsed?.result
  if (!result || result.warnings.length || result.statements?.length !== 1) return
  const view = result.nodes.find((n) => n.kind === 'view' && n.write === 'CREATE')
  if (!view || view.name !== table.name || (view.schema ?? view.database) !== table.schema) return
  // Do not follow a name that resolves outside the visible catalog dependencies.
  const dependencies = new Set(metadata.dependencies.map(keyOf))
  const references = new Set<string>()
  const nodes: DiagramNode[] = result.nodes.map((node) => ({ ...node }))
  for (const node of nodes) {
    if (node.kind !== 'table') continue
    const input = resolve(node, target)
    if (signal.aborted || !input || !dependencies.has(keyOf(input))) return
    references.add(keyOf(input))
    node.metadata = (await load(input)).metadata
    if (!node.metadata) return
  }
  if (signal.aborted || references.size !== dependencies.size) return
  // Check the actual projection (including expanded stars) without adding
  // catalog columns to the output. They would mask missing SQL fields.
  const graph = fieldGraph(nodes)
  const rows = graph.rows.get(view.id)!
  if (
    rows.length !== metadata.columns.length ||
    rows.some((row, i) => row.name !== metadata.columns[i].name)
  )
    return
  for (const fields of graph.rows.values())
    if (fields.some((row) => row.issue || row.pending || row.name === '*')) return
  return { sql, result, selected: view.id }
}

// Keep the SQL result immutable. Fetch each physical object at most once, including
// upstream relations revealed by views. Never pass SQL text to the session.
export async function enrich(
  result: LineageResult,
  target: Target,
  signal: AbortSignal,
  options: {
    definitions?: boolean
    downstream?: string
    treeView?: DiagramNode
    onDefinition?: (node: DiagramNode, sql: string) => void
  } = {},
): Promise<Supplement & { input?: ViewInput }> {
  const warnings: string[] = []
  async function read(table: Table, withDefinition: boolean) {
    let metadata: LineageMetadata
    try {
      metadata = await run<LineageMetadata>(target.id, target.db, { action: 'lineageMetadata', table })
    } catch (e) {
      return { issue: message(e).slice(0, 200) }
    }
    let definition: string | null = null
    if (!signal.aborted && withDefinition && metadata.kind === 'view' && !metadata.warning) {
      try {
        definition = await run<string | null>(target.id, target.db, { action: 'viewDefinition', table })
        if (!definition) warnings.push(table.name + ' · 视图定义不可见，仅表级')
      } catch {
        warnings.push(table.name + ' · 无法读取视图定义，仅表级')
      }
    }
    return { metadata, definition }
  }

  // Reuse the view and its direct inputs in either the CREATE or SELECT graph.
  const catalog = new Map<string, CatalogEntry>()
  async function load(table: Table, withDefinition = true) {
    const key = keyOf(table)
    const entry = catalog.get(key) ?? (await read(table, withDefinition))
    catalog.set(key, entry)
    return entry
  }
  const root = options.treeView && resolve(options.treeView, target)
  let input: ViewInput | undefined
  if (root && !signal.aborted) {
    try {
      input = await viewInput(root, target, signal, load)
    } catch {
      warnings.push(root.name + ' · 无法解析 CREATE VIEW，保留 SELECT * 查询')
    }
  }
  const analysis = input?.result ?? result
  const nodes: DiagramNode[] = analysis.nodes.map((node) => ({ ...node }))
  const edges: DiagramEdge[] = [...analysis.edges]
  const objects = new Map<string, { table: Table; refs: DiagramNode[] }>()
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
    if (target.kind === 'mysql' && table.schema !== target.db) {
      for (const ref of refs) ref.issue = '上游位于其他数据库，未读取字段'
      continue
    }
    if (++count > limit) {
      for (const ref of refs) ref.issue = '已达到本次元数据读取上限'
      continue
    }
    const { metadata, definition, issue } = await load(
      table,
      !!options.definitions && refs.some((n) => !n.write),
    )
    if (signal.aborted) break
    if (!metadata) {
      for (const node of refs) node.issue = issue
      continue
    }
    for (const node of refs) {
      node.metadata = metadata
      node.catalogSchema = table.schema
      if (definition && !node.write) {
        definitions.set(node, definition)
        options.onDefinition?.(node, definition)
      }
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
  }
  if (definitions.size && !signal.aborted) {
    try {
      const results = await parseBatch([...definitions.values()], target.kind, signal)
      for (const [i, node] of [...definitions.keys()].entries()) {
        const sources = edges
          .filter((e) => e.to === node.id)
          .map((e) => nodes.find((n) => n.id === e.from)!)
        const parsed = results[i]?.result
        if (!parsed || !mapView(node, sources, parsed)) {
          const detail = results[i]?.error ?? parsed?.warnings[0]
          warnings.push([node.name, detail, '无法核对视图列，仅表级'].filter(Boolean).join(' · '))
        }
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
  return { nodes: resolveWrites(nodes), edges, warnings: [...new Set(warnings)], input }
}
