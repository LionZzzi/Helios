import { run } from '../api'
import { quoted } from '../connections'
import { labels, pageSize, objectNode, type MetaRow } from '../objectTree'
import type { RelationGroup, Table } from '../types'
import type { Target, Supplement } from './enrich'
import { parseBatch } from './batch'
import { objectName, type DiagramNode, type LineageMetadata } from './model'
import { mapView } from './views'
import { attachStatement, procedureStatements } from './procedures'

export type ScanResult = {
  graph: Supplement
  views: number
  mapped: number
  procedures: number
  tables: number
  connectedProcedures: number
}
type Progress = (stage: string, current: number, total: number) => void

// Read the catalog independently of expansion, filtering and pagination in the tree.
export async function scanDatabase(
  target: Pick<Target, 'id' | 'db' | 'kind'>,
  signal: AbortSignal,
  progress: Progress,
): Promise<ScanResult> {
  const { id, db, kind } = target
  const graph: Supplement = { nodes: [], edges: [], warnings: [] }
  const objects = new Map<string, DiagramNode>()
  const views: { table: Table; materialized: boolean }[] = []
  const procedures: { node: DiagramNode; table: Table; identity?: string }[] = []
  const pg = kind === 'postgres'
  const schemas = pg ? (await run<string[][]>(id, db, { action: 'schemas' })).map(([s]) => s) : [db]
  const groups: (RelationGroup | 'procedures')[] = pg
    ? ['views', 'materialized', 'procedures']
    : ['views', 'procedures']
  for (const schema of schemas) {
    for (const group of groups) {
      for (let offset = 0; ; offset += pageSize) {
        signal.throwIfAborted()
        const rows = await run<MetaRow[]>(
          id,
          db,
          group === 'procedures'
            ? { action: 'browse', schema, group, offset, parent: '' }
            : { action: 'objects', schema, group, offset },
        ).catch(() => null)
        if (!rows) {
          graph.warnings.push(schema + ' · 无法读取' + labels[group] + '目录，请检查连接和权限')
          break
        }
        for (const row of rows.slice(0, pageSize)) {
          const table = { schema, name: row[0] }
          if (group !== 'procedures') views.push({ table, materialized: group === 'materialized' })
          else {
            const { label, identity } = objectNode(db, schema, group, row)
            const node: DiagramNode = {
              id: JSON.stringify(['procedure', schema, label]),
              name: label,
              schema,
              kind: 'procedure',
              fields: [],
            }
            procedures.push({ node, table, identity })
          }
        }
        if (rows.length <= pageSize) break
      }
    }
  }

  async function load(table: Table) {
    const key = JSON.stringify([table.schema, table.name])
    const known = objects.get(key)
    if (known) return known
    signal.throwIfAborted()
    const node: DiagramNode = { ...table, id: key, kind: 'table', fields: [], origin: 'database' }
    if (!pg && table.schema !== db) node.issue = '上游位于其他数据库，未读取字段'
    else {
      try {
        node.metadata = await run<LineageMetadata>(id, db, { action: 'lineageMetadata', table })
        // Column defaults may contain private constants and aren't used for tracing.
        for (const column of node.metadata.columns) delete column.default
        node.kind = node.metadata.kind
      } catch {
        node.issue = '对象已变更或无权读取字段'
      }
    }
    if (node.issue) graph.warnings.push(objectName(node) + ' · ' + node.issue)
    objects.set(key, node)
    return node
  }

  function tableOnly(node: DiagramNode, sources: DiagramNode[], reason: string) {
    for (const source of sources) source.incompleteDownstream = true
    graph.warnings.push(objectName(node) + ' · ' + reason + '，仅表级')
  }
  async function definition(table: Table, materialized: boolean) {
    if (!materialized) return run<string | null>(id, db, { action: 'viewDefinition', table })
    // PostgreSQL materialized views are absent from information_schema.views.
    // The desktop DDL reader checks read access and emits this exact header.
    const path = [table.schema, table.name].map((name) => quoted(kind, name)).join('.')
    const prefix = 'CREATE MATERIALIZED VIEW ' + path + ' AS\n'
    const ddl = await run<string>(id, db, { action: 'ddl', table })
    return ddl.startsWith(prefix) ? ddl.slice(prefix.length) : null
  }
  let mapped = 0
  const total = views.length + procedures.length
  for (let start = 0; start < views.length; start += 32) {
    const batch = []
    for (const [i, { table, materialized }] of views.slice(start, start + 32).entries()) {
      progress('读取视图 ' + table.schema + '.' + table.name, start + i, total)
      const node = await load(table)
      if (!node.metadata) continue
      if (node.metadata.kind !== 'view') {
        graph.warnings.push(objectName(node) + ' · 已不是视图，请刷新后重试')
        continue
      }
      if (materialized) node.materialized = true
      const sources: DiagramNode[] = []
      for (const dependency of node.metadata.dependencies) {
        const source = await load(dependency)
        sources.push(source)
        graph.edges.push({ from: source.id, to: node.id, origin: 'database' })
      }
      if (node.metadata.warning || sources.some((s) => !s.metadata)) {
        tableOnly(node, sources, node.metadata.warning || '部分上游字段不可见')
        continue
      }
      signal.throwIfAborted()
      const sql = await definition(table, materialized).catch(() => null)
      if (sql && sql.length <= 250000) batch.push({ node, sources, sql })
      else tableOnly(node, sources, '视图定义不可见或过长')
    }
    if (!batch.length) continue
    const parsed = await parseBatch(
      batch.map((v) => v.sql),
      kind,
      signal,
    ).catch(() => null)
    signal.throwIfAborted()
    for (const [i, { node, sources }] of batch.entries()) {
      const result = parsed?.[i].result
      if (result && mapView(node, sources, result)) mapped++
      else {
        const detail = parsed ? (parsed[i].error ?? result?.warnings[0]) : '批量解析失败或超时'
        tableOnly(node, sources, [detail, '无法核对视图列'].filter(Boolean).join(' · '))
      }
    }
  }
  for (const [i, { node, table, identity }] of procedures.entries()) {
    signal.throwIfAborted()
    progress('读取存储过程 ' + objectName(node), views.length + i, total)
    const source = await run<string>(id, db, {
      action: 'objectSource',
      group: 'procedures',
      ...table,
      identity,
    }).catch(() => null)
    signal.throwIfAborted()
    if (!source || source.length > 250000) {
      graph.warnings.push(objectName(node) + ' · 存储过程定义不可见或过长')
      continue
    }
    try {
      const { parts, warnings } = procedureStatements(source, kind)
      const parsed = parts.length ? await parseBatch(parts, kind, signal) : []
      for (const { result } of parsed) {
        // The routine's own schema does not determine the runtime search_path.
        if (pg && result?.nodes.some((n) => n.kind === 'table' && !n.schema)) {
          warnings.add('未限定模式的语句取决于 search_path，已跳过')
          continue
        }
        if (result?.nodes.some((n) => n.database && n.database !== db)) {
          warnings.add('含跨库引用的语句已跳过')
          continue
        }
        if (!result || !(await attachStatement(graph, node, result, load)))
          warnings.add('部分语句或字段映射无法核对')
      }
      if (!parts.length && !warnings.size) warnings.add('未识别到静态 SQL')
      for (const warning of warnings) graph.warnings.push(objectName(node) + ' · ' + warning)
    } catch {
      graph.warnings.push(objectName(node) + ' · 存储过程解析失败或超时')
    }
  }
  signal.throwIfAborted()
  graph.nodes = [...objects.values()].filter((n) => n.metadata || n.incompleteDownstream)
  const tables = graph.nodes.filter((n) => n.metadata?.kind === 'table').length
  const connected = new Set(graph.edges.flatMap((e) => [e.from, e.to]))
  const linked = procedures.filter(({ node }) => connected.has(node.id))
  for (const { node } of linked) graph.nodes.push(node)
  return {
    graph,
    views: views.length,
    mapped,
    tables,
    procedures: procedures.length,
    connectedProcedures: linked.length,
  }
}
