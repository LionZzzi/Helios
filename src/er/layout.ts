import { rounded } from '../lineage/routes'
import type { Entity, Field, Relation } from './model'

export const modes = { all: '全部字段', keys: '仅键列', tables: '仅表名' }
export type Mode = keyof typeof modes
export type Point = { x: number; y: number }
export type Card = Point & {
  table: Entity
  rows: Field[]
  header: number
  height: number
  note: string
  ports: Map<string, number>
}
export const cardWidth = 240
export const rowHeight = 26
const gap = 94
const step = cardWidth + gap

// Rank a connected component around its busiest table. Put referenced
// tables to the left and their dependents to the right. Cycles stay finite.
export function arrange(tables: Entity[], links: Relation[], mode: Mode, notes: Record<string, string>) {
  const cards = new Map<string, Card>()
  const peers = new Map<string, { id: string; delta: number }[]>()
  for (const table of tables) {
    const rows =
      mode === 'tables'
        ? []
        : [...table.fields.values()].filter((f) => mode === 'all' || f.pk || f.unique || f.linked)
    const note = mode !== 'tables' ? notes[table.id] || table.comment : ''
    const header = note ? 56 : 38
    const height = header + rows.length * rowHeight + (rows.length ? 6 : 0)
    const ports = new Map(rows.map((f, i) => [f.name, header + (i + 0.5) * rowHeight]))
    cards.set(table.id, { table, rows, header, height, ports, note, x: 0, y: 0 })
    peers.set(table.id, [])
  }
  for (const { from, to } of links) {
    if (from === to) continue
    peers.get(from.id)!.push({ id: to.id, delta: -1 })
    peers.get(to.id)!.push({ id: from.id, delta: 1 })
  }
  const ordered = [...cards.values()].sort(
    (a, b) => peers.get(b.table.id)!.length - peers.get(a.table.id)!.length,
  )
  const placed = new Set<string>()
  const area = ordered.reduce((sum, card) => sum + step * (card.height + 44), 0)
  const wrap = Math.max(2 * step, Math.ceil(Math.sqrt(area * 1.55) / step) * step)
  let x = 0,
    y = 0,
    shelf = 0
  for (const seed of ordered) {
    if (placed.has(seed.table.id)) continue
    const queue = [{ id: seed.table.id, rank: 0 }]
    const layers = new Map<number, Card[]>()
    placed.add(seed.table.id)
    for (const { id, rank } of queue) {
      const layer = layers.get(rank) ?? []
      layer.push(cards.get(id)!)
      layers.set(rank, layer)
      for (const { id: next, delta } of peers.get(id)!) {
        if (placed.has(next)) continue
        placed.add(next)
        queue.push({ id: next, rank: rank + delta })
      }
    }
    const columns: Card[][] = []
    const limit = Math.max(4, Math.ceil(Math.sqrt(queue.length) * 1.3))
    for (const [, layer] of [...layers].sort(([a], [b]) => a - b)) {
      for (let i = 0; i < layer.length; i += limit) columns.push(layer.slice(i, i + limit))
    }
    const heights = columns.map((col) => col.reduce((h, c) => h + c.height + 40, -40))
    const height = Math.max(...heights)
    const width = columns.length * step
    if (x && x + width > wrap) {
      y += shelf + 56
      shelf = x = 0
    }
    columns.forEach((col, i) => {
      let top = y + Math.round((height - heights[i]) / 2)
      for (const card of col) {
        card.x = x + i * step
        card.y = top
        top += card.height + 40
      }
    })
    x += width
    shelf = Math.max(shelf, height)
  }
  return [...cards.values()]
}

// A table added after a manual move may inherit an occupied slot. Keep
// explicitly placed cards still and shift only the new automatic positions.
export function place(cards: Card[], positions: Record<string, Point>) {
  if (!Object.keys(positions).length) return cards
  const fixed: Card[] = []
  const free: Card[] = []
  for (const card of cards) {
    const p = positions[card.table.id]
    if (p) fixed.push({ ...card, x: p.x, y: p.y })
    else free.push({ ...card })
  }
  const columns = new Map<number, Card[]>()
  for (const card of free) {
    const list = columns.get(card.x) ?? []
    list.push(card)
    columns.set(card.x, list)
  }
  for (const [x, list] of columns) {
    const obstacles = fixed.filter((c) => Math.abs(c.x - x) < cardWidth + 24).sort((a, b) => a.y - b.y)
    let bottom = -Infinity
    for (const card of list.sort((a, b) => a.y - b.y)) {
      card.y = Math.max(card.y, bottom)
      for (const block of obstacles) {
        if (card.y + card.height + 24 <= block.y) break
        card.y = Math.max(card.y, block.y + block.height + 24)
      }
      bottom = card.y + card.height + 24
    }
  }
  return [...free, ...fixed]
}

