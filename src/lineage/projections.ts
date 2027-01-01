import type { DiagramNode, LineageField, FieldSource } from './model'

export function projectionResolver(nodes: DiagramNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const cache = new Map<string, string[] | undefined>()
  function names(id: string): string[] | undefined {
    if (cache.has(id)) return cache.get(id)
    cache.set(id, undefined) // recursive references cannot expand their own star
    const node = byId.get(id)
    if (!node || node.issue) return
    let list: string[] = []
    if (node.kind === 'cte' || node.kind === 'subquery' || node.write === 'CREATE') {
      for (const f of node.fields) {
        if (f.name !== '*') list.push(f.name)
        else {
          const projection = expand(node, f)
          if (!projection) return
          list.push(...projection.map((c) => c.name))
        }
      }
    } else list = node.metadata?.columns.map((c) => c.name) ?? []
    if (!list.length) return
    cache.set(id, list)
    return list
  }
  function expand(node: DiagramNode, field: LineageField) {
    if (!field.sources.length || field.unresolved?.length || field.transformation === '合并') return
    const projected: { name: string; sources: FieldSource[] }[] = []
    const using = field.sources.length > 1 ? (node.usingColumns ?? []) : []
    if (using.length && field.sources.length !== 2) return
    if (field.sources.length > 1 && node.inputIds?.length !== field.sources.length) return
    for (const name of using)
      projected.push({ name, sources: field.sources.map((s) => ({ nodeId: s.nodeId, column: name })) })
    for (const s of field.sources) {
      const columns = names(s.nodeId)
      if (s.column !== '*' || !columns || using.some((key) => !columns.includes(key))) return
      for (const name of columns)
        if (!using.includes(name)) projected.push({ name, sources: [{ nodeId: s.nodeId, column: name }] })
    }
    return projected
  }
  return { expand, names }
}

// Resolve only with a complete projection and a reliable destination order.
// The original parse is shared with the static-only view and must stay immutable.
export function resolveWrites(nodes: DiagramNode[]) {
  if (!nodes.some((n) => n.positional)) return nodes
  const { expand } = projectionResolver(nodes)
  return nodes.map((node) => {
    const insert = node.positional
    if (!insert) return node
    const values: LineageField[] = []
    for (const value of insert.values) {
      if (value.name !== '*') {
        values.push(value)
        continue
      }
      const cols = expand(node, value)
      if (!cols) return node
      for (const c of cols) values.push({ ...value, ...c })
    }
    const columns = node.metadata?.columns
    const names = insert.columns?.length ? insert.columns : columns?.map((c) => c.name)
    if (
      !names ||
      new Set(names).size !== names.length ||
      values.length > names.length ||
      ((insert.columns?.length || insert.dialect === 'mysql') && values.length !== names.length) ||
      (!insert.columns?.length && columns?.slice(0, values.length).some((c) => c.generated))
    )
      return node
    const rest = new Map(node.fields.map((f) => [f.name, f]))
    const fields = values.map((value, i) => {
      const name = names[i]
      const field = { ...value, name, references: rest.get(name)?.ranges }
      rest.delete(name)
      if (insert.previous) {
        field.sources = [...field.sources, { nodeId: insert.previous, column: name }]
        field.direct = false
        field.transformation = '合并'
      }
      return field
    })
    return { ...node, positional: undefined, fields: [...fields, ...rest.values()] }
  })
}
