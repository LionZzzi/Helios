import type { DiagramEdge } from './model'
import type { FieldLink, FieldRow } from './fields'

export function objectPathKey(edge: DiagramEdge) {
  return JSON.stringify([edge.from, edge.to, edge.via])
}

// Only the canvas is projected. A field path must continue from the very
// same row, even if a CTE returns multiple columns with identical aliases.
type Endpoint = string | FieldRow
export function collapseCtes<T extends DiagramEdge & Partial<FieldLink>>(edges: T[], hidden: Set<string>) {
  if (!hidden.size) return edges
  const outgoing = new Map<Endpoint, T[]>()
  for (const edge of edges) {
    const source = edge.source ?? edge.from
    if (!outgoing.has(source)) outgoing.set(source, [])
    outgoing.get(source)!.push(edge)
  }
  // Share tails across inputs and stop if a recursive reference revisits one.
  const memo = new Map<Endpoint, T[]>()
  function follow(from: Endpoint): T[] {
    const cached = memo.get(from)
    if (cached) return cached
    memo.set(from, [])
    const paths: T[] = []
    const groups = new Map<string, Map<string, T>>()
    for (const edge of outgoing.get(from) ?? []) {
      if (!hidden.has(edge.to)) {
        paths.push(edge)
        continue
      }
      for (const tail of follow(edge.target ?? edge.to)) {
        if (tail.to === edge.from) continue
        const path = {
          ...edge,
          to: tail.to,
          target: tail.target,
          via: [edge.to, ...(tail.via ?? [])],
          origin: edge.origin ?? tail.origin,
          role: edge.role ?? tail.role,
          unverified: edge.unverified || tail.unverified,
        }
        const key = JSON.stringify([path.to, path.target?.index, path.role, !!path.unverified, path.origin])
        if (!groups.has(key)) groups.set(key, new Map())
        const routes = groups.get(key)!
        const branch = JSON.stringify(path.via)
        if (routes.has(branch)) continue
        // A chain of forks and joins can have exponentially many routes.
        // Beyond one route per hidden node, share a button for the same
        // endpoints and evidence, retaining every CTE for expansion.
        if (routes.size >= hidden.size || routes.has('*')) {
          const ids = new Set([...routes.values()].flatMap((route) => route.via!))
          for (const id of path.via) ids.add(id)
          routes.clear()
          routes.set('*', { ...path, via: [...ids] })
        } else routes.set(branch, path)
      }
    }
    for (const routes of groups.values()) paths.push(...routes.values())
    memo.set(from, paths)
    return paths
  }
  const visible: T[] = []
  for (const [source, links] of outgoing) {
    if (!hidden.has(links[0].from)) for (const edge of follow(source)) visible.push(edge)
  }
  return visible
}
