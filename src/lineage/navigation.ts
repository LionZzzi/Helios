import { computed, proxyRefs, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { traceField, type Direction, type FieldGraph, type FieldRow } from './fields'

export type Route = FieldRow[]
type Visit = { row: FieldRow; path: Route; root: FieldRow }
type Choice = { direction: Direction; far: boolean; routes: Route[] }

// Return one shortest route per reachable endpoint. Do not enumerate every branch
// combination or mistake a cycle for a terminal field.
export function destinations(graph: FieldGraph, start: FieldRow, direction: Direction, far: boolean) {
  const adjacent = graph[direction]
  if (!far) return (adjacent.get(start) ?? []).map((row) => [start, row])
  const routes: Route[] = []
  const parent = new Map<FieldRow, FieldRow | undefined>([[start, undefined]])
  for (const row of parent.keys()) {
    const next = adjacent.get(row)
    if (next) {
      for (const child of next) if (!parent.has(child)) parent.set(child, row)
    } else if (row !== start && !(direction === 'up' && (row.pending || row.issue || row.tableOnly))) {
      const path: Route = []
      for (let r: FieldRow | undefined = row; r; r = parent.get(r)) path.push(r)
      routes.push(path.reverse())
    }
  }
  return routes
}

// Breadcrumbs always follow data flow. Continue past the selected route only
// while the next field is unambiguous, in either direction.
export function fieldPath(graph: FieldGraph, route: Route) {
  const seen = new Set(route)
  function extend(first: FieldRow, direction: Direction) {
    const extra: Route = []
    let next = graph[direction].get(first)
    while (next?.length === 1 && !seen.has(next[0])) {
      seen.add(next[0])
      extra.push(next[0])
      next = graph[direction].get(next[0])
    }
    return extra
  }
  return [...extend(route[0], 'up').reverse(), ...route, ...extend(route.at(-1)!, 'down')]
}

export type FieldNavigation = ReturnType<typeof useFieldNavigation>

export function useFieldNavigation(fields: ComputedRef<FieldGraph | undefined>, selected: Ref<string>) {
  const history = shallowRef<Visit[]>([])
  const cursor = ref(-1)
  const visit = computed(() => history.value[cursor.value] as Visit | undefined)
  const active = computed(() => visit.value?.row)
  const path = computed(() => visit.value?.path ?? [])
  // Inspecting a step keeps all arms of the original trace in both panes.
  const root = computed(() => visit.value?.root)
  const trace = computed(() =>
    fields.value && root.value ? traceField(fields.value, root.value) : undefined,
  )
  const isolated = ref(false)
  const choice = shallowRef<Choice>()
  const canBack = computed(() => cursor.value > 0)
  const canForward = computed(() => cursor.value + 1 < history.value.length)
  const ends = computed(() => {
    const g = fields.value
    const row = active.value
    return {
      up: g && row ? destinations(g, row, 'up', true) : [],
      down: g && row ? destinations(g, row, 'down', true) : [],
    }
  })
  function clear() {
    choice.value = undefined
    isolated.value = false
    // Deselect without discarding the last field. Back can still restore it.
    history.value = history.value.slice(0, cursor.value + 1)
    cursor.value = history.value.length
  }
  watch(fields, (graph, old) => {
    choice.value = undefined
    if (graph && old && active.value) {
      const restore = (row: FieldRow) => {
        const match = graph.find(row.nodeId, row.name)
        return match?.sqlIndex === row.sqlIndex ? match : undefined
      }
      const current = restore(active.value)
      if (current) {
        const records = history.value.map((item) => {
          const row = restore(item.row)
          if (!row) return
          const path = item.path.map(restore)
          const complete = path.every((r, i) => r && (!i || graph.down.get(path[i - 1]!)?.includes(r)))
          return {
            row,
            root: complete ? (restore(item.root) ?? row) : row,
            path: complete ? fieldPath(graph, path as Route) : fieldPath(graph, [row]),
          }
        })
        const next = records.slice(0, cursor.value + 1).filter(Boolean).length - 1
        history.value = records.filter((r): r is Visit => !!r)
        cursor.value = next
        return
      }
    }
    isolated.value = false
    cursor.value = -1
    history.value = []
  })

  function record(row: FieldRow, route: Route, anchor = row) {
    if ((row === active.value && anchor === root.value) || !fields.value) return
    const last = history.value.at(-1)
    if (!active.value && last?.row === row && last.root === anchor) return move(-1)
    const path = route === visit.value?.path ? route : fieldPath(fields.value, route)
    history.value = [...history.value.slice(0, cursor.value + 1), { row, path, root: anchor }]
    cursor.value = history.value.length - 1
    selected.value = row.nodeId
  }
  function inspect(row: FieldRow) {
    if (trace.value?.rows.has(row)) record(row, path.value.includes(row) ? path.value : [row], root.value)
  }
  function move(offset: -1 | 1) {
    const other = history.value[cursor.value + offset]
    if (!other) return
    cursor.value += offset
    selected.value = other.row.nodeId
  }
  function follow(route: Route, direction: Direction) {
    choice.value = undefined
    const target = route.at(-1)!
    const trail = path.value
    const at = trail.indexOf(route[0])
    const same =
      trail.includes(target) && route.every((row, i) => trail[at + (direction === 'up' ? -i : i)] === row)
    if (same) return record(target, trail)
    const segment = direction === 'up' ? [...route].reverse() : route
    const combined =
      direction === 'up' ? [...segment, ...trail.slice(at + 1)] : [...trail.slice(0, at), ...segment]
    record(target, new Set(combined).size === combined.length ? combined : segment)
  }
  function select(id: string, row?: FieldRow) {
    if (!row) {
      clear()
      selected.value = id
      return
    }
    if (path.value.includes(row)) return record(row, path.value)
    const from = active.value
    if (from) {
      for (const direction of ['up', 'down'] as const)
        if (fields.value?.[direction].get(from)?.includes(row)) return follow([from, row], direction)
    }
    record(row, [row])
  }
  function jump(row: FieldRow, direction: Direction, far = false) {
    const graph = fields.value
    if (!graph) return
    if (row !== active.value) select(row.nodeId, row)
    const routes = far ? ends.value[direction] : destinations(graph, row, direction, false)
    if (routes.length === 1) follow(routes[0], direction)
    else if (routes.length) choice.value = { routes, direction, far }
  }
  function key(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || choice.value) return
    const left = e.key === 'ArrowLeft'
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === '[' || e.key === ']') && history.value.length)
      move(e.key === '[' ? -1 : 1)
    else if (!active.value) return
    else if (e.key === 'Escape') clear()
    else if (e.altKey && !e.metaKey && !e.ctrlKey && (left || e.key === 'ArrowRight'))
      jump(active.value, left ? 'up' : 'down', e.shiftKey)
    else return
    e.preventDefault()
  }
  return proxyRefs({
    active,
    root,
    inspect,
    trace,
    path,
    isolated,
    choice,
    ends,
    canBack,
    canForward,
    select,
    jump,
    follow,
    move,
    clear,
    key,
  })
}
