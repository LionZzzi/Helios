import type { Column } from '../types'
import { projectionResolver, resolveWrites } from './projections'
import {
  objectName,
  type Condition,
  type SqlRange,
  type DiagramEdge,
  type DiagramNode,
  type FieldSource,
} from './model'

export type FieldComment = { text: string; label: string; column: Column }
export type FieldRow = {
  nodeId: string
  index: number
  name: string
  sqlIndex?: number
  column?: Column
  comment?: FieldComment
  sourceComments?: FieldComment[]
  resolvedSources?: FieldSource[]
  expanded?: 'sql' | 'database'
  pending?: boolean
  issue?: string
  ranges?: SqlRange[]
  transformation?: string
  conditions?: Condition[]
  tableOnly?: boolean
  incompleteDownstream?: boolean
  references?: SqlRange[]
}
export type FieldLink = DiagramEdge & {
  source: FieldRow
  target: FieldRow
  unverified?: boolean
  role?: Condition['role']
}
export type Influence = { source: FieldRow; targets: FieldRow[]; condition: Condition }
export type FieldGraph = ReturnType<typeof fieldGraph>
export type FieldTrace = ReturnType<typeof traceField>
export type Direction = 'up' | 'down'

// Keep row identity separate from names: a SELECT can output two columns with the same alias.
export function fieldGraph(nodes: DiagramNode[], includeConditions = false) {
  nodes = resolveWrites(nodes)
  const projections = projectionResolver(nodes)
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
      const field = sqlIndex === undefined ? undefined : node.fields[sqlIndex]
      row.ranges = field?.ranges
      row.references = field?.references
      row.incompleteDownstream = node.incompleteDownstream
      row.transformation = field?.transformation
      row.conditions = field?.conditions
      row.tableOnly =
        node.metadata?.kind === 'view' &&
        !node.fromView &&
        !node.write &&
        !!node.metadata.dependencies.length
      if (name !== '*' && node.metadata && !row.column) row.issue = '目录未匹配'
      if (node.issue) row.issue = '对象未核实'
      if (field?.issue) row.issue = field.issue
      if (node.positional) {
        row.issue = '写入列顺序待核实'
        row.pending = true
      }
      list.push(row)
      names.set(name, names.has(name) ? undefined : row)
      return row
    }

    node.fields.forEach((field, i) => {
      const [source] = field.sources
      if (field.name === '*' && !source && columns.size) return
      if (
        field.name === '*' &&
        source &&
        (!['table', 'view'].includes(node.kind) || node.write === 'CREATE')
      ) {
        const available = projections.expand(node, field)
        if (available) {
          const fromSql = field.sources.every((s) =>
            ['cte', 'subquery'].includes(byId.get(s.nodeId)?.kind ?? ''),
          )
          for (const { name, sources } of available) {
            const target = append(name, i, fromSql ? 'sql' : 'database')
            target.resolvedSources = sources
            mappings.push({ target, sources })
          }
          return
        }
      }
      const target = append(field.name, i)
      target.pending ||= !!field.unresolved?.length
      if (field.unresolved?.length) {
        const originalIssue = target.issue
        target.issue = '来源待定'
        // Only count direct query inputs. Nested or unrelated objects are not candidates.
        const inputs = node.inputIds
        if (
          inputs?.length &&
          inputs.every((id) => projections.names(id)) &&
          field.transformation !== '合并'
        ) {
          const extra: FieldSource[] = []
          for (const name of field.unresolved) {
            const candidates = inputs.flatMap((id) =>
              projections
                .names(id)!
                .filter((c) => c === name)
                .map(() => ({ nodeId: id, column: name })),
            )
            if (candidates.length !== 1) {
              target.issue = candidates.length ? '多个候选' : '目录未匹配'
              break
            }
            extra.push(candidates[0])
          }
          if (extra.length === field.unresolved.length) {
            target.issue = originalIssue
            target.pending = !!originalIssue
            target.expanded = inputs.some((id) => byId.get(id)?.metadata) ? 'database' : 'sql'
            target.resolvedSources = [...field.sources, ...extra]
            mappings.push({ target, sources: target.resolvedSources })
            return
          }
        }
      }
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
    for (const { nodeId, column, evidence, unverified: uncertain } of sources) {
      const source = find(nodeId, column)
      if (!source || column === '*' || nodeId === target.nodeId) {
        target.pending = true
        continue
      }
      const unverified = !!uncertain || !!source.issue || !!target.issue
      if (unverified && !target.issue) target.pending = true
      links.push({
        unverified,
        evidence,
        from: nodeId,
        to: target.nodeId,
        source,
        target,
        origin:
          byId.get(target.nodeId)?.fromView ||
          source.expanded === 'database' ||
          target.expanded === 'database'
            ? 'database'
            : undefined,
      })
    }
  }
  const influences: Influence[] = []
  const used = new Set<string>()
  let clipped = false
  // Keep shared predicates compact. Only expand them into wires on request.
  function effect(condition: Condition, targets: FieldRow[]) {
    const source = find(condition.nodeId, condition.column)
    if (!source) return
    influences.push({ source, condition, targets })
    if (!includeConditions) return
    for (const target of targets) {
      if (used.size >= 4000) {
        clipped = true
        break
      }
      if (source.nodeId === target.nodeId) continue
      const key = JSON.stringify([source.nodeId, source.index, target.nodeId, target.index])
      if (used.has(key)) continue
      used.add(key)
      links.push({
        from: source.nodeId,
        to: target.nodeId,
        source,
        target,
        role: condition.role,
        evidence: condition.evidence,
        unverified: !!condition.unverified || !!source.issue || !!target.issue,
      })
    }
  }
  for (const n of nodes) {
    const output = rows.get(n.id)!.filter((row) => row.sqlIndex !== undefined)
    for (const condition of n.conditions ?? []) effect(condition, output)
    for (const row of output) for (const condition of row.conditions ?? []) effect(condition, [row])
    // COUNT(*) consumes rows, not an arbitrary projected value. Follow only
    // the FROM sources, never sibling CTEs or a different aggregate's FILTER.
    const counts = output.filter((row) => n.fields[row.sqlIndex!].countsRows)
    if (counts.length) {
      const visited = new Set([n.id])
      const queue = new Set(n.inputIds)
      for (const id of queue) {
        const parent = byId.get(id)
        if (!parent || visited.has(id)) continue
        visited.add(id)
        for (const c of parent.conditions ?? [])
          if (c.role !== 'WINDOW' && c.role !== 'ORDER BY') effect(c, counts)
        for (const next of parent.inputIds ?? []) queue.add(next)
      }
    }
  }
  const up = new Map<FieldRow, FieldRow[]>()
  const down = new Map<FieldRow, FieldRow[]>()
  const values = new Map<FieldRow, FieldRow[]>()
  for (const { source, target, unverified, role } of links) {
    if (unverified) continue
    if (!role) {
      if (!values.has(source)) values.set(source, [])
      values.get(source)!.push(target)
    }
    if (down.get(source)?.includes(target)) continue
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
    if (!values.has(origin)) continue
    const seen = new Set([origin])
    for (const input of seen) {
      if (input !== origin && originals.has(input)) continue
      for (const target of values.get(input) ?? []) {
        if (seen.has(target)) continue
        seen.add(target)
        const field = byId.get(target.nodeId)!.fields[target.sqlIndex!]
        if (
          !originals.has(target) &&
          input.comment === note &&
          field.direct &&
          !target.pending &&
          field.sources.length === 1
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
  return { rows, links, find, up, down, label, columnLabel, expression, influences, clipped }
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
  const includes = (link: FieldLink) =>
    !link.unverified && (upstream.has(link.target) || downstream.has(link.source))
  return { rows, links: new Set<DiagramEdge>(graph.links.filter(includes)), includes }
}
