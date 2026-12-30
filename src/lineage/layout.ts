import type { DiagramEdge, DiagramNode } from './model'
import type { FieldGraph, FieldRow, FieldTrace } from './fields'
import { objectPathKey } from './cte'

export const nodeWidth = 192
export const nodeHeight = 86
export const fieldHeader = 40
export const fieldHeight = 28
export const fieldCenter = (index: number) => fieldHeader + (index + 0.5) * fieldHeight
const standard = { width: nodeWidth, gutter: 68, gap: 32, header: fieldHeader, row: fieldHeight }
export const flowSize = { width: 168, gutter: 52, gap: 12, header: 22, row: 24 }

type Wire = DiagramEdge & { source?: FieldRow; target?: FieldRow; unverified?: boolean; role?: string }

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
  fields?: Pick<FieldGraph, 'rows' | 'links'>,
  only?: FieldTrace,
  size = standard,
  vertical = false,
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

  // One button per object path, even when many columns travel through it.
  // Reserve space only in the gaps that actually contain a button.
  const labels = new Map<string, (typeof links)[number]>()
  for (const link of links) {
    const { edge } = link
    if (!edge.via) continue
    const key = objectPathKey(edge)
    const previous = labels.get(key)?.edge
    if (!previous || (previous.role && !edge.role) || (previous.unverified && !edge.unverified))
      labels.set(key, link)
  }
  const marked = new Set(labels.values())
  const gutters = layers.map((): typeof links => [])
  for (const link of marked) {
    if (vertical || link.from.level === link.to.level + 1) gutters[link.to.level].push(link)
  }
  const heights = layers.map((layer) => layer.reduce((h, v) => h + v.height + gap, -gap))
  const detours = links.filter(({ from, to }) => from.level !== to.level + 1)
  const top = detours.length ? 20 + detours.reduce((h, link) => h + (marked.has(link) ? 30 : 10), 0) : 0
  const side = detours.some(({ from, to }) => from.level <= to.level) ? 32 : 0
  const steps = gutters.map((list) => (list.length ? nodeWidth + 134 : columnStep))
  let width = 2 * side + steps.slice(0, -1).reduce((sum, step) => sum + step, nodeWidth)
  let height =
    top + (heights.length ? Math.max(...heights, ...gutters.map((list) => list.length * 30)) : nodeHeight)
  let left = width - side - nodeWidth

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
      v.x = left
      v.y = y
      y += v.height + gap
    }
    left -= steps[level]
  })

  for (const v of vertices.values()) {
    v.inputs.sort((a, b) => a.y - b.y)
    v.outputs.sort((a, b) => a.y - b.y)
  }
  function port(peers: Vertex[], other: Vertex) {
    return 8 + ((nodeHeight - 16) * (peers.indexOf(other) + 1)) / (peers.length + 1)
  }

  const labelY = new Map<Wire, number>()
  function ports({ edge, from, to }: (typeof links)[number]) {
    const y = from.y + (edge.source ? center(edge.source) : port(from.outputs, to))
    const target = to.y + (edge.target ? center(edge.target) : port(to.inputs, from))
    return { y, target, middle: (y + target) / 2 }
  }
  if (vertical) {
    width = Math.max(...layers.map((layer) => layer.length)) * columnStep - size.gutter + 60
    height = 0
    for (const layer of [...layers].reverse()) {
      const list = gutters[layer[0].level]
      const space = Math.max(64, list.length * 30 + 12)
      if (height) height += space
      list.forEach(({ edge }, i) => labelY.set(edge, height - space / 2 + (i - (list.length - 1) / 2) * 30))
      const start = (width - layer.length * columnStep + size.gutter) / 2
      layer.forEach((v, i) => {
        v.x = start + i * columnStep
        v.y = height
      })
      height += Math.max(...layer.map((v) => v.height))
    }
  } else {
    for (const list of gutters) {
      list.sort((a, b) => ports(a).middle - ports(b).middle)
      let next = top + 15
      list.forEach((link, i) => {
        const last = height - (list.length - 1 - i) * 30 - 15
        const y = Math.min(last, Math.max(next, ports(link).middle))
        labelY.set(link.edge, y)
        next = y + 30
      })
    }
  }
  let lane = 4
  const badges: { edge: DiagramEdge; x: number; y: number }[] = []
  const paths = links.map((link) => {
    const { edge, from, to } = link
    const label = labelY.get(edge)
    if (vertical) {
      const x = from.x + nodeWidth / 2,
        end = to.x + nodeWidth / 2
      const y = from.y + from.height,
        target = to.y - 4
      const mid = label ?? (y + target) / 2
      const cx = (x + end) / 2
      if (label !== undefined) badges.push({ edge, x: cx, y: mid })
      const d =
        edge.source && edge.target
          ? `M${from.x + nodeWidth} ${from.y + center(edge.source)} h16 V${mid} H${to.x - 16} V${to.y + center(edge.target)} h13`
          : label !== undefined
            ? `M${x} ${y} C${x} ${mid} ${x} ${mid} ${cx} ${mid} S${end} ${mid} ${end} ${target}`
            : `M${x} ${y} C${x} ${mid} ${end} ${mid} ${end} ${target}`
      return { edge, d }
    }
    const x = from.x + nodeWidth
    const end = to.x - 3
    const { y, target } = ports(link)
    const mid = (x + end) / 2
    let d = `M${x} ${y} C${mid} ${y} ${mid} ${target} ${end} ${target}`
    if (label !== undefined) {
      badges.push({ edge, x: mid, y: label })
      d = `M${x} ${y} C${x + 26} ${y} ${x + 26} ${label} ${mid} ${label} S${end - 26} ${target} ${end} ${target}`
    }
    // Keep long links and feedback loops in the gutters and above the cards.
    if (from.level !== to.level + 1) {
      if (marked.has(link)) {
        lane += 10
        badges.push({ edge, x: mid, y: lane })
      }
      const bend = x < end ? 48 : 0
      d = `M${x} ${y} C${x + 34} ${y} ${x + 34} ${lane} ${x + bend} ${lane}
           H${end - bend} C${end - 34} ${lane} ${end - 34} ${target} ${end} ${target}`
      lane += marked.has(link) ? 20 : 10
    }
    return { edge, d }
  })
  return { width, height, nodes: layers.reverse().flat(), paths, positions, badges }
}

// Limit only the rendered neighborhood. Search, navigation, analysis and
// exports continue to use the complete graph.
export function neighborhood(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  focus: string,
  depth: number,
  perLayer: number,
  include?: Set<string>,
) {
  const ids = new Set([focus])
  let layer = [focus]
  for (let i = 0; i < depth && layer.length; i++) {
    const next = new Set<string>()
    for (const edge of edges) {
      if (layer.includes(edge.from) && !ids.has(edge.to)) next.add(edge.to)
      if (layer.includes(edge.to) && !ids.has(edge.from)) next.add(edge.from)
    }
    layer = [...next].slice(0, perLayer)
    for (const id of layer) ids.add(id)
  }
  include?.forEach((id) => ids.add(id))
  return {
    nodes: nodes.filter((node) => ids.has(node.id)),
    edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
  }
}
