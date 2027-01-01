import type { LayoutLink, Vertex } from './layout'
import type { FieldRow } from './fields'
import type { DiagramEdge } from './model'

type Point = [number, number]

// Trim both segments at a bend. Short runs get a smaller radius so a
// corner can never turn back over the previous corner or the arrowhead.
export function rounded(points: Point[], radius = 8) {
  const [x, y] = points[0]
  let d = 'M' + x + ' ' + y
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b] = points[i - 1],
      [u, v] = points[i],
      [c, e] = points[i + 1]
    const r = Math.min(radius, Math.hypot(u - a, v - b) / 2, Math.hypot(c - u, e - v) / 2)
    const beforeX = u + Math.sign(a - u) * r
    const beforeY = v + Math.sign(b - v) * r
    const afterX = u + Math.sign(c - u) * r
    const afterY = v + Math.sign(e - v) * r
    d += ` L${beforeX} ${beforeY} Q${u} ${v} ${afterX} ${afterY}`
  }
  return d + ' L' + points.at(-1)!.join(' ')
}

export function verticalRoutes(
  layers: Vertex[][],
  links: LayoutLink[],
  marked: Set<LayoutLink>,
  width: number,
  gutter: number,
  center: (r: FieldRow) => number,
) {
  const rows = layers.slice().reverse()
  const tracks = Array.from({ length: rows.length + 1 }, () => ({
    incoming: [] as LayoutLink[],
    outgoing: [] as LayoutLink[],
  }))
  const incoming = new Map<LayoutLink, number>(),
    outgoing = new Map<LayoutLink, number>()
  const bypass = new Map<LayoutLink, number>()
  const rails = conditionRails(links)
  for (const link of links) {
    const shared = rails.get(link)
    if (shared && shared.first !== link) continue
    const entry = rows.length - 1 - link.to.level
    const exit = rows.length - link.from.level
    tracks[entry].incoming.push(link)
    if (exit !== entry) {
      tracks[exit].outgoing.push(link)
      bypass.set(link, bypass.size)
    }
  }
  const outer = 32
  const contentWidth = Math.max(1, ...rows.map((row) => row.length)) * (width + gutter) - gutter + 2 * outer
  for (const row of rows) {
    const start = (contentWidth - row.length * (width + gutter) + gutter) / 2
    row.forEach((v, i) => {
      v.x = start + i * (width + gutter)
    })
  }
  const startY = (l: LayoutLink) =>
    l.edge.source ? center(l.edge.source) + (rails.has(l) ? 7 : 0) : l.from.height
  const endY = (l: LayoutLink) => (l.edge.target ? center(l.edge.target) + (rails.has(l) ? 7 : 0) : 0)
  let height = 0
  // Each boundary follows the tallest card on the row. Allocate separate
  // horizontal tracks and reserve an entire label height for CTE controls.
  for (const [i, { incoming: ins, outgoing: outs }] of tracks.entries()) {
    ins.sort((a, b) => a.to.x - b.to.x || endY(b) - endY(a) || a.from.x - b.from.x || startY(b) - startY(a))
    const count = ins.length + outs.length
    if (count || (i > 0 && i < rows.length)) {
      const spacing = Math.min(10, 104 / Math.max(1, count))
      const used = count * spacing + ins.filter((l) => marked.has(l)).length * (32 - spacing)
      const padding = Math.max(12, (64 - used) / 2)
      height += padding
      for (const link of ins) {
        const span = marked.has(link) ? 32 : spacing
        incoming.set(link, height + span / 2)
        height += span
      }
      for (const link of outs) {
        outgoing.set(link, height + spacing / 2)
        height += spacing
      }
      height += padding
    }
    if (i < rows.length) {
      for (const v of rows[i]) v.y = height
      height += Math.max(...rows[i].map((v) => v.height))
    }
  }
  // Upper output rows pass farther outside the card. Lower input rows
  // approach from farther left, so parallel runs don't share a vertical rail.
  const exitX = new Map<LayoutLink, number>(),
    entryX = new Map<LayoutLink, number>()
  function assignRails(output: boolean) {
    const groups = new Map<Vertex, LayoutLink[]>()
    for (const l of links) {
      if (!l.edge.source) continue
      const v = output ? l.from : l.to
      const list = groups.get(v) ?? []
      list.push(l)
      groups.set(v, list)
    }
    for (const [v, list] of groups) {
      list.sort((a, b) => (output ? startY(b) - startY(a) : endY(a) - endY(b)))
      const separate = list.filter((l) => !rails.has(l))
      const shared = new Set(list.flatMap((l) => rails.get(l)?.first ?? []))
      const bundleX = new Map([...shared].map((l, i) => [l, 27 + ((i + 1) * 4) / shared.size]))
      const step = Math.min(7, (shared.size ? 11 : 16) / Math.max(1, separate.length - 1))
      let i = 0
      list.forEach((l) => {
        const rail = rails.get(l)
        const shift = rail ? bundleX.get(rail.first)! : 13 + i++ * step
        if (output) exitX.set(l, v.x + width + shift)
        else entryX.set(l, v.x - shift)
      })
    }
  }
  assignRails(true)
  assignRails(false)
  const badges: { edge: DiagramEdge; x: number; y: number }[] = []
  const paths = links.map((l) => {
    const { from, to, edge } = l
    const x = from.x + width / 2,
      end = to.x + width / 2
    const y = from.y + from.height,
      target = to.y - 4
    const mid = incoming.get(rails.get(l)?.first ?? l)!
    const cx = (x + end) / 2
    const detour = bypass.get(l)
    if (marked.has(l)) badges.push({ edge, x: detour === undefined ? cx : end, y: mid })
    if (!edge.source && detour === undefined) {
      const d = marked.has(l)
        ? `M${x} ${y} C${x} ${mid} ${x} ${mid} ${cx} ${mid} S${end} ${mid} ${end} ${target}`
        : `M${x} ${y} C${x} ${mid} ${end} ${mid} ${end} ${target}`
      return { edge, d }
    }
    const exit = outgoing.get(l) ?? mid
    const points: Point[] = edge.source
      ? [
          [from.x + width, from.y + startY(l)],
          [exitX.get(l)!, from.y + startY(l)],
          [exitX.get(l)!, exit],
        ]
      : [
          [x, y],
          [x, exit],
        ]
    if (detour !== undefined) {
      const outside = contentWidth + 10 + detour * Math.min(9, 80 / bypass.size)
      points.push([outside, exit], [outside, mid])
    }
    if (edge.target)
      points.push([entryX.get(l)!, mid], [entryX.get(l)!, to.y + endY(l)], [to.x - 3, to.y + endY(l)])
    else points.push([end, mid], [end, target])
    return { edge, d: rounded(points) }
  })
  return {
    width: contentWidth + (bypass.size ? 24 + Math.min(80, bypass.size * 9) : 0),
    height,
    paths,
    badges,
  }
}

