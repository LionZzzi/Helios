import { computed, ref, watch, type Ref, reactive } from 'vue'
import { message, run } from './api'
import { labels, objectNode, pageSize, savedQueries, nodeId, type Node } from './objectTree'
import { w, profiles } from './work'
import type { MetadataGroup, Profile, RelationGroup } from './types'

export type Hit = [string, string, MetadataGroup | RelationGroup, string?, string?, string?, string?]
type Results = { id: string; db: string; hits: Hit[]; busy: boolean; more: boolean; error?: string }
const types = { tables: 'table', views: 'view', materialized: 'materializedView' } as const

// Group matches by schema, then by object type. Regular pages are never
// mutated by a search, even when the matching field isn't loaded yet.
export function hitNodes(p: Profile, db: string, hits: Hit[], term: string): Node[] {
  const root: Node = {
    kind: 'database',
    db,
    schema: p.kind === 'mysql' ? db : '',
    label: db,
    expanded: true,
    children: [],
  }
  const childrenById = new Map<Node, Map<string, Node>>()
  const attach = (parent: Node, item: Node) => {
    parent.expanded = true
    const list = (parent.children ??= [])
    let lookup = childrenById.get(parent)
    if (!lookup) childrenById.set(parent, (lookup = new Map()))
    const key = nodeId(item)
    const old = lookup.get(key)
    if (old) return old
    lookup.set(key, item)
    list.push(item)
    return item
  }
  for (const [schema, name, group, ty, detail, identity, parent] of hits) {
    const scope =
      p.kind === 'postgres' && schema ? attach(root, { kind: 'schema', schema, label: schema, db }) : root
    const folder = attach(scope, { kind: 'group', group, label: labels[group], db, schema })
    if (group === 'tables' || group === 'views' || group === 'materialized') {
      const table = attach(folder, {
        kind: types[group],
        system: p.kind === 'mysql' && schema === 'information_schema',
        db,
        schema,
        label: name,
        comment: parent ? '' : detail,
      })
      if (parent)
        attach(table, { kind: 'field', db, schema, label: parent, parent: name, ty, comment: detail })
    } else {
      attach(folder, objectNode(db, schema, group, [name, ty, detail, identity], parent))
    }
  }
  const saved = savedQueries(p, db).filter((n) => n.label.toLowerCase().includes(term))
  if (saved.length)
    attach(root, {
      kind: 'group',
      db,
      schema: root.schema,
      label: labels.queries,
      group: 'queries',
      children: saved,
      expanded: true,
    })
  return root.children!.length ? [reactive(root)] : []
}

function combine(local: Node[], hits: Node[], q: string): Node[] {
  const incoming = new Map(hits.map((n) => [nodeId(n), n]))
  const out: Node[] = []
  for (const node of local) {
    const key = nodeId(node)
    const remote = incoming.get(key)
    incoming.delete(key)
    const match = [node.label, node.comment].join(' ').toLowerCase().includes(q)
    const children = combine(node.children || [], remote?.children || [], q)
    if (children.length) out.push(reactive({ ...node, expanded: true, children, more: false }))
    else if (match || remote) out.push(node)
  }
  return out.concat([...incoming.values()])
}
export function useTreeSearch(term: Ref<string>, roots: Ref<Record<string, Node[]>>) {
  const allDatabases = ref(false)
  const results = ref<Results[]>([])
  const targets = computed(() =>
    profiles.value.flatMap((p) =>
      (roots.value[p.id] || [])
        .filter((n) => n.kind === 'database' && (allDatabases.value || n.children || n.expanded))
        .map((n) => ({ id: p.id, db: n.db })),
    ),
  )
  let revision = 0
  async function fetchPage(r: Results) {
    r.busy = true
    r.error = ''
    try {
      const hits = await run<Hit[]>(r.id, r.db, {
        action: 'findObjects',
        term: term.value.trim(),
        offset: r.hits.length,
      })
      r.more = hits.length > pageSize
      r.hits.push(...hits.slice(0, pageSize))
    } catch (e) {
      r.error = message(e)
    } finally {
      r.busy = false
    }
  }
  // An old search can only mutate its own detached result pages.
  watch([term, targets, () => w.revision], (_, __, cleanup) => {
    const generation = ++revision
    results.value = []
    if (!term.value.trim()) {
      allDatabases.value = false
      return
    }
    results.value = targets.value.map((t) => ({ ...t, hits: [], busy: true, more: false }))
    const queue = [...results.value]
    const worker = async () => {
      while (generation === revision && queue.length) await fetchPage(queue.shift()!)
    }
    const timer = setTimeout(() => {
      void worker()
      void worker()
    }, 260)
    cleanup(() => {
      clearTimeout(timer)
      revision++
    })
  })
  const matched = computed(() => {
    const q = term.value.trim().toLowerCase()
    const map = new Map<string, Node[]>()
    if (q)
      for (const p of profiles.value) {
        const hits = results.value.filter((r) => r.id === p.id).flatMap((r) => hitNodes(p, r.db, r.hits, q))
        map.set(p.id, combine(roots.value[p.id] || [], hits, q))
      }
    return map
  })
  function searchNodes(p: Profile, query: string) {
    return query ? (matched.value.get(p.id) ?? []) : (roots.value[p.id] ?? [])
  }
  return { allDatabases, results, fetchPage, searchNodes }
}
