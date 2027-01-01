import {
  objectName,
  type DiagramEdge,
  type DiagramNode,
  type LineageNode,
  type LineageResult,
  type Condition,
} from './model'
import type { FieldGraph } from './fields'
import { layoutGraph, nodeWidth, fieldCenter, fieldHeader, fieldHeight } from './layout'

// Compare semantic names rather than the transient node IDs allocated by the parser.
export function snapshot(nodes: DiagramNode[], edges: DiagramEdge[], graph: FieldGraph, scope: string) {
  const labels = new Map(nodes.map((n) => [n.id, objectName(n)]))
  const relations = new Set<string>()
  for (const node of nodes) relations.add('对象 · ' + objectName(node))
  for (const edge of edges) relations.add('对象 · ' + labels.get(edge.from) + ' → ' + labels.get(edge.to))
  for (const link of graph.links)
    if (!link.role)
      relations.add(
        '字段 · ' +
          graph.label(link.source) +
          ' → ' +
          graph.label(link.target) +
          (link.unverified ? '（未核实）' : ''),
      )
  for (const rows of graph.rows.values())
    for (const row of rows) {
      const expr = graph.expression(row)
      relations.add(
        '列 · ' + graph.label(row) + (expr ? ' = ' + expr : '') + (row.issue ? ' · ' + row.issue : ''),
      )
    }
  for (const { source, condition, targets } of graph.influences) {
    const destination =
      targets.length === 1
        ? graph.label(targets[0])
        : targets.length
          ? labels.get(targets[0].nodeId)
          : undefined
    if (destination) relations.add(condition.role + ' · ' + graph.label(source) + ' → ' + destination)
  }
  return {
    format: 'helios-lineage-v1',
    scope,
    time: new Date().toISOString(),
    relations: [...relations].sort(),
    criteria: nodes
      .flatMap((n) =>
        (n.criteria ?? []).map((c, i) => '口径 · ' + objectName(n) + ' · ' + (i + 1) + ' · ' + c),
      )
      .sort(),
  }
}
export function compare(now: ReturnType<typeof snapshot>, previous: unknown) {
  const prior = previous as ReturnType<typeof snapshot>
  if (
    prior?.format !== now.format ||
    !Array.isArray(prior.relations) ||
    !prior.relations.every((r) => typeof r === 'string')
  )
    throw Error('请选择 Helios 血缘快照')
  const comparable = Array.isArray(prior.criteria) && prior.criteria.every((r) => typeof r === 'string')
  const before = new Set([...prior.relations, ...(comparable ? prior.criteria : [])]),
    after = new Set([...now.relations, ...(comparable ? now.criteria : [])])
  return {
    comparable,
    added: [...after].filter((r) => !before.has(r)),
    removed: [...before].filter((r) => !after.has(r)),
    scope: prior.scope,
    time: prior.time,
  }
}

