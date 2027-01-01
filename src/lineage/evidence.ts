import { objectName, type DiagramNode, type DiagramEdge, type StatementInfo } from './model'
import type { FieldGraph, FieldRow } from './fields'
import type { ImpactRow } from './impact'

type Relation = DiagramEdge & { source?: FieldRow; target?: FieldRow; unverified?: boolean }
export function evidenceFor(byId: Map<string, DiagramNode>, edge: Relation) {
  const source = byId.get(edge.from)
  const target = byId.get(edge.to)
  const issue = edge.source?.issue || edge.target?.issue || source?.issue || target?.issue
  const proof = edge.evidence?.join('、')
  const runtime = source?.run || target?.run || source?.kind === 'dataset' || target?.kind === 'dataset'
  const base =
    proof ||
    (runtime
      ? '运行事件'
      : target?.fromView
        ? '视图定义 · 目录核对'
        : edge.origin && !edge.source
          ? '数据库目录'
          : edge.source?.column || edge.target?.column
            ? 'SQL 静态 · 目录核对'
            : 'SQL 静态')
  return issue || edge.unverified ? base + ' · 待核实 · ' + (issue || '映射未核实') : base
}

export function coverage(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  graph: FieldGraph,
  reports: string[],
  statements?: StatementInfo[],
) {
  const index = new Map(nodes.map((n) => [n.id, n]))
  const rows: ImpactRow[] = []
  const files = nodes.filter((n) => n.kind === 'table' || n.kind === 'view')
  const matched = files.filter((n) => n.metadata)
  const counts = [
    statements?.length
      ? '已解析 ' + statements.filter((s) => !s.issue).length + ' / ' + statements.length
      : '',
    files.length
      ? matched.length || files.some((n) => n.issue)
        ? '目录匹配 ' + matched.length + ' / ' + files.length
        : '未连接目录'
      : '',
    nodes.some((n) => n.run) ? nodes.filter((n) => n.run).length + ' 次运行' : '',
  ].filter(Boolean)
  function add(type: string, via: string, name: string, reason: string, origin: string, uncertain = false) {
    rows.push({
      id: String(rows.length),
      name,
      type: uncertain ? '待核实' : type,
      via,
      reason,
      origin,
      depth: 1,
    })
  }
  for (const e of edges) {
    const a = index.get(e.from)!,
      b = index.get(e.to)!
    add(
      '对象',
      objectName(a),
      objectName(b),
      e.origin && !b.fromView ? '仅表级依赖' : '对象依赖',
      evidenceFor(index, e),
      !!a.issue || !!b.issue,
    )
  }
  for (const l of graph.links)
    if (!l.role)
      add(
        '取值',
        graph.label(l.source),
        graph.label(l.target),
        l.target.transformation ?? '值来源',
        evidenceFor(index, l),
        l.unverified,
      )
  for (const { source, condition, targets } of graph.influences) {
    // A shared filter can apply to thousands of output columns. State the
    // relation once for the whole projection instead of duplicating the list.
    if (!targets.length) continue
    const first = targets[0]
    const name =
      targets.length === 1
        ? graph.label(first)
        : objectName(index.get(first.nodeId)!) + ' · ' + targets.length + ' 个字段'
    const e = {
      from: source.nodeId,
      to: first.nodeId,
      source,
      target: targets.length === 1 ? first : undefined,
      evidence: condition.evidence,
      unverified: condition.unverified,
    }
    add(
      '条件',
      graph.label(source),
      name,
      condition.role + ' 间接影响',
      evidenceFor(index, e),
      !!source.issue || !!e.target?.issue || condition.unverified,
    )
  }
  for (const fields of graph.rows.values())
    for (const row of fields) {
      if (row.pending || row.issue || row.tableOnly || row.incompleteDownstream || row.name === '*')
        add(
          '待核实',
          graph.label(row),
          '',
          row.issue ||
            (row.tableOnly || row.incompleteDownstream
              ? '仅表级依赖'
              : row.name === '*'
                ? '通配符未展开'
                : '来源待定'),
          '字段核对',
        )
    }
  for (const note of reports) add('提示', '', '', note, '诊断')
  counts.push(
    '取值 ' + rows.filter((r) => r.type === '取值').length,
    '条件 ' + rows.filter((r) => r.type === '条件').length,
    '待核实 ' + rows.filter((r) => r.type === '待核实').length,
  )
  return { rows, summary: counts.join(' · ') }
}
