import { objectName, type DiagramEdge, type DiagramNode } from './model'
import type { Direction, FieldGraph, FieldRow } from './fields'

export type ImpactRow = {
  id: string
  field?: FieldRow
  name: string
  type: string
  depth: number
  reason: string
  via: string
  origin: string
}
export function impact(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  fields: FieldGraph | undefined,
  selected: string,
  active: FieldRow | undefined,
  direction: Direction,
  maxDepth: number,
) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const runtime = selected.startsWith('dataset:') || selected.startsWith('job:')
  const reverse = direction === 'up'
  type Point = FieldRow | string
  type Step = { point: Point; reason: string; origin: string }
  const adjacency = new Map<Point, Step[]>()
  function connect(a: Point, b: Point, reason: string, origin: string) {
    const from = reverse ? b : a
    if (!adjacency.has(from)) adjacency.set(from, [])
    adjacency.get(from)!.push({ point: reverse ? a : b, reason, origin })
  }
  if (active && fields) {
    for (const link of fields.links) {
      if (link.role || link.unverified) continue
      connect(
        link.source,
        link.target,
        link.target.transformation ?? '值来源',
        link.evidence?.join('、') || (runtime ? '运行事件' : link.origin ? '目录' : 'SQL'),
      )
    }
  } else
    for (const edge of edges)
      connect(
        edge.from,
        edge.to,
        edge.origin ? '视图依赖' : '对象依赖',
        edge.evidence?.join('、') || (runtime ? '运行事件' : edge.origin ? '目录' : 'SQL'),
      )
  const name = (p: Point) => (typeof p === 'string' ? objectName(byId.get(p)!) : fields!.label(p))
  const root: Point = active ?? selected
  const queue = new Map<Point, number>([[root, 0]])
  const rows: ImpactRow[] = []
  for (const [current, depth] of queue) {
    if (depth >= maxDepth) continue
    const next = adjacency.get(current) ?? []
    if (active && fields) {
      for (const { source, targets, condition } of fields.influences) {
        if (source.issue || condition.unverified) continue
        const values = reverse
          ? targets.includes(current as FieldRow)
            ? [source]
            : []
          : current === source
            ? targets
            : []
        for (const point of values)
          if (!point.issue)
            next.push({
              point,
              reason: condition.role + ' 间接影响',
              origin:
                condition.evidence?.join('、') ||
                (runtime ? '运行事件' : byId.get(targets[0]?.nodeId)?.fromView ? '目录' : 'SQL'),
            })
      }
    }
    for (const { point, reason, origin } of next) {
      if (queue.has(point)) continue
      const id = typeof point === 'string' ? point : point.nodeId
      const node = byId.get(id)!
      const type = node.metadata?.kind ?? node.kind
      queue.set(point, depth + 1)
      rows.push({
        id,
        field: typeof point === 'string' ? undefined : point,
        name: name(point),
        type: node.materialized
          ? '物化视图'
          : {
              table: '表',
              view: '视图',
              procedure: '存储过程',
              cte: 'CTE',
              subquery: '子查询',
              result: '查询结果',
              job: '作业',
              dataset: '数据集',
            }[type],
        depth: depth + 1,
        reason,
        via: name(current),
        origin,
      })
    }
  }
  return rows
}

export function impactCsv(rows: ImpactRow[], root: string, direction: Direction, scope: string) {
  function quote(value: string) {
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  return (
    '\uFEFF' +
    [
      ['分析范围', '起点', '方向', '对象或字段', '类型', '层数', '经由', '关联原因', '依据'],
      ...rows.map((r) => [
        scope,
        root,
        direction === 'up' ? '上游' : '下游',
        r.name,
        r.type,
        String(r.depth),
        r.via,
        r.reason,
        r.origin,
      ]),
    ]
      .map((row) => row.map(quote).join(','))
      .join('\r\n')
  )
}
