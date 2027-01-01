import type { FieldRow } from './fields'
import type { Vertex, LayoutLink } from './layout'

// Count inversions between two adjacent columns. Equal endpoints are a
// branch, not a crossing. The tree keeps this O(E log E) for wide tables.
function crossings(pairs: [number, number][]) {
  pairs.sort(([a, b], [c, d]) => a - c || b - d)
  const rank = new Map([...new Set(pairs.map((p) => p[1]))].sort((a, b) => a - b).map((y, i) => [y, i + 1]))
  const tree = new Uint32Array(rank.size + 1)
  let count = 0
  for (const [i, [, y]] of pairs.entries()) {
    const k = rank.get(y)!
    count += i
    for (let j = k; j > 0; j -= j & -j) count -= tree[j]
    for (let j = k; j < tree.length; j += j & -j) tree[j]++
  }
  return count
}

type Anchor = Vertex | FieldRow
// Only move items with a connection in this sweep. Unrelated rows keep their
// slots. Sort a copy so the data model and SQL ordinals stay untouched.
function ordered<T extends Anchor>(items: T[], scores: Map<Anchor, number>) {
  const candidates = items.filter((v) => scores.has(v))
  if (candidates.length < 2) return items
  candidates.sort((a, b) => scores.get(a)! - scores.get(b)!)
  let i = 0
  return items.map((item) => (scores.has(item) ? candidates[i++] : item))
}

export function orderLayers(
  layers: Vertex[][],
  links: LayoutLink[],
  positions: Map<FieldRow, number>,
  reorderRows: boolean,
) {
  const between = layers.map((): LayoutLink[] => [])
  for (const link of links)
    if (link.from.level === link.to.level + 1 && !link.edge.role && !link.edge.unverified)
      between[link.to.level].push(link)
  // Adjacent ports use the same ordinal scale, including in isolated traces.
  const ordinals = new Map<Vertex, number>()
  function index(layer: Vertex[]) {
    let first = 0
    for (const v of layer) {
      ordinals.set(v, first)
      v.rows?.forEach((r, i) => positions.set(r, i))
      first += 1 + (v.rows?.length ?? 0)
    }
  }
  layers.forEach(index)
  const port = (v: Vertex, row?: FieldRow) => ordinals.get(v)! + (row ? positions.get(row)! : 0)
  function cost(level: number) {
    return crossings(
      (between[level] ?? []).map(({ edge, from, to }) => [port(from, edge.source), port(to, edge.target)]),
    )
  }
  const costs = layers.map((_, level) => cost(level))
  if (!costs.some(Boolean)) return
  function sweep(level: number, forward: boolean) {
    const layer = layers[level]
    const side = forward ? level : level - 1
    if (!costs[side]) return
    const scores = new Map<Anchor, number>()
    const totals = new Map<Anchor, number>()
    function vote(item: Anchor, position: number) {
      const total = (totals.get(item) ?? 0) + 1
      totals.set(item, total)
      const mean = scores.get(item) ?? 0
      scores.set(item, mean + (position - mean) / total)
    }
    for (const { edge, from, to } of between[side]) {
      const y = forward ? port(from, edge.source) : port(to, edge.target)
      vote(forward ? to : from, y)
      const row = forward ? edge.target : edge.source
      if (row) vote(row, y)
    }
    const previous = layer.map((v) => v.rows)
    const next = ordered(layer, scores)
    if (reorderRows) {
      for (const v of layer) if (v.rows && v.rows.length > 1) v.rows = ordered(v.rows, scores)
    }
    index(next)
    const left = cost(level),
      right = cost(level - 1)
    if (left + right < costs[level] + (costs[level - 1] ?? 0)) {
      layers[level] = next
      costs[level] = left
      if (level) costs[level - 1] = right
    } else {
      layer.forEach((v, i) => (v.rows = previous[i]))
      index(layer)
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let i = layers.length - 2; i >= 0; i--) sweep(i, true)
    for (let i = 1; i < layers.length; i++) sweep(i, false)
  }
}

// Position each column near its neighbors' ports, pooling colliding cards
// into blocks. Removing the mandatory gaps reduces this to isotonic regression.
export function alignLayers(
  layers: Vertex[][],
  links: LayoutLink[],
  height: number,
  gap: number,
  center: (row: FieldRow) => number,
) {
  const adjacent = new Map<Vertex, { peer: Vertex; delta: number; weight: number }[]>()
  function add(v: Vertex, peer: Vertex, delta: number, weight: number) {
    const list = adjacent.get(v) ?? []
    list.push({ peer, delta, weight })
    adjacent.set(v, list)
  }
  for (const { edge, from, to } of links) {
    if (from.level !== to.level + 1 || edge.role) continue
    const delta =
      (edge.target ? center(edge.target) : to.height / 2) -
      (edge.source ? center(edge.source) : from.height / 2)
    const weight = edge.unverified ? 0.2 : from.outputs.length === 1 && to.inputs.length === 1 ? 2 : 1
    add(from, to, delta, weight)
    add(to, from, -delta, weight)
  }
  function align(layer: Vertex[]) {
    let offset = 0
    const blocks: { start: number; sum: number; weight: number }[] = []
    for (const [i, v] of layer.entries()) {
      const b = { start: i, sum: (v.y - offset) * 0.15, weight: 0.15 }
      for (const { peer, delta, weight } of adjacent.get(v) ?? []) {
        b.sum += (peer.y + delta - offset) * weight
        b.weight += weight
      }
      while (blocks.length) {
        const last = blocks.at(-1)!
        if (last.sum / last.weight <= b.sum / b.weight) break
        b.start = last.start
        b.sum += last.sum
        b.weight += last.weight
        blocks.pop()
      }
      blocks.push(b)
      offset += v.height + gap
    }
    const slack = Math.max(0, height - offset + gap)
    offset = 0
    for (const [i, b] of blocks.entries()) {
      const shift = Math.round(Math.max(0, Math.min(slack, b.sum / b.weight)))
      for (let j = b.start; j < (blocks[i + 1]?.start ?? layer.length); j++) {
        layer[j].y = offset + shift
        offset += layer[j].height + gap
      }
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (let i = layers.length - 1; i >= 0; i--) align(layers[i])
    for (let i = 1; i < layers.length; i++) align(layers[i])
  }
}
