import type { Column } from '../types'
import { objectName, type DiagramEdge, type DiagramNode, type FieldSource } from './model'

export type FieldComment = { text: string; label: string; column: Column }
export type FieldRow = {
  nodeId: string
  index: number
  name: string
  sqlIndex?: number
  column?: Column
  comment?: FieldComment
  sourceComments?: FieldComment[]
  expanded?: 'sql' | 'database'
  pending?: boolean
}
export type FieldLink = DiagramEdge & { source: FieldRow; target: FieldRow }
export type FieldGraph = ReturnType<typeof fieldGraph>
export type FieldTrace = ReturnType<typeof traceField>
export type Direction = 'up' | 'down'

// Keep row identity separate from names: a SELECT can output two columns with the same alias.
export function fieldGraph(nodes: DiagramNode[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const rows = new Map<string, FieldRow[]>()
  const byName = new Map<string, Map<string, FieldRow | undefined>>()
  const mappings: { target: FieldRow; sources: FieldSource[] }[] = []
  for (const node of nodes) {
    const columns = new Map(node.metadata?.columns.map((column) => [column.name, column]))
    const list: FieldRow[] = []
    const names = new Map<string, FieldRow | undefined>()
    rows.set(node.id, list)
    byName.set(node.id, names)

    function append(name: string, sqlIndex?: number, expanded?: FieldRow['expanded']) {
      const row: FieldRow = {
        nodeId: node.id,
        index: list.length,
        name,
        sqlIndex,
        column: columns.get(name),
        expanded,
      }
      list.push(row)
      names.set(name, names.has(name) ? undefined : row)
      return row
    }

    node.fields.forEach((field, i) => {
      const [source] = field.sources
      if (field.name === '*' && !source && columns.size) return
      // Only expand a single known projection. A view dependency alone says nothing
      // about which columns feed which outputs.
      if (
        field.name === '*' &&
        node.kind !== 'table' &&
        node.kind !== 'view' &&
        field.sources.length === 1 &&
        source.column === '*' &&
        !field.unresolved?.length
      ) {
        const input = byId.get(source.nodeId)
        const projection = input?.kind === 'cte' || input?.kind === 'subquery'
        const available = projection ? input.fields : input?.metadata?.columns
        if (available?.length && available.every((column) => column.name !== '*')) {
          for (const column of available) {
            const target = append(column.name, i, projection ? 'sql' : 'database')
            mappings.push({ target, sources: [{ nodeId: source.nodeId, column: column.name }] })
          }
          return
        }
      }
      const target = append(field.name, i)
      target.pending = !!field.unresolved?.length
      if (source) mappings.push({ target, sources: field.sources })
    })
    for (const name of columns.keys()) if (!names.has(name)) append(name)
    if (node.metadata && node.fields.some((field) => field.name === '*' && !field.sources.length)) {
      const order = new Map(node.metadata.columns.map((column, i) => [column.name, i]))
      list.sort((a, b) => (order.get(a.name) ?? order.size) - (order.get(b.name) ?? order.size))
      list.forEach((row, i) => (row.index = i))
    }
  }

  const find = (nodeId: string, name: string) => byName.get(nodeId)?.get(name)
  const links: FieldLink[] = []
  for (const { target, sources } of mappings) {
    for (const { nodeId, column } of sources) {
      const source = find(nodeId, column)
      if (!source || column === '*' || nodeId === target.nodeId) {
        target.pending = true
        continue
      }
      links.push({
        from: nodeId,
        to: target.nodeId,
        source,
        target,
        origin: source.expanded === 'database' || target.expanded === 'database' ? 'database' : undefined,
      })
    }
  }
  const up = new Map<FieldRow, FieldRow[]>()
  const down = new Map<FieldRow, FieldRow[]>()
  for (const { source, target } of links) {
    if (!down.has(source)) down.set(source, [])
    if (!up.has(target)) up.set(target, [])
    down.get(source)!.push(target)
    up.get(target)!.push(source)
  }
  const labels = new Map<FieldRow, string>()
  const names = new Map<string, FieldRow[]>()
  for (const node of nodes) {
    for (const row of rows.get(node.id)!) {
      const name = objectName(node) + '.' + row.name
      if (!names.has(name)) names.set(name, [])
      names.get(name)!.push(row)
    }
  }
  for (const [name, matches] of names) {
    matches.forEach((row, i) => labels.set(row, matches.length === 1 ? name : name + ' · ' + (i + 1)))
  }

  // Follow confirmed column links only. An intervening catalog comment takes
  // precedence, and transformations keep provenance without renaming the output.
  const originals = new Map<FieldRow, FieldComment>()
  for (const [row, label] of labels) {
    const text = row.column?.comment?.trim()
    if (!text || !row.column) continue
    row.comment = { text, label, column: row.column }
    originals.set(row, row.comment)
  }
  for (const [origin, note] of originals) {
    if (!down.has(origin)) continue
    const seen = new Set([origin])
    for (const input of seen) {
      if (input !== origin && originals.has(input)) continue
      for (const target of down.get(input) ?? []) {
        if (seen.has(target)) continue
        seen.add(target)
        const field = byId.get(target.nodeId)!.fields[target.sqlIndex!]
        if (
          !originals.has(target) &&
          input.comment === note &&
          field.direct &&
          !target.pending &&
          up.get(target)?.length === 1
        )
          target.comment = note
        else (target.sourceComments ??= []).push(note)
      }
    }
  }

  function expression(row: FieldRow) {
    if (row.sqlIndex === undefined) return ''
    const node = byId.get(row.nodeId)!
    const field = node.fields[row.sqlIndex]
    if (
      (node.kind === 'table' || node.kind === 'view') &&
      !field.sources.length &&
      field.expression === field.name
    )
      return ''
    return field.expression
  }
  const label = (row: FieldRow) => labels.get(row)!
  const columnLabel = (row: FieldRow) => label(row).slice(objectName(byId.get(row.nodeId)!).length + 1)
  return { rows, links, find, up, down, label, columnLabel, expression }
}

export function traceField(graph: FieldGraph, start: FieldRow) {
  const rows = new Set([start])
  const upstream = new Set([start])
  const downstream = new Set([start])
  // Walk each direction separately, so a shared input doesn't light up sibling outputs.
  for (const [adjacent, queue] of [
    [graph.up, upstream],
    [graph.down, downstream],
  ] as const) {
    for (const row of queue) {
      for (const next of adjacent.get(row) ?? []) {
        rows.add(next)
        queue.add(next)
      }
    }
  }
  const traced = new Set<DiagramEdge>()
  for (const link of graph.links)
    if (upstream.has(link.target) || downstream.has(link.source)) traced.add(link)
  return { rows, links: traced }
}