type Port = Point & { direction: number; cardinality: string }
export type Wire = { relation: Relation; d: string; start: Port; end: Port }
export function route(cards: Card[], links: Relation[]) {
  if (!cards.length) return { cards, wires: [] as Wire[], x: 0, y: 0, width: 1, height: 1 }
  const byId = new Map(cards.map((c) => [c.table.id, c]))
  const lanes = new Map<string, number>()
  const wires: Wire[] = []
  const top = cards.reduce((min, c) => Math.min(min, c.y), Infinity)
  // Compact cards have no field ports. Separate parallel constraints so
  // billing and shipping references remain independently selectable.
  const parallel = new Map<string, Relation[]>()
  const pairKey = (r: Relation) => JSON.stringify([r.from.id, r.to.id].sort())
  for (const r of links) {
    if (byId.get(r.from.id)?.rows.length) continue
    const key = pairKey(r)
    const group = parallel.get(key) ?? []
    group.push(r)
    parallel.set(key, group)
  }
  let detours = 0
  for (const relation of links) {
    const a = byId.get(relation.from.id)!,
      b = byId.get(relation.to.id)!
    const sameSide = Math.abs(a.x - b.x) < cardWidth + 54
    const dir = sameSide ? 1 : Math.sign(b.x - a.x)
    const group = !a.rows.length && parallel.get(pairKey(relation))
    const dy = group && group.length > 1 ? (group.indexOf(relation) / (group.length - 1) - 0.5) * 18 : 0
    const port = (card: Card, field: string, direction: number, cardinality: string): Port => ({
      x: card.x + (direction === 1 ? cardWidth : 0),
      y: card.y + (card.ports.get(field) ?? card.header / 2 + dy),
      direction,
      cardinality,
    })
    const columns = a.rows.length ? relation.pairs : relation.pairs.slice(0, 1)
    for (const [left, right] of columns) {
      const start = port(a, left, dir, relation.source)
      const end = port(b, right, sameSide ? dir : -dir, relation.target)
      if (a === b && start.y === end.y) {
        start.y += 7
        end.y -= 7
      }
      const { x, y } = start
      const u = end.x,
        v = end.y
      const channel = [x, u].sort((a, b) => a - b).join('/')
      const n = lanes.get(channel) ?? 0
      lanes.set(channel, n + 1)
      const lane = sameSide
        ? Math.max(x, u) + 30 + (n % 5) * 5
        : (x + u) / 2 + (n % 5 === 0 ? 0 : ((n % 5) - 2.5) * 9)
      // A long link must leave the card's column before crossing intervening tables.
      const bypass =
        !sameSide &&
        Math.abs(x - u) > gap + 40 &&
        cards.some(
          (c) =>
            c !== a &&
            c !== b &&
            c.x < Math.max(x, u, lane) &&
            c.x + cardWidth > Math.min(x, u, lane) &&
            c.y < Math.max(y, v) &&
            c.y + c.height > Math.min(y, v),
        )
      let d: string
      if (bypass) {
        const turn = top - 22 - 8 * (detours++ % 12)
        d = rounded([
          [x, y],
          [x + dir * 29, y],
          [x + dir * 29, turn],
          [u - dir * 29, turn],
          [u - dir * 29, v],
          [u, v],
        ])
      } else if (y === v && !sameSide) {
        d = 'M' + x + ' ' + y + ' H' + u
      } else {
        d = rounded([
          [x, y],
          [lane, y],
          [lane, v],
          [u, v],
        ])
      }
      wires.push({ relation, d, start, end })
    }
  }
  const x = Math.min(...cards.map((c) => c.x)) - 12
  const y = top - 12 - (detours ? 22 + 8 * Math.min(11, detours - 1) : 0)
  const right = Math.max(...cards.map((c) => c.x + cardWidth)) + 12
  const bottom = Math.max(...cards.map((c) => c.y + c.height)) + 12
  const overhang = wires.some(
    (w) => w.start.direction === w.end.direction && Math.max(w.start.x, w.end.x) >= right - 64,
  )
  return { cards, wires, x, y, width: right - x + (overhang ? 54 : 0), height: bottom - y }
}

// Crow's foot is the maximum, the circle/bar further in is the minimum.
export function notation(cardinality: string) {
  if (cardinality === '?') return 'M0 0 l5 -4 5 4 -5 4 Z'
  const max = cardinality.endsWith('N') ? 'M0 -6 L12 0 L0 6' : 'M7 -6 V6'
  const min = cardinality.startsWith('0') ? 'M13 0 a4 4 0 1 0 8 0 a4 4 0 1 0 -8 0' : 'M15 -6 V6'
  return max + ' ' + min
}
