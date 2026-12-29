import type { DiagramEdge, DiagramNode } from './model'
import type { FieldGraph, FieldRow, FieldTrace } from './fields'

export const nodeWidth = 192
export const nodeHeight = 86
export const fieldHeader = 40
export const fieldHeight = 28
export const fieldCenter = (index: number) => fieldHeader + (index + 0.5) * fieldHeight
const standard = { width: nodeWidth, gutter: 68, gap: 32, header: fieldHeader, row: fieldHeight }
export const flowSize = { width: 168, gutter: 52, gap: 12, header: 22, row: 24 }

type Wire = DiagramEdge & { source?: FieldRow; target?: FieldRow }

type Vertex = {
  node: DiagramNode
  inputs: Vertex[]
  outputs: Vertex[]
  targets: { to: Vertex; offset: number }[]
  level: number
  x: number
  y: number
  height: number
  rows?: FieldRow[]
}

export function layoutGraph(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  fields?: FieldGraph,
  only?: FieldTrace,
  size = standard,
) {
  const { width: nodeWidth, gap, header, row: rowHeight } = size
  const columnStep = nodeWidth + size.gutter
  const vertices = new Map<string, Vertex>()
  const positions = new Map<FieldRow, number>()
  for (const node of nodes) {
    const all = fields?.rows.get(node.id)
    const rows = only ? all?.filter((row) => only.rows.has(row)) : all
    if (only && !rows?.length) continue
    rows?.forEach((row, i) => positions.set(row, i))
    const height = rows ? header + rowHeight * Math.max(1, rows.length) + 4 : nodeHeight
    vertices.set(node.id, {
      node,
      rows,
      height,
      inputs: [],
      outputs: [],
      targets: [],
      level: -1,
      x: 0,
      y: 0,
    })
  }
  function center(row: FieldRow) {
    return header + (positions.get(row)! + 0.5) * rowHeight
  }
  const visible = only ? fields?.links.filter((link) => only.links.has(link)) : undefined
  // Outside isolation, rank objects even if a JOIN contributes no output fields.
  for (const edge of visible ?? edges) {
    const from = vertices.get(edge.from)
    const to = vertices.get(edge.to)
    if (!from || !to) continue
    from.outputs.push(to)
    to.inputs.push(from)
  }
  const wires: Wire[] = visible ?? fields?.links ?? edges
  const links = wires.flatMap((edge) => {
    const from = vertices.get(edge.from)
    const to = vertices.get(edge.to)
    if (!from || !to) return []
    from.targets.push({ to, offset: edge.target ? center(edge.target) : to.height / 2 })
    return [{ edge, from, to }]
  })

  // Count layers back from the outputs. A revisit on the active path is a cycle.
  const layers: Vertex[][] = []
  function rank(v: Vertex): number {
    if (v.level !== -1) return v.level
    v.level = -2
    let depth = 0
    for (const child of v.outputs) depth = Math.max(depth, rank(child) + 1)
    v.level = depth
    ;(layers[depth] ??= []).push(v)
    return depth
  }
  for (const v of vertices.values()) rank(v)

  const heights = layers.map((layer) => layer.reduce((h, v) => h + v.height + gap, -gap))
  const columns = Math.max(1, layers.length)
  const detours = links.filter(({ from, to }) => from.level !== to.level + 1)
  const top = detours.length ? 20 + 10 * detours.length : 0
  const side = detours.some(({ from, to }) => from.level <= to.level) ? 32 : 0
  const width = 2 * side + (columns - 1) * columnStep + nodeWidth
  const height = top + (heights.length ? Math.max(...heights) : nodeHeight)

  // Order sources by the destination ports, without reordering SQL output columns.
  layers.forEach((layer, level) => {
    for (const v of layer) {
      const next = v.targets.filter(({ to }) => to.level < level)
      v.y = next.length
        ? next.reduce((sum, { to, offset }) => sum + to.y + offset, 0) / next.length
        : height
    }
    layer.sort((a, b) => a.y - b.y)
    let y = top + (height - top - heights[level]) / 2
    for (const v of layer) {
      v.x = side + (columns - level - 1) * columnStep
      v.y = y
      y += v.height + gap
    }
  })

  for (const v of vertices.values()) {
    v.inputs.sort((a, b) => a.y - b.y)
    v.outputs.sort((a, b) => a.y - b.y)
  }
  function port(peers: Vertex[], other: Vertex) {
    return 8 + ((nodeHeight - 16) * (peers.indexOf(other) + 1)) / (peers.length + 1)
  }

  let lane = 4
  const paths = links.map(({ edge, from, to }) => {
    const x = from.x + nodeWidth
    const y = from.y + (edge.source ? center(edge.source) : port(from.outputs, to))
    const end = to.x - 3
    const target = to.y + (edge.target ? center(edge.target) : port(to.inputs, from))
    const mid = (x + end) / 2
    let d = `M${x} ${y} C${mid} ${y} ${mid} ${target} ${end} ${target}`
    // Keep long links and feedback loops in the gutters and above the cards.
    if (from.level !== to.level + 1) {
      const bend = x < end ? 48 : 0
      d = `M${x} ${y} C${x + 34} ${y} ${x + 34} ${lane} ${x + bend} ${lane}
           H${end - bend} C${end - 34} ${lane} ${end - 34} ${target} ${end} ${target}`
      lane += 10
    }
    return { edge, d }
  })
  return { width, height, nodes: layers.reverse().flat(), paths, positions }
}
