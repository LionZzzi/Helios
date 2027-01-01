import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { message, run } from '../api'
import { notify, openEr, profileFor, w } from '../work'
import type { Tab } from '../types'
import {
  diagram,
  neighbors,
  tableId,
  type Catalog,
  type Entity,
  type Relation,
  type Virtual,
} from './model'
import type { Mode, Point } from './layout'
import { diagramKey, diagramNamesChanged, empty, namedKey, readDiagram, type LocalDiagram } from './storage'

export function useDiagram(tab: Tab) {
  const profile = computed(() => profileFor(tab.id))
  const active = computed(() => w.module === 'database' && w.current === tab.key)
  const target = computed(() =>
    profile.value && w.online.has(tab.id) && w.databases[tab.id]?.includes(tab.db)
      ? diagramKey(profile.value, tab)
      : '',
  )
  const loading = ref(false)
  const error = ref('')
  const catalog = shallowRef<Catalog>()
  const local = shallowRef(empty())
  const virtual = computed(() => local.value.links)
  const graph = computed(() =>
    diagram(catalog.value ?? { columns: [], keys: [], foreignKeys: [] }, virtual.value),
  )
  const tables = computed(() => [...graph.value.tables.values()])
  const schemas = computed(() => [...new Set(tables.value.map((t) => t.schema))])
  const schema = ref('')
  const scope = computed(() => tables.value.filter((t) => !schema.value || t.schema === schema.value))
  const shown = shallowRef<Set<string> | null>(null)
  const cards = computed(() => scope.value.filter((t) => !shown.value || shown.value.has(t.id)))
  const visible = computed(() => new Set(cards.value.map((t) => t.id)))
  const links = computed(() =>
    graph.value.relations.filter((r) => visible.value.has(r.from.id) && visible.value.has(r.to.id)),
  )
  const mode = ref<Mode>('all')
  const positions = shallowRef<Record<string, Point>>({})
  const selection = ref('')
  const field = ref('')
  const relation = ref('')
  const table = computed(() => graph.value.tables.get(selection.value))
  const selected = computed(() => graph.value.relations.find((r) => r.id === relation.value))
  const focus = ref('')
  const depth = ref(1)

  function pick(t?: Entity, column = '') {
    selection.value = t?.id ?? ''
    field.value = column
    relation.value = ''
  }
  function inspect(r: Relation) {
    if (!visible.value.has(r.from.id) || !visible.value.has(r.to.id)) {
      show(new Set([...visible.value, r.from.id, r.to.id]), '')
    }
    pick(r.from)
    relation.value = r.id
  }
  function show(ids: Set<string> | null, namespace = schema.value) {
    focus.value = ''
    schema.value = namespace
    shown.value = ids
    if (!visible.value.has(selection.value)) pick()
    else if (!links.value.some((r) => r.id === relation.value)) relation.value = ''
  }
  function around(t: Entity, levels = 1) {
    show(neighbors(t, levels), '')
    positions.value = {}
    focus.value = t.id
    depth.value = levels
    pick(t)
  }
  function toggle(t: Entity) {
    const ids = new Set(visible.value)
    if (ids.has(t.id)) ids.delete(t.id)
    else ids.add(t.id)
    show(ids)
  }
  function setMode(value: Mode) {
    if (mode.value === value) return
    positions.value = {}
    mode.value = value
  }
  function persist(data: LocalDiagram) {
    if (!target.value) return false
    try {
      localStorage.setItem(target.value, JSON.stringify(data))
      local.value = data
      return true
    } catch {
      notify('本机存储不可用，ER 图未保存', true)
      return false
    }
  }
  function annotate(t: Entity, text: string) {
    const notes = { ...local.value.notes }
    if (text.trim()) notes[t.id] = text.trim()
    else delete notes[t.id]
    persist({ ...local.value, notes })
  }
  function snapshot() {
    return {
      shown: shown.value ? [...shown.value] : null,
      schema: schema.value,
      mode: mode.value,
      positions: positions.value,
    }
  }
  function save() {
    if (persist({ ...local.value, view: snapshot() })) notify('已在本机保存当前 ER 视图')
  }
  function saveAs(name: string) {
    const p = profile.value
    if (!target.value || !p) return '原连接或数据库已不可用。'
    if (!name || name === '全库关系图') return '请输入其他名称。'
    try {
      const key = namedKey(p, tab.db, name)
      if (localStorage.getItem(key) !== null) return '当前库已有同名 ER 图，请更换名称。'
      localStorage.setItem(key, JSON.stringify({ ...local.value, view: snapshot() }))
      diagramNamesChanged.value++
      openEr(tab.id, tab.db, { name })
      return ''
    } catch (e) {
      return '未能保存 ER 图。' + message(e)
    }
  }
  function restore() {
    const view = local.value.view
    if (!view) return
    pick()
    show(view.shown ? new Set(view.shown) : null, view.schema)
    mode.value = view.mode
    positions.value = view.positions
  }
  function forgetView() {
    if (persist({ ...local.value, view: undefined })) notify('已移除本机保存的视图，保留虚拟关系和注释')
  }
  function add(link: Virtual) {
    if (!persist({ ...local.value, links: [...local.value.links, link] })) return false
    const next = graph.value.relations.find((r) => r.virtual && r.pairs === link.pairs)
    if (next) inspect(next)
    return true
  }
  function remove(pairs: Virtual['pairs']) {
    if (!persist({ ...local.value, links: local.value.links.filter((link) => link.pairs !== pairs) }))
      return
    relation.value = ''
  }

  // A late response must never populate a different connection, even if the
  // user has switched away and back to the same database in the meantime.
  let version = 0
  let revision = 0
  let refreshNumber = 0
  function reset() {
    version++
    loading.value = false
    catalog.value = undefined
    local.value = empty()
    error.value = ''
    pick()
    show(null, '')
    positions.value = {}
    mode.value = 'all'
  }
  async function load() {
    if (!target.value) return
    const current = ++version
    revision = w.revision
    refreshNumber = tab.refresh
    loading.value = true
    error.value = ''
    try {
      const result = await run<Catalog>(tab.id, tab.db, { action: 'erDiagram' })
      if (current !== version) return
      const refresh = !!catalog.value
      if (!refresh) {
        if (tab.erName && !localStorage.getItem(target.value))
          throw Error('当前连接下找不到已保存的 ER 图。')
        local.value = readDiagram(target.value)
      }
      catalog.value = result
      if (refresh) {
        if (focus.value) {
          const root = graph.value.tables.get(focus.value)
          if (root) shown.value = neighbors(root, depth.value)
          else show(null)
        }
        if (
          !table.value ||
          !visible.value.has(selection.value) ||
          (field.value && !table.value.fields.has(field.value))
        )
          pick()
        if (!selected.value || !links.value.includes(selected.value)) relation.value = ''
        return
      }
      if (local.value.view) return restore()
      if (tab.table) {
        const t = graph.value.tables.get(tableId(tab.table.schema, tab.table.name))
        if (t) return around(t)
        error.value = '所选表已不存在或没有可读字段。'
      }
      schema.value = tab.schema ?? ''
      if (scope.value.length > 20) {
        const root = scope.value.reduce((a, b) => (a.relations.length >= b.relations.length ? a : b))
        if (root.relations.length && !schema.value) around(root)
        else show(new Set(scope.value.slice(0, 12).map((t) => t.id)))
        mode.value = 'keys'
      }
    } catch (e) {
      if (current === version) error.value = message(e) + (catalog.value ? '，仍显示上次结果。' : '')
    } finally {
      if (current === version) loading.value = false
    }
  }
  // Only load a restored tab once its own connection is online and the tab
  // is visible. Background tabs keep their own viewport, filters and selection.
  watch(target, reset, { flush: 'sync' })
  watch(
    [target, active, () => tab.refresh, () => w.revision],
    () => {
      if (!active.value || !target.value) return
      if (
        revision !== w.revision ||
        refreshNumber !== tab.refresh ||
        (!catalog.value && !loading.value && !error.value)
      )
        void load()
    },
    { immediate: true },
  )
  onBeforeUnmount(() => {
    version++
  })
  return {
    active,
    profile,
    target,
    load,
    loading,
    error,
    catalog,
    graph,
    local,
    tables,
    schemas,
    schema,
    scope,
    cards,
    links,
    visible,
    mode,
    setMode,
    positions,
    selection,
    table,
    field,
    selected,
    focus,
    depth,
    pick,
    inspect,
    show,
    around,
    toggle,
    annotate,
    add,
    remove,
    save,
    saveAs,
    restore,
    forgetView,
  }
}
