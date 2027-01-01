import { message } from '../api'
import type { Field } from '../structure'
import { fieldType } from '../structure'
import type { Table } from '../types'
import { parseBatch } from './batch'
import { enrich, type Target, type Supplement } from './enrich'
import { fieldGraph } from './fields'
import { impact, type ImpactRow } from './impact'
import { objectName, type DiagramNode, type LineageResult } from './model'
import type { LocalQuery } from './references'

export type Change = { name: string; label: string }
export function changedColumns(table: Table, name: string, fields: Field[]) {
  const changes: Change[] = []
  if (name !== table.name) changes.push({ name: '', label: table.name + ' → ' + name })
  for (const f of fields) {
    if (!f.original) continue
    const before = f.original.name
    const type = fieldType(f)
    const labels = []
    if (before !== f.name) labels.push(before + ' → ' + f.name)
    if (f.original.ty !== type) labels.push(before + ' · ' + f.original.ty + ' → ' + type)
    if (f.dropped || labels.length)
      changes.push({ name: before, label: f.dropped ? '删除 ' + before : labels.join('、') })
  }
  return changes
}

export type Finding = ImpactRow & { query?: LocalQuery; line?: number }
export type Report = { rows: Finding[]; checked: number; catalog: number }
function matches(n: DiagramNode, p: Target, table: Table) {
  if (!['table', 'view'].includes(n.kind) || n.name !== table.name) return false
  if (p.kind === 'mysql') return (n.database || n.schema || p.db) === table.schema
  return (!n.database || n.database === p.db) && (n.schema || n.catalogSchema || p.schema) === table.schema
}