function escapeXml(text: string) {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}
// An independent vector export of the full graph, not the cropped viewport.
// Only text is supplied by SQL. No external URLs, scripts or foreign content.
export function diagramSvg(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  graph?: FieldGraph,
  vertical = false,
  reorderRows?: boolean,
) {
  const layout = layoutGraph(nodes, edges, graph, undefined, undefined, vertical, reorderRows)
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(630, layout.width + 48)}" height="${layout.height + 80}" font-size="12" font-family="sans-serif"><rect width="100%" height="100%" fill="#f7f9fc"/><defs><marker id="tip" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path fill="#42587b" d="M0 0L6 3L0 6Z"/></marker></defs><text x="24" y="25">Helios · ${graph ? '字段' : '表级'}血缘　蓝色为值传递或对象依赖，绿色为目录补充，橙色为条件，红色为未核实</text><g transform="translate(24,52)">`,
  ]
  for (const { edge, d } of layout.paths.sort((a, b) => Number(!!b.edge.role) - Number(!!a.edge.role))) {
    const color = edge.unverified ? '#b53620' : edge.role ? '#996619' : edge.origin ? '#137562' : '#245ebb'
    const pattern = edge.unverified ? '7 4 1 4' : edge.role ? '2 4' : edge.origin ? '5 4' : 'none'
    svg.push(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="${pattern}" marker-end="url(#tip)"/>`,
    )
  }
  function title(label: string, y: number) {
    return `<text x="10" y="${y}" fill="#1b3554"><title>${escapeXml(label)}</title>${escapeXml(label.length > 25 ? label.slice(0, 23) + '…' : label)}</text>`
  }
  for (const { node, x, y, height, rows } of layout.nodes) {
    svg.push(
      `<g transform="translate(${x},${y})"><rect rx="7" width="${nodeWidth}" height="${height}" stroke="#88a4c8" fill="white"/>`,
      title(objectName(node), 23),
    )
    if (rows)
      rows.forEach((row, i) =>
        svg.push(title(row.name + (row.issue ? ' · ' + row.issue : ''), fieldCenter(i) + 4)),
      )
    else svg.push(title(node.write ?? node.metadata?.kind ?? node.kind, fieldHeader + fieldHeight / 2))
    svg.push('</g>')
  }
  return svg.join('') + '</g></svg>'
}

const indirectRoles: Record<string, Condition['role']> = {
  FILTER: 'WHERE',
  JOIN: 'JOIN',
  GROUP_BY: 'GROUP BY',
  SORT: 'ORDER BY',
  WINDOW: 'WINDOW',
  CONDITIONAL: 'CASE',
}
type MappingInput = Asset & { field: string; transformations?: { type: string; subtype?: string }[] }
type Asset = {
  namespace: string
  name: string
  facets?: {
    columnLineage?: { fields?: Record<string, { inputFields?: MappingInput[] }>; dataset?: MappingInput[] }
  }
}
type RunEvent = {
  eventTime: string
  eventType: string
  job: Asset
  run: { runId: string }
  inputs?: Asset[]
  outputs?: Asset[]
}
function assetKey(asset: Asset) {
  if (
    typeof asset?.name !== 'string' ||
    !asset.name ||
    typeof asset.namespace !== 'string' ||
    !asset.namespace
  )
    throw Error('缺少数据集或作业的命名空间与名称')
  return JSON.stringify([asset.namespace, asset.name])
}
// Runtime object edges use declared inputs and outputs. Never infer column
// mappings from equal names or an incomplete run.
export function importRuns(data: unknown): LineageResult {
  const events: RunEvent[] = Array.isArray(data) ? data : [data]
  const nodes: LineageNode[] = [],
    edges: DiagramEdge[] = []
  const index = new Map<string, LineageNode>()
  const warnings = new Set<string>()
  function dataset(asset: Asset) {
    const key = assetKey(asset)
    const existing = index.get(key)
    if (existing) return existing
    const node: LineageNode = {
      kind: 'dataset',
      id: 'dataset:' + key,
      name: asset.name,
      schema: asset.namespace,
      fields: [],
    }
    index.set(key, node)
    nodes.push(node)
    return node
  }
  const seen = new Set<string>()
  // Producers may report inputs at START and outputs at COMPLETE. A start
  // without a matching completion is never sufficient evidence of a write.
  const earlier = new Map<string, Asset[]>()
  const runKey = (e: RunEvent) => 'job:' + assetKey(e.job) + e.run.runId
  for (const e of events) {
    if (!['START', 'RUNNING'].includes(e?.eventType) || !e.run?.runId || !e.job) continue
    const key = runKey(e)
    const inputs = earlier.get(key) ?? []
    for (const input of e.inputs ?? []) inputs.push(input)
    earlier.set(key, inputs)
  }
  for (const event of events) {
    if (event?.eventType !== 'COMPLETE') {
      if (!['START', 'RUNNING'].includes(event?.eventType))
        warnings.add('仅采用已完成的运行，已忽略失败或其他状态')
      continue
    }
    if (
      typeof event.run?.runId !== 'string' ||
      !event.run.runId ||
      !Number.isFinite(Date.parse(event.eventTime))
    )
      throw Error('运行事件缺少 ID 或时间')
    const id = runKey(event)
    if (seen.has(id)) continue
    seen.add(id)
    const job: LineageNode = {
      kind: 'job',
      id,
      schema: event.job.namespace,
      name: event.job.name,
      run: { id: event.run.runId, time: event.eventTime },
      fields: [],
    }
    nodes.push(job)
    const inputs = new Map<string, LineageNode>()
    const proof =
      '运行事件 · ' +
      event.job.namespace +
      '.' +
      job.name +
      ' · ' +
      event.run.runId +
      ' · ' +
      event.eventTime
    for (const asset of [...(earlier.get(id) ?? []), ...(event.inputs ?? [])]) {
      if (inputs.has(assetKey(asset))) continue
      const node = dataset(asset)
      inputs.set(assetKey(asset), node)
      edges.push({ from: node.id, to: job.id, evidence: [proof] })
    }
    for (const asset of event.outputs ?? []) {
      const output = dataset(asset)
      edges.push({ from: job.id, to: output.id, evidence: [proof] })
      const datasetConditions = asset.facets?.columnLineage?.dataset ?? []
      for (const [name, mapping] of Object.entries(asset.facets?.columnLineage?.fields ?? {})) {
        let field = output.fields.find((f) => f.name === name)
        if (!field) {
          field = { name, sources: [], expression: '运行事件列映射' }
          output.fields.push(field)
        }
        for (const ref of [...(mapping.inputFields ?? []), ...datasetConditions]) {
          const origin = inputs.get(assetKey(ref))
          if (!origin || typeof ref.field !== 'string') {
            warnings.add('部分字段没有对应的输入数据集')
            continue
          }
          if (!origin.fields.some((f) => f.name === ref.field))
            origin.fields.push({ name: ref.field, sources: [], expression: ref.field })
          const indirect = ref.transformations?.filter((t) => t.type === 'INDIRECT') ?? []
          for (const item of indirect) {
            const role =
              item.subtype && Object.hasOwn(indirectRoles, item.subtype)
                ? indirectRoles[item.subtype]
                : '间接'
            const known = field.conditions?.find(
              (c) => c.nodeId === origin.id && c.column === ref.field && c.role === role,
            )
            if (known) {
              if (!known.evidence?.includes(proof)) (known.evidence ??= []).push(proof)
            } else
              (field.conditions ??= []).push({
                nodeId: origin.id,
                column: ref.field,
                role,
                evidence: [proof],
              })
          }
          if (indirect.length && !ref.transformations?.some((t) => t.type === 'DIRECT')) continue
          if (datasetConditions.includes(ref)) continue
          const known = field.sources.find((s) => s.nodeId === origin.id && s.column === ref.field)
          if (known) {
            if (!known.evidence?.includes(proof)) (known.evidence ??= []).push(proof)
          } else field.sources.push({ nodeId: origin.id, column: ref.field, evidence: [proof] })
        }
      }
    }
    if (nodes.length > 200 || edges.length > 500)
      throw Error('请分批导入，每次最多 200 个对象或 500 条关系')
  }
  const jobs = nodes.filter((n) => n.run)
  if ([...earlier.keys()].some((key) => !seen.has(key))) warnings.add('有运行缺少 COMPLETE，未计入产出')
  for (const job of jobs) {
    if (jobs.some((n) => n !== job && n.name === job.name && n.schema === job.schema))
      job.version = job.run!.time
  }
  if (!seen.size || !edges.length) throw Error('未找到有输入或输出的 OpenLineage COMPLETE 运行事件')
  return { nodes, edges, warnings: [...warnings] }
}