// A condition applied to an entire projection has a Cartesian set of edges.
// Only share a trunk for *identical* destination sets. Each edge is still
// individually available for tracing, evidence and SVG export.
export function conditionRails(links: LayoutLink[]) {
  const fans = new Map<FieldRow, Map<Vertex, LayoutLink[]>>()
  for (const link of links) {
    const { edge, from, to } = link
    if (
      !edge.role ||
      edge.via ||
      edge.unverified ||
      !edge.source ||
      !edge.target ||
      from.level !== to.level + 1
    )
      continue
    const outputs = fans.get(edge.source) ?? new Map<Vertex, LayoutLink[]>()
    const group = outputs.get(to) ?? []
    group.push(link)
    outputs.set(to, group)
    fans.set(edge.source, outputs)
  }
  const sets = new Map<Vertex, Map<string, LayoutLink[]>>()
  for (const outputs of fans.values())
    for (const [to, group] of outputs) {
      if (group.length < 2) continue
      const signature = group
        .map((l) => l.edge.target!.index)
        .sort((a, b) => a - b)
        .join(',')
      const byTargets = sets.get(to) ?? new Map<string, LayoutLink[]>()
      const list = byTargets.get(signature) ?? []
      list.push(...group)
      byTargets.set(signature, list)
      sets.set(to, byTargets)
    }
  const rails = new Map<LayoutLink, { first: LayoutLink; fraction: number }>()
  for (const groups of sets.values()) {
    const bundles = [...groups.values()].filter((list) => list.length >= 4)
    bundles.forEach((bundle, i) => {
      const rail = { first: bundle[0], fraction: 0.3 + (0.4 * (i + 1)) / (bundles.length + 1) }
      for (const link of bundle) rails.set(link, rail)
    })
  }
  return rails
}

// Route long dependencies outside the intervening columns on the nearer
// side. Avoid growing the canvas by one full track per column of a wide table.
export function detourLanes(
  links: LayoutLink[],
  marked: Set<LayoutLink>,
  height: number,
  center: (r: FieldRow) => number,
) {
  const upper: LayoutLink[] = [],
    lower: LayoutLink[] = []
  for (const link of links) {
    const { from, to, edge } = link
    const y = from.y + (edge.source ? center(edge.source) : from.height / 2)
    const end = to.y + (edge.target ? center(edge.target) : to.height / 2)
    ;(y + end < height ? upper : lower).push(link)
  }
  const lanes = new Map<LayoutLink, number>()
  function place(list: LayoutLink[], direction: number) {
    list.sort((a, b) => Math.abs(a.from.level - a.to.level) - Math.abs(b.from.level - b.to.level))
    let margin = 12
    const pitch = Math.min(10, 140 / Math.max(1, list.length))
    for (const link of list) {
      const span = marked.has(link) ? 32 : pitch
      lanes.set(link, (direction < 0 ? 0 : height) + direction * (margin + span / 2))
      margin += span
    }
    return list.length ? margin + 6 : 0
  }
  const top = place(upper, -1)
  const bottom = place(lower, 1)
  return { lanes, top, bottom }
}