export async function preflight(
  project: Target,
  table: Table,
  changes: Change[],
  queries: LocalQuery[],
  signal: AbortSignal,
): Promise<Report> {
  const report: Report = { rows: [], checked: 0, catalog: 0 }
  const rows = new Map<string, Finding>()
  const ids = new Map<LocalQuery, number>()
  function add(
    type: string,
    name: string,
    reason: string,
    origin: string,
    column = '',
    query?: LocalQuery,
    depth = 1,
    line?: number,
  ) {
    const via = column ? table.name + '.' + column : table.name
    if (query && !ids.has(query)) ids.set(query, ids.size)
    const id = JSON.stringify([type, name, via, reason, origin, query && ids.get(query)])
    if (!rows.has(id)) rows.set(id, { id, name, type, reason, origin, via, depth, query, line })
  }
  function fromGraph(g: Supplement, definitions: Map<string, LocalQuery>) {
    const origin = '数据库目录'
    for (const warning of g.warnings) add('待核实', table.name, warning, origin)
    for (const n of g.nodes) if (n.issue) add('待核实', objectName(n), n.issue, origin)
    const roots = g.nodes.filter((n) => matches(n, project, table))
    if (!roots.length) return
    const graph = fieldGraph(g.nodes)
    for (const root of roots) {
      const tables = impact(g.nodes, g.edges, undefined, root.id, undefined, 'down', 200)
      for (const dep of tables) {
        const n = g.nodes.find((n) => n.id === dep.id)!
        if (
          !changes.some((c) => !c.name) &&
          (n.metadata?.kind === 'view' || n.kind === 'view') &&
          !n.fromView &&
          !n.fields.some((f) => f.sources.length)
        )
          add(
            '待核实',
            dep.name,
            '仅表级依赖，无法排除字段影响',
            origin,
            '',
            definitions.get(dep.id),
            dep.depth,
          )
      }
      for (const { name } of changes) {
        const field = name ? graph.find(root.id, name) : undefined
        if (name && !field) {
          if (root.metadata || tables.length)
            add('待核实', objectName(root), '未获得此字段的完整映射', origin, name)
          continue
        }
        if (field?.issue || field?.pending)
          add('待核实', objectName(root), field.issue || '字段待核实', origin, name)
        const links = field ? impact(g.nodes, g.edges, graph, root.id, field, 'down', 200) : tables
        for (const item of links) {
          const proof = item.origin === '目录' ? origin : item.origin
          add(
            item.type,
            item.name,
            item.reason + ' · 经由 ' + item.via,
            proof,
            name,
            definitions.get(item.id),
            item.depth,
          )
        }
      }
    }
  }
  async function catalog() {
    const definitions = new Map<string, LocalQuery>()
    const g = await enrich(
      { nodes: [{ id: 'root', kind: 'table', ...table, fields: [] }], edges: [], warnings: [] },
      project,
      signal,
      {
        definitions: true,
        downstream: 'root',
        onDefinition(node, sql) {
          definitions.set(node.id, {
            title: objectName(node),
            sql,
            schema: node.schema,
            origin: '视图定义',
          })
        },
      },
    )
    if (signal.aborted) return
    report.catalog = g.nodes.filter((n) => n.metadata).length
    fromGraph(g, definitions)
  }
  function fromQuery(q: LocalQuery, result: LineageResult) {
    for (const warning of result.warnings) add('待核实', q.title, warning, q.origin, '', q)
    for (const n of result.nodes) {
      if (!matches(n, { ...project, schema: q.schema || project.schema }, table)) continue
      const line = result.statements?.find((s) => s.index === n.statement)?.line
      const hit = (type: string, what: string, col: string, at = line) =>
        add(type, q.title, what + (at ? ' · 第 ' + at + ' 行' : ''), q.origin, col, q, 1, at)
      for (const { name } of changes) {
        if (n.write && (!name || n.writeColumns?.includes(name))) hit('写入', n.write, name)
        if (name && n.write === 'INSERT' && !n.writeColumns?.length)
          hit('待核实', 'INSERT 未指定目标列', name)
        if (!name && result.edges.some((e) => e.from === n.id)) hit('读取', '表引用', name)
        if (!name) continue
        for (const owner of result.nodes) {
          const interested = (s: { nodeId: string; column: string }) =>
            s.nodeId === n.id && s.column === name
          const conditions = [
            ...(owner.conditions ?? []),
            ...owner.fields.flatMap((f) => f.conditions ?? []),
          ]
          for (const c of conditions)
            if (interested(c)) hit('条件', c.role + ' 间接影响', name, c.range?.line)
          for (const f of [...owner.fields, ...(owner.positional?.values ?? [])]) {
            if (f.unresolved?.includes(name) && owner.inputIds?.includes(n.id))
              hit('待核实', '多表字段未限定', name, f.ranges?.[0]?.line)
            if (f.transformation === '保留原值') continue
            for (const s of f.sources)
              if (s.nodeId === n.id) {
                if (s.column === '*') hit('待核实', '通配符引用', name, f.ranges?.[0]?.line)
                else if (s.column === name) hit('读取', '取值引用', name, f.ranges?.[0]?.line)
              }
          }
        }
      }
    }
  }
  async function local() {
    let size = 0
    const inputs = queries.filter((q) => {
      if (!q.sql.trim()) return false
      if (q.sql.length > 250000 || size + q.sql.length > 2000000) {
        add('待核实', q.title, '超过扫描上限，已跳过', q.origin, '', q)
        return false
      }
      size += q.sql.length
      return true
    })
    if (!inputs.length) return
    const results = await parseBatch(
      inputs.map((q) => q.sql),
      project.kind,
      signal,
    )
    for (const [i, entry] of results.entries()) {
      const q = inputs[i]
      if (!entry.result) {
        add('待核实', q.title, entry.error || '解析失败', q.origin, '', q)
        continue
      }
      report.checked++
      fromQuery(q, entry.result)
    }
  }
  const checks: [string, () => Promise<void>][] = [
    ['数据库目录', catalog],
    ['本地 SQL', local],
  ]
  await Promise.all(
    checks.map(async ([origin, work]) => {
      try {
        await work()
      } catch (e) {
        add('待核实', origin, message(e), origin)
      }
    }),
  )
  report.rows = [...rows.values()]
  return report
}
