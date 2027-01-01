<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import {
  RefreshCw,
  ChevronsLeft,
  Search,
  X,
  ChevronRight,
  Database,
  Table2,
  Eye,
  KeyRound,
  Columns2,
  FolderClosed,
  FolderOpen,
  Ellipsis,
  Plus,
  Unplug,
  LoaderCircle,
  Plug,
  Trash2,
  SquarePen,
  FilePlus2,
  FolderPlus,
  Import,
  Pin,
  Copy,
  ShieldCheck,
  LockKeyhole,
  FileCode2,
  ListFilter,
  LocateFixed,
  Network,
  Workflow,
  RefreshCcw,
  FileText,
  ArrowUpToLine,
  ArrowDownToLine,
  Download,
  Braces,
  ScrollText,
  Layers,
  ListOrdered,
  Sigma,
  Box,
  Clock,
  Zap,
  Users,
  Link2,
  ListTree,
  Blocks,
  Shield,
  FileSearch,
  TriangleAlert,
} from '@lucide/vue'
import {
  w,
  profiles,
  notify,
  open,
  stop,
  choose,
  newQuery,
  remove,
  openAccess,
  openTable,
  openEr,
  closeTabs,
  active,
  reloadDbs,
  defaultDatabase,
  setDefaultTarget,
  recover,
  allGroups,
  copy,
  ask,
  inspectLineage,
  openSnippet,
} from '../work'
import { run, message } from '../api'
import { dragTable } from '../er/drag'
import { diagramNamesChanged, namedKey } from '../er/storage'
import type { Column, Profile } from '../types'
import { useTreeSearch } from '../treeSearch'
import { forgetCatalog } from '../catalog'
import { editableViewSql } from '../sql/format'
import { groupPath, hasProduction, quoted } from '../connections'
import Modal from './Modal.vue'
import ObjectBrowser from './ObjectBrowser.vue'
import ExportObjects from './ExportObjects.vue'
import Engine from './Engine.vue'
import Fold from './Fold.vue'
import TreeNodes from './TreeNodes.vue'
import {
  type Node,
  type Group,
  inlineGroup,
  expandable,
  isRelation,
  expand,
  openNode,
  makeRoots,
  pinned,
  canPin,
  togglePin,
  savedQueries,
  diagramNodes,
} from '../objectTree'
const icons = {
  tables: Table2,
  views: Eye,
  materialized: Layers,
  procedures: ScrollText,
  functions: Braces,
  aggregates: Sigma,
  sequences: ListOrdered,
  types: Box,
  triggers: Zap,
  events: Clock,
  extensions: Blocks,
  eventTriggers: Zap,
  columns: ListTree,
  indexes: KeyRound,
  foreignKeys: Link2,
  constraints: Shield,
  partitions: Layers,
  queries: FileText,
} satisfies Record<Group, unknown>
const tones: Partial<Record<Group, string>> = {
  tables: 'green',
  views: 'violet',
  materialized: 'violet',
  columns: 'green',
  functions: 'amber',
  triggers: 'amber',
  eventTriggers: 'amber',
  sequences: 'green',
  indexes: 'amber',
  aggregates: 'violet',
  constraints: 'amber',
  partitions: 'green',
}
const roots = ref<Record<string, Node[]>>({})
const term = ref('')
const { allDatabases, results, fetchPage, searchNodes } = useTreeSearch(term, roots)
const closed = ref(new Set<string>())
const menu = ref<{ p: Profile; x: number; y: number; n?: Node }>()
const menuEl = ref<HTMLElement>()
const sqlTrigger = ref<HTMLButtonElement>()
const sqlMenu = ref<HTMLElement>()
const sqlOpen = ref(false)
const selectTemplate = { SELECT: Search }
const tableTemplates = { ...selectTemplate, INSERT: Plus, UPDATE: SquarePen, DELETE: Trash2 }
let sqlCloseTimer: number | undefined
const draftGroup = ref<{ path: string; name: string }>()
const manage = ref(''),
  groupName = ref(''),
  onlyOnline = ref(false)
type DragItem = Profile | string // A connection or the full path of a group.
const dragged = ref<DragItem>()
const over = ref<DragItem>()
const moving = ref<Profile>(),
  destination = ref('')
const tree = ref<HTMLElement>()
const exporting = ref<{ p: Profile; n: Node; data: boolean }>()
const details = ref<{ p: Profile; n: Node; text: string }>()
const browser = ref<{ p: Profile; n: Node }>()
function browse(p: Profile, n: Node) {
  browser.value = { p, n }
}
function editStructure(p: Profile, n: Node) {
  if (n.kind !== 'table' || p.readOnly || !w.online.has(p.id)) return
  browser.value = undefined
  openTable(p.id, n.db, { name: n.label, schema: n.schema }, 'structure')
}
function openFromBrowser(n: Node) {
  const p = browser.value!.p
  browser.value = undefined
  click(p, n)
}
function browseScope(p: Profile, n: Node) {
  if (n.kind !== 'group') return browse(p, n)
  const kind = n.parentKind ?? (p.kind === 'postgres' && n.schema ? 'schema' : 'database')
  browse(p, { ...n, kind, label: n.parent || n.schema || n.db })
}
async function editView(p: Profile, n: Node) {
  if (p.readOnly || n.system || n.kind !== 'view') return
  try {
    const ddl = await run<string>(p.id, n.db, {
      action: 'ddl',
      table: { schema: n.schema, name: n.label },
    })
    queryAt(p, n, await editableViewSql(ddl, p.kind))
  } catch (e) {
    notify(message(e), true)
  }
}
async function openSqlMenu(focus = false) {
  clearTimeout(sqlCloseTimer)
  sqlOpen.value = true
  await nextTick()
  const panel = sqlMenu.value
  const anchor = sqlTrigger.value?.getBoundingClientRect()
  if (!panel || !anchor) return
  const left =
    anchor.right + panel.offsetWidth <= innerWidth - 6 ? anchor.right : anchor.left - panel.offsetWidth
  panel.style.left = Math.max(6, left) + 'px'
  panel.style.top = Math.max(6, Math.min(anchor.top - 5, innerHeight - panel.offsetHeight - 6)) + 'px'
  if (focus) panel.querySelector('button')?.focus({ preventScroll: true })
}
function closeSqlMenu() {
  clearTimeout(sqlCloseTimer)
  if (sqlMenu.value?.contains(document.activeElement)) sqlTrigger.value?.focus({ preventScroll: true })
  sqlOpen.value = false
}
function leaveSqlMenu() {
  // Allow a diagonal pointer path from the trigger to the last item.
  sqlCloseTimer = window.setTimeout(closeSqlMenu, 180)
}
function moveInMenu(step: number) {
  const panel = sqlMenu.value?.contains(document.activeElement) ? sqlMenu.value : menuEl.value
  if (!panel) return
  if (panel === menuEl.value) closeSqlMenu()
  const items = Array.from(
    panel.querySelectorAll<HTMLButtonElement>(':scope > button:enabled, :scope > .sql-entry > button'),
  )
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const index =
    current < 0 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length
  items[index]?.focus()
}
function hide() {
  closeSqlMenu()
  menu.value = undefined
}
function outside(event: PointerEvent) {
  if (menu.value && !menuEl.value?.contains(event.target as HTMLElement)) hide()
}
function escape(event: KeyboardEvent) {
  if (event.key === 'Escape' && menu.value) {
    if (sqlOpen.value) closeSqlMenu()
    else hide()
    event.preventDefault()
    event.stopPropagation()
  }
}
onMounted(() => {
  window.addEventListener('click', hide)
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('keydown', escape, true)
  window.addEventListener('blur', hide)
  window.addEventListener('resize', hide)
})
onBeforeUnmount(() => {
  clearTimeout(sqlCloseTimer)
  window.removeEventListener('click', hide)
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('keydown', escape, true)
  window.removeEventListener('blur', hide)
  window.removeEventListener('resize', hide)
})
function context(e: MouseEvent, p: Profile, n?: Node) {
  closeSqlMenu()
  menu.value = {
    p,
    n,
    x: Math.max(4, Math.min(e.clientX, window.innerWidth - 202)),
    y: e.clientY,
  }
  void nextTick(() => {
    if (menu.value && menuEl.value) {
      menu.value.y = Math.max(4, Math.min(e.clientY, window.innerHeight - menuEl.value.offsetHeight - 6))
      menuEl.value.focus({ preventScroll: true })
    }
  })
}
async function build(p: Profile, previous?: Node[]) {
  if (!previous) closed.value.delete(p.id)
  const nodes = makeRoots(p)
  roots.value[p.id] = nodes
  const before = new Map(previous?.map((n) => [n.db, n]))
  for (const n of nodes) {
    if (roots.value[p.id] !== nodes) return
    const prior = before.get(n.db)
    if (n.kind === 'database' && (prior?.expanded ?? n.db === defaultDatabase(p)))
      await openNode(p, n, prior)
  }
}
watch(diagramNamesChanged, () => {
  for (const p of profiles.value) {
    for (const db of roots.value[p.id] ?? []) {
      const folder = db.children?.find((n) => n.kind === 'diagrams')
      if (folder?.children) folder.children = diagramNodes(p, db.db)
    }
  }
})
watch(
  () => w.library,
  () => {
    for (const p of profiles.value)
      for (const db of roots.value[p.id] || []) {
        const group = db.children?.find((n) => n.group === 'queries')
        if (group?.children) group.children = savedQueries(p, db.db)
      }
  },
  { deep: true },
)
watch(
  () => [...w.online],
  (ids) => {
    for (const id of Object.keys(roots.value))
      if (!ids.includes(id)) {
        delete roots.value[id]
        if (browser.value?.p.id === id) browser.value = undefined
        if (exporting.value?.p.id === id) exporting.value = undefined
        if (details.value?.p.id === id) details.value = undefined
        if (typeof w.panel === 'object' && w.panel.profile.id === id) w.panel = ''
        if (menu.value?.p.id === id) hide()
      }
    for (const p of profiles.value) if (ids.includes(p.id) && !roots.value[p.id]) build(p)
  },
  { immediate: true },
)
const refreshing = ref(false)
async function refresh() {
  forgetCatalog()
  refreshing.value = true
  try {
    for (const p of profiles.value)
      if (w.online.has(p.id)) {
        try {
          await reloadDbs(p)
          if (w.online.has(p.id)) await build(p, roots.value[p.id])
        } catch (e) {
          notify(message(e), true)
        }
      }
  } finally {
    refreshing.value = false
  }
}
watch(() => w.revision, refresh)
function toggleDisplay(p: Profile) {
  p.simpleTree = !p.simpleTree
  if (w.online.has(p.id)) void build(p, roots.value[p.id])
}
const items = computed(() =>
  profiles.value
    .map((p) => {
      const query = term.value.trim().toLowerCase(),
        match = [p.name, p.group, p.note, p.host].join(' ').toLowerCase().includes(query)
      return { p, match, nodes: searchNodes(p, match ? '' : query) }
    })
    .filter((i) => (!onlyOnline.value || w.online.has(i.p.id)) && (i.match || i.nodes.length))
    .sort((a, b) => Number(!!b.p.pinned) - Number(!!a.p.pinned)),
)
function onRoot(p: Profile) {
  if (w.lost.has(p.id)) return recover(p)
  if (!w.online.has(p.id)) return open(p)
  choose(p.id, defaultDatabase(p), p.schema)
  if (closed.value.has(p.id)) closed.value.delete(p.id)
  else closed.value.add(p.id)
}
function click(p: Profile, n: Node) {
  if (n.kind === 'diagram') return openEr(p.id, n.db, { name: n.name })
  if (n.kind === 'snippet' && n.snippet) return openSnippet(n.snippet)
  if (n.kind === 'users') return openAccess(p)
  choose(p.id, n.db, n.kind === 'database' && n.db === defaultDatabase(p) ? p.schema : n.schema)
  if (isRelation(n)) openTable(p.id, n.db, { name: n.label, schema: n.schema })
  else if (n.kind === 'object' || n.kind === 'field') void inspect(p, n)
  else void expand(p, n)
}
async function inspect(p: Profile, n: Node) {
  let text = [
    n.ty,
    n.pk && '主键',
    n.column?.nullable === false && '非空',
    n.column?.generated && '自动生成',
    n.column?.default != null && '默认值 ' + n.column.default,
    n.detail,
    n.comment,
  ]
    .filter(Boolean)
    .join('\n')
  const group = n.group
  if (
    group &&
    (group === 'functions' ||
      group === 'procedures' ||
      group === 'events' ||
      (group === 'triggers' && p.kind === 'mysql'))
  ) {
    try {
      text = await run<string>(p.id, n.db, {
        action: 'objectSource',
        group,
        schema: n.schema,
        name: n.name || n.label,
        identity: n.identity,
      })
    } catch (e) {
      text = [text, message(e)].filter(Boolean).join('\n\n')
    }
  }
  if (w.online.has(p.id)) details.value = { p, n, text: text || n.label }
}
function selected(p: Profile, n: Node) {
  const t = active.value
  if (n.kind === 'users') return t?.type === 'access' && t.id === p.id
  if (t?.type === 'er' && !t.table && t.id === p.id && t.db === n.db) {
    if (t.schema) return n.kind === 'schema' && n.schema === t.schema
    return n.kind === 'diagram' && n.name === t.erName
  }
  return (
    t?.id === p.id &&
    t.db === n.db &&
    t.table?.schema === n.schema &&
    t.table?.name === n.label &&
    isRelation(n)
  )
}
function parentGroup(path: string) {
  return path.split('/').slice(0, -1).join('/')
}
function childGroup(parent: string, name: string) {
  return parent ? parent + '/' + name : name
}
function withinGroup(path: string, group: string) {
  return path === group || path.startsWith(group + '/')
}
const sections = computed(() => {
  const paths = ['', ...allGroups.value]
  if (draftGroup.value) {
    const parent = parentGroup(draftGroup.value.path)
    paths.splice(parent ? paths.indexOf(parent) + 1 : paths.length, 0, draftGroup.value.path)
  }
  return paths
    .map((path) => ({
      path,
      indent: Math.max(0, path.split('/').length - 1) * 12,
      hidden: !term.value && !onlyOnline.value && w.folded.some((f) => path.startsWith(f + '/')),
      folded: !term.value && w.folded.includes(path),
      entries: items.value.filter(({ p }) => (p.group || '') === path),
    }))
    .filter(
      (g) =>
        !g.path ||
        (!term.value && !onlyOnline.value) ||
        items.value.some(({ p }) => p.group && withinGroup(p.group, g.path)),
    )
})
function toggle(path: string) {
  if (w.folded.includes(path)) w.folded = w.folded.filter((s) => s !== path)
  else w.folded.push(path)
}
function clearFilters() {
  term.value = ''
  onlyOnline.value = false
}
function unfoldGroup(path: string) {
  w.folded = w.folded.filter((g) => !withinGroup(path, g))
}
async function waitForFolds() {
  const folds = tree.value?.querySelectorAll('.fold-enter-active, .fold-leave-active')
  if (!folds?.length) return
  // Vue applies the transition target on the second frame. Siblings opening
  // above the target row can still move it out of view until the tree settles.
  await new Promise(requestAnimationFrame)
  await new Promise(requestAnimationFrame)
  await Promise.allSettled([...folds].flatMap((el) => el.getAnimations().map((a) => a.finished)))
}
async function createGroup(parent = '') {
  clearFilters()
  if (parent) unfoldGroup(parent)
  const groups = new Set(allGroups.value)
  let name = '新建分组'
  for (let i = 2; groups.has(childGroup(parent, name)); i++) name = '新建分组 ' + i
  draftGroup.value = { path: childGroup(parent, name), name }
  await nextTick()
  const input = tree.value?.querySelector<HTMLInputElement>('.creating input')
  input?.focus()
  input?.select()
  await waitForFolds()
  if (input?.isConnected) input.scrollIntoView({ block: 'center' })
}
function groupKey(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== 'Escape') return
  event.stopPropagation()
  // WebKit can end composition before dispatching the Enter used to select a candidate.
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (event.key === 'Escape') draftGroup.value = undefined
  else (event.currentTarget as HTMLInputElement).blur()
}
async function saveNewGroup() {
  const draft = draftGroup.value
  draftGroup.value = undefined
  if (!draft) return
  const name = groupPath(draft.name)
  if (!name) return
  const path = childGroup(parentGroup(draft.path), name)
  if (!allGroups.value.includes(path)) w.groups.push(path)
  unfoldGroup(path)
  await scrollToGroup(path)
}
async function scrollToGroup(path: string) {
  await nextTick()
  await waitForFolds()
  tree.value?.querySelector(`[data-group="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'center' })
}
function editGroup(path: string) {
  groupName.value = manage.value = path
}
function relocateGroup(before: string, after: string) {
  const replace = (path: string) => (withinGroup(path, before) ? after + path.slice(before.length) : path)
  const parent = parentGroup(before)
  const reparent = parent !== parentGroup(after)
  const groups = new Set<string>()
  const moved: string[] = []
  // Leave the old parent in place, then append the subtree after its new siblings.
  for (const path of [...w.groups, before]) {
    if (reparent && withinGroup(path, before)) {
      if (parent) groups.add(parent)
      moved.push(replace(path))
    } else groups.add(replace(path))
  }
  for (const path of moved) groups.add(path)
  w.groups = [...groups]
  for (const p of w.profiles) if (p.group) p.group = replace(p.group)
  w.folded = w.folded.map(replace)
}
function applyGroup() {
  const after = groupPath(groupName.value)
  if (!after) return
  relocateGroup(manage.value, after)
  manage.value = ''
}
async function dissolve() {
  const name = manage.value
  if (!(await ask('移除分组？', '分组中的连接会被移到未分组。', '移除分组'))) return
  w.groups = w.groups.filter((s) => !withinGroup(s, name))
  for (const p of w.profiles) if (p.group && withinGroup(p.group, name)) p.group = ''
  w.folded = w.folded.filter((s) => !withinGroup(s, name))
  manage.value = ''
}
function move(p: Profile, path: string) {
  if (p.group && !w.groups.includes(p.group)) w.groups.push(p.group)
  path = groupPath(path)
  p.group = path
  unfoldGroup(path)
  moving.value = undefined
}
function chooseGroup(p: Profile) {
  moving.value = p
  destination.value = p.group || ''
}
function beginDrag(item: DragItem, event: DragEvent) {
  dragged.value = item
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', typeof item === 'string' ? item : item.name)
  }
}
function endDrag() {
  dragged.value = over.value = undefined
}
function canDrop(item: DragItem, path: string, anchor?: Profile) {
  if (typeof item === 'string') return !anchor && !withinGroup(path, item) && parentGroup(item) !== path
  return anchor ? anchor !== item : (item.group || '') !== path
}
function dragOver(event: DragEvent, path: string, anchor?: Profile) {
  const item = dragged.value
  const allowed = item && canDrop(item, path, anchor)
  over.value = allowed ? (anchor ?? path) : undefined
  if (event.dataTransfer) event.dataTransfer.dropEffect = allowed ? 'move' : 'none'
  if (allowed) event.preventDefault()
}
function drop(path: string, anchor?: Profile, e?: DragEvent) {
  const item = dragged.value
  endDrag()
  if (!item || !canDrop(item, path, anchor)) return
  if (typeof item === 'string') {
    const after = childGroup(path, item.split('/').at(-1)!)
    if (allGroups.value.includes(after)) return notify('目标位置已有同名分组，请先重命名', true)
    relocateGroup(item, after)
    unfoldGroup(path)
    void scrollToGroup(after)
    return
  }
  const p = item
  move(p, path)
  if (anchor && e) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const after = e.clientY > rect.top + rect.height / 2
    p.pinned = anchor.pinned
    const rest = w.profiles.filter((v) => v !== p)
    rest.splice(rest.indexOf(anchor) + (after ? 1 : 0), 0, p)
    w.profiles = rest
  }
}
function shift(p: Profile, d: number) {
  const peers = w.profiles.filter((v) => !!p.pinned === !!v.pinned && (v.group || '') === (p.group || ''))
  const other = peers[peers.indexOf(p) + d]
  if (!other) return
  const i = w.profiles.indexOf(p),
    j = w.profiles.indexOf(other)
  w.profiles.splice(i, 1)
  w.profiles.splice(j, 0, p)
}
function queryAt(p: Profile, n?: Node, sql = '') {
  const schema = n && n.kind !== 'database' ? n.schema : n && n.db !== defaultDatabase(p) ? '' : p.schema
  newQuery(sql, p.id, n?.db ?? defaultDatabase(p), schema ?? '')
}
function pathOf(p: Profile, n: Node) {
  const q = (s: string) => quoted(p.kind, s)
  return q(n.schema) + '.' + q(n.parent || n.label)
}
function definition(profile: Profile, n: Node) {
  w.panel = { profile, db: n.db, table: { name: n.label, schema: n.schema } }
}
function scanDatabase(p: Profile, n: Node) {
  w.lineageScan = { id: p.id, db: n.db, schema: n.kind === 'schema' ? n.schema : undefined }
  w.module = 'lineage'
}
function showEr(p: Profile, n: Node) {
  openEr(p.id, n.db, { schema: n.schema, table: n.kind === 'table' ? n.label : undefined })
}
async function removeDiagram(p: Profile, n: Node) {
  if (
    !n.name ||
    !(await ask(
      '删除本机 ER 图？',
      '将移除「' + n.name + '」的视图、虚拟关系和注释。数据库结构不受影响。',
      '删除',
      undefined,
      true,
    ))
  )
    return
  try {
    localStorage.removeItem(namedKey(p, n.db, n.name))
    diagramNamesChanged.value++
    await closeTabs(
      w.tabs.filter((t) => t.type === 'er' && t.id === p.id && t.db === n.db && t.erName === n.name),
    )
  } catch (e) {
    notify(message(e), true)
  }
}
async function template(p: Profile, n: Node, action: keyof typeof tableTemplates) {
  const path = pathOf(p, n)
  if (action === 'SELECT') return queryAt(p, n, 'SELECT * FROM ' + path + ' LIMIT 100;')
  try {
    const cols = await run<Column[]>(p.id, n.db, {
      action: 'columns',
      table: { name: n.label, schema: n.schema },
    })
    const q = (c: Column) => quoted(p.kind, c.name)
    const values = cols.filter((c) => !c.generated)
    const keys = cols.filter((c) => c.pk)
    const where = keys.map((c) => q(c) + ' = ?').join(' AND ') || '1 = 0'
    const sql =
      action === 'INSERT'
        ? 'INSERT INTO ' +
          path +
          ' (' +
          values.map(q).join(', ') +
          ')\nVALUES (' +
          values.map(() => '?').join(', ') +
          ');'
        : action === 'UPDATE'
          ? 'UPDATE ' +
            path +
            ' SET ' +
            values
              .filter((c) => !c.pk)
              .map((c) => q(c) + ' = ?')
              .join(', ') +
            '\nWHERE ' +
            where +
            ';'
          : 'DELETE FROM ' + path + ' WHERE ' + where + ';'
    queryAt(p, n, sql)
  } catch (e) {
    notify(message(e), true)
  }
}
async function locate() {
  clearFilters()
  const t = active.value
  if (!t) return
  closed.value.delete(t.id)
  const p = profiles.value.find((p) => p.id === t.id)
  if (p?.group) unfoldGroup(p.group)
  if (p && t.type === 'er' && !t.table) {
    const db = roots.value[p.id]?.find((n) => n.kind === 'database' && n.db === t.db)
    if (db) {
      await openNode(p, db)
      const folder = db.children?.find((n) => n.kind === 'diagrams')
      if (folder && !t.schema) await openNode(p, folder)
    }
  } else if (p && t.table) {
    const db = roots.value[p.id]?.find((n) => n.db === t.db)
    if (db) {
      await openNode(p, db)
      const n =
        p.kind === 'postgres'
          ? db.children?.find((n) => n.kind === 'schema' && n.label === t.table?.schema)
          : db
      if (n) await openNode(p, n)
      for (const folder of n?.children ?? []) {
        if (!['tables', 'views', 'materialized'].includes(folder.group || '')) continue
        const folded = !folder.expanded
        await openNode(p, folder)
        while (folder.more && !folder.error && !folder.children?.some((c) => c.label === t.table?.name))
          await openNode(p, folder, undefined, true)
        if (folder.children?.some((c) => c.label === t.table?.name)) break
        if (folded) folder.expanded = false
      }
    }
  }
  await nextTick()
  const row = tree.value?.querySelector('.selected,.branch.current:not(:has(.selected)) .root')
  await waitForFolds()
  if (active.value === t && row?.isConnected) row.scrollIntoView({ block: 'center' })
}
async function localRefresh(p: Profile, n: Node) {
  forgetCatalog()
  await openNode(p, n, { ...n })
}
function lineage(p: Profile, n: Node, dependencies = false) {
  void inspectLineage(
    { id: p.id, db: n.db, schema: n.schema },
    dependencies
      ? { mode: 'dependencies', object: { schema: n.schema, name: n.label } }
      : { mode: 'upstream', sql: 'SELECT * FROM ' + pathOf(p, n), definitions: n.kind !== 'table' },
  )
}
</script>
<template>
  <aside class="sidebar">
    <div class="bar side-head">
      <strong>连接</strong>
      <span class="grow" />
      <button class="icon" title="导入连接配置" @click="w.importing = true"><Import /></button>
      <button class="icon" title="新建分组" @click="createGroup()"><FolderPlus /></button>
      <button class="icon" title="新建连接" @click="w.connection = {}"><Plus /></button>
      <button class="icon" title="刷新连接树" @click="refresh">
        <RefreshCw :class="{ spin: refreshing }" />
      </button>
      <button class="icon" title="收起连接栏" @click="w.sidebar = false"><ChevronsLeft /></button>
    </div>
    <div class="line tree-tools">
      <div class="search">
        <Search />
        <input v-model="term" type="text" placeholder="搜索连接与对象…" aria-label="搜索连接与对象" />
        <button v-if="term" class="icon" title="清空" @click="term = ''"><X /></button>
      </div>
      <button class="icon" title="定位当前对象" :disabled="!active?.id" @click="locate">
        <LocateFixed />
      </button>
      <button
        class="icon"
        title="仅显示已连接"
        :class="{ on: onlyOnline }"
        @click="onlyOnline = !onlyOnline"
      >
        <ListFilter />
      </button>
    </div>
    <div class="search-scope" v-if="term.trim() && w.online.size">
      <label class="remember">
        <input type="checkbox" v-model="allDatabases" />
        全部可见库
      </label>
      <span class="grow" />
      <LoaderCircle v-if="results.some((r) => r.busy)" class="spin" />
      <small v-else class="sub">{{ results.length }} 个库</small>
    </div>
    <div
      class="tree"
      ref="tree"
      :class="{ 'drop-root': over === '' }"
      @dragover.self="dragOver($event, '')"
      @dragleave="over = undefined"
      @drop.self.prevent="drop('')"
      @dragend="endDrag"
    >
      <Fold v-for="g of sections" :key="g.path" :open="!g.hidden">
        <div
          v-if="draftGroup?.path === g.path"
          class="tree-row group creating"
          :style="{ paddingLeft: 5 + g.indent + 'px' }"
        >
          <ChevronRight class="chev rotated" />
          <FolderOpen class="amber" />
          <input
            v-model="draftGroup.name"
            aria-label="分组名称"
            placeholder="分组名称，用 / 建立子分组"
            @keydown="groupKey"
            @blur="saveNewGroup"
          />
        </div>
        <div
          v-else-if="g.path"
          class="tree-row group"
          :data-group="g.path"
          :aria-expanded="!g.folded"
          draggable="true"
          :class="{ drop: over === g.path }"
          :style="{ paddingLeft: 5 + g.indent + 'px' }"
          @click="toggle(g.path)"
          @contextmenu.prevent="editGroup(g.path)"
          @dragstart="beginDrag(g.path, $event)"
          @dragover.stop="dragOver($event, g.path)"
          @drop.prevent.stop="drop(g.path)"
        >
          <ChevronRight class="chev" :class="{ rotated: !g.folded }" />
          <component :is="g.folded ? FolderClosed : FolderOpen" class="amber" />
          <span class="name" :title="'分组 · ' + g.path">{{ g.path.split('/').at(-1) }}</span>
          <small class="sub">{{ g.entries.length }}</small>
          <span class="group-actions">
            <button class="icon more" title="新建子分组" @click.stop="createGroup(g.path)">
              <FolderPlus />
            </button>
            <button
              class="icon more"
              title="在分组中新建连接"
              @click.stop="w.connection = { group: g.path }"
            >
              <Plus />
            </button>
            <button class="icon more" title="管理分组" @click.stop="editGroup(g.path)"><Ellipsis /></button>
          </span>
        </div>
        <Fold :open="!g.folded">
          <div
            v-for="{ p, nodes } in g.entries"
            :key="p.id"
            class="branch"
            :class="{ current: active?.id === p.id }"
            :style="{ paddingLeft: (g.path ? g.indent + 11 : 0) + 'px' }"
          >
            <div
              class="tree-row root"
              :aria-expanded="w.online.has(p.id) && (!closed.has(p.id) || !!term)"
              :title="
                [p.name, p.note, p.host && p.user + '@' + p.host + ':' + p.port, w.servers[p.id]?.version]
                  .filter(Boolean)
                  .join(' · ')
              "
              draggable="true"
              :class="{ drop: over === p }"
              @dragstart="beginDrag(p, $event)"
              @dragover.stop="dragOver($event, g.path, p)"
              @drop.prevent.stop="drop(g.path, p, $event)"
              @contextmenu.prevent="context($event, p)"
              @click="onRoot(p)"
            >
              <ChevronRight class="chev" :class="{ rotated: w.online.has(p.id) && !closed.has(p.id) }" />
              <Engine :kind="p.kind" />
              <span class="name" :style="{ color: p.color || undefined }">{{ p.name }}</span>
              <LoaderCircle v-if="w.busy.has(p.id)" class="spin" />
              <i v-else-if="w.online.has(p.id)" class="online" title="已连接" />
              <i v-else-if="w.lost.has(p.id)" class="online lost" title="连接中断" />
              <Pin v-if="p.pinned" class="pin" />
              <LockKeyhole v-if="p.readOnly" class="amber" aria-label="只读" />
              <ShieldCheck v-if="hasProduction(p)" class="danger" aria-label="生产保护" />
              <span class="grow" />
              <button class="icon more" :title="p.name + ' 的操作'" @click.stop="context($event, p)">
                <Ellipsis />
              </button>
            </div>
            <Fold :open="!!nodes.length && (!closed.has(p.id) || !!term)">
              <TreeNodes :profile="p" :nodes :depth="1" v-slot="{ node: n, depth, status }">
                <button
                  v-if="status"
                  class="tree-status"
                  :class="{ danger: status === 'error' }"
                  :disabled="status === 'empty'"
                  :style="{ paddingLeft: 16 + depth * 13 + 'px' }"
                  :title="n.error"
                  @click="openNode(p, n, undefined, !!n.more)"
                >
                  <TriangleAlert v-if="status === 'error'" />
                  <small v-if="inlineGroup(p, n)">{{ n.label }}</small>
                  <span class="name">
                    {{
                      status === 'empty'
                        ? '暂无可见对象'
                        : status === 'more'
                          ? '加载更多…'
                          : '重试 · ' + n.error
                    }}
                  </span>
                </button>
                <div
                  v-else
                  class="tree-row"
                  :data-kind="n.kind"
                  :draggable="n.kind === 'table' && active?.type === 'er'"
                  @dragstart="
                    n.kind === 'table' && dragTable($event, p.id, n.db, { schema: n.schema, name: n.label })
                  "
                  :aria-expanded="expandable(n) ? !!n.expanded : undefined"
                  :class="{ selected: selected(p, n) }"
                  :style="{ paddingLeft: 5 + depth * 13 + 'px' }"
                  :title="[n.label, n.ty, n.comment].filter(Boolean).join(' · ')"
                  @contextmenu.prevent="context($event, p, n)"
                  @click="click(p, n)"
                >
                  <LoaderCircle v-if="n.loading" class="chev spin" />
                  <ChevronRight
                    v-else-if="expandable(n)"
                    class="chev"
                    :class="{ rotated: n.expanded }"
                    @click.stop="expand(p, n)"
                  />
                  <span v-else class="chev" />
                  <Database v-if="n.kind === 'database'" class="amber" />
                  <Workflow v-else-if="n.kind === 'diagram' || n.kind === 'diagrams'" class="blue" />
                  <component
                    :is="n.expanded ? FolderOpen : FolderClosed"
                    v-else-if="n.kind === 'schema'"
                    class="blue"
                  />
                  <Users v-else-if="n.kind === 'users'" />
                  <FileText v-else-if="n.kind === 'snippet'" class="blue" />
                  <Eye v-else-if="n.kind === 'view'" class="violet" />
                  <Layers v-else-if="n.kind === 'materializedView'" class="violet" />
                  <Table2 v-else-if="n.kind === 'table'" class="green" />
                  <component v-else-if="n.group" :is="icons[n.group]" :class="tones[n.group] || 'blue'" />
                  <KeyRound v-else-if="n.pk" class="amber" />
                  <Columns2 v-else class="blue" />
                  <span class="name">{{ n.label }}</span>
                  <Pin v-if="pinned(p, n)" class="pin" />
                  <small v-if="n.kind === 'group' && n.children">
                    {{ n.children.length }}{{ n.more ? '+' : '' }}
                  </small>
                  <small class="name sub" v-if="n.comment || n.ty">
                    {{ [n.ty, n.comment].filter(Boolean).join(' · ') }}
                  </small>
                </div>
              </TreeNodes>
            </Fold>
          </div>
        </Fold>
      </Fold>
      <template v-for="r of results" :key="JSON.stringify([r.id, r.db])">
        <button
          v-if="!r.busy && (r.error || r.more)"
          class="tree-status"
          :title="r.error"
          @click="fetchPage(r)"
        >
          <span class="name">{{ r.db }} · {{ r.error ? '检索失败，重试' : '加载更多结果…' }}</span>
        </button>
      </template>
      <div
        v-if="
          draftGroup === undefined &&
          !items.length &&
          !results.some((r) => r.busy) &&
          (!allGroups.length || term || onlyOnline)
        "
        class="tree-empty"
      >
        <span>{{ term || onlyOnline ? '没有匹配的对象' : '暂无连接' }}</span>
        <button v-if="!term" class="link" @click="w.connection = {}">
          <Plus />
          新建连接
        </button>
      </div>
    </div>
    <Teleport to="body">
      <div
        class="menu db-menu"
        ref="menuEl"
        v-if="menu"
        tabindex="-1"
        :style="{ top: menu.y + 'px', left: menu.x + 'px' }"
        @keydown.up.prevent="moveInMenu(-1)"
        @keydown.down.prevent="moveInMenu(1)"
        @keydown.left.prevent="closeSqlMenu"
        @keydown.tab="hide"
        @scroll.self="closeSqlMenu"
        @contextmenu.prevent
      >
        <template v-if="menu.n">
          <button v-if="menu.n.kind === 'diagram'" @click="click(menu.p, menu.n)">
            <Workflow />
            打开 ER 图
          </button>
          <button
            v-if="menu.n.kind === 'diagram' && menu.n.name"
            class="danger"
            @click="removeDiagram(menu.p, menu.n)"
          >
            <Trash2 />
            删除本机 ER 图
          </button>
          <button
            v-if="menu.n.kind !== 'users' && menu.n.kind !== 'diagram'"
            @click="queryAt(menu.p, menu.n)"
          >
            <FilePlus2 />
            新建查询
          </button>
          <button
            v-if="['database', 'schema'].includes(menu.n.kind)"
            @click="setDefaultTarget(menu.p, menu.n.db, menu.n.kind === 'schema' ? menu.n.schema : '')"
          >
            <Pin />
            设为默认{{ menu.n.kind === 'schema' ? '模式' : '数据库' }}
          </button>
          <button
            v-if="['database', 'schema', 'group'].includes(menu.n.kind)"
            @click="browseScope(menu.p, menu.n)"
          >
            <ListTree />
            {{ menu.n.parent ? '预览结构' : '对象浏览器' }}
          </button>
          <button
            v-if="['database', 'schema', 'table'].includes(menu.n.kind) || menu.n.group === 'tables'"
            @click="showEr(menu.p, menu.n)"
          >
            <Workflow />
            查看 ER 图
          </button>
          <button v-if="['database', 'schema'].includes(menu.n.kind)" @click="scanDatabase(menu.p, menu.n)">
            <Network />
            {{ menu.n.kind === 'schema' ? '模式血缘扫描' : '全库血缘扫描' }}
          </button>
          <button v-if="isRelation(menu.n)" @click="exporting = { p: menu.p, n: menu.n, data: true }">
            <Download />
            导出数据
          </button>
          <button
            v-if="isRelation(menu.n) || ['database', 'schema'].includes(menu.n.kind)"
            @click="exporting = { p: menu.p, n: menu.n, data: false }"
          >
            <FileCode2 />
            导出结构
          </button>
          <template v-if="isRelation(menu.n)">
            <button @click="click(menu.p, menu.n)">
              <Table2 />
              打开数据
            </button>
            <button @click="browse(menu.p, menu.n)">
              <ListTree />
              预览结构
            </button>
            <button
              v-if="menu.n.kind === 'table' && !menu.p.readOnly"
              @click="editStructure(menu.p, menu.n)"
            >
              <SquarePen />
              编辑结构
            </button>
            <button
              v-if="menu.n.kind === 'view' && !menu.n.system && !menu.p.readOnly"
              @click="editView(menu.p, menu.n)"
            >
              <SquarePen />
              编辑视图
            </button>
            <button @click="definition(menu.p, menu.n)">
              <FileCode2 />
              查看 DDL
            </button>
            <button @click="lineage(menu.p, menu.n, true)" title="查询可见的上下游视图并解析可读定义">
              <Network />
              查看依赖与影响
            </button>
            <button
              @click="lineage(menu.p, menu.n)"
              title="读取字段和可见视图定义，追踪上游来源，不执行生成的 SQL"
            >
              <Network />
              分析血缘
            </button>
            <hr />
            <div class="sql-entry" @mouseenter="openSqlMenu()" @mouseleave="leaveSqlMenu">
              <button
                ref="sqlTrigger"
                aria-haspopup="menu"
                :aria-expanded="sqlOpen"
                :aria-controls="sqlOpen ? 'sql-templates' : undefined"
                @click.stop="openSqlMenu(true)"
                @keydown.right.prevent="openSqlMenu(true)"
              >
                <FileText />
                生成 SQL
                <ChevronRight class="submenu-arrow" />
              </button>
              <div
                v-if="sqlOpen"
                id="sql-templates"
                ref="sqlMenu"
                class="menu sql-menu"
                role="menu"
                aria-label="生成 SQL"
              >
                <button
                  v-for="(icon, action) in menu.n.kind === 'table' && !menu.p.readOnly
                    ? tableTemplates
                    : selectTemplate"
                  :key="action"
                  role="menuitem"
                  @click="template(menu.p, menu.n!, action)"
                >
                  <component :is="icon" />
                  {{ action }}
                </button>
              </div>
            </div>
          </template>
          <hr />
          <button v-if="canPin(menu.n)" @click="togglePin(menu.p, menu.n)">
            <Pin />
            {{ pinned(menu.p, menu.n) ? '取消置顶' : '置顶对象' }}
          </button>
          <button
            v-if="['field', 'object', 'snippet', 'users'].includes(menu.n.kind)"
            @click="click(menu.p, menu.n)"
          >
            <FileSearch />
            {{ menu.n.kind === 'snippet' ? '打开查询' : '查看详情' }}
          </button>
          <button @click="copy(menu.n.name || menu.n.label)">
            <Copy />
            复制名称
          </button>
          <button v-if="expandable(menu.n)" @click="localRefresh(menu.p, menu.n)">
            <RefreshCw />
            刷新当前节点
          </button>
        </template>
        <template v-else>
          <button v-if="w.online.has(menu.p.id)" @click="queryAt(menu.p)">
            <FilePlus2 />
            新建查询
          </button>
          <button v-if="w.online.has(menu.p.id)" @click="toggleDisplay(menu.p)">
            <ListTree />
            {{ menu.p.simpleTree ? '分组显示对象' : '精简显示对象' }}
          </button>
          <button v-if="w.online.has(menu.p.id) && !menu.p.hideUsers" @click="openAccess(menu.p)">
            <Users />
            用户与权限
          </button>
          <button v-if="w.online.has(menu.p.id) || w.lost.has(menu.p.id)" @click="recover(menu.p)">
            <RefreshCcw />
            重新连接
          </button>
          <button v-if="w.online.has(menu.p.id) || w.lost.has(menu.p.id)" @click="stop(menu.p.id)">
            <Unplug />
            断开连接
          </button>
          <button v-else @click="open(menu.p)">
            <Plug />
            连接
          </button>
          <hr />
          <button @click="w.connection = { profile: menu.p }">
            <SquarePen />
            编辑连接
          </button>
          <button @click="w.connection = { profile: menu.p, copy: true }">
            <Copy />
            复制连接
          </button>
          <button @click="menu.p.pinned = !menu.p.pinned">
            <Pin />
            {{ menu.p.pinned ? '取消置顶' : '置顶' }}
          </button>
          <button @click="chooseGroup(menu.p)">
            <FolderOpen />
            移动到分组
          </button>
          <button @click="shift(menu.p, -1)">
            <ArrowUpToLine />
            上移
          </button>
          <button @click="shift(menu.p, 1)">
            <ArrowDownToLine />
            下移
          </button>
          <hr />
          <button class="danger" @click="remove(menu.p)">
            <Trash2 />
            删除连接
          </button>
        </template>
      </div>
    </Teleport>
    <Modal v-if="manage" title="管理分组" @close="manage = ''">
      <form @submit.prevent="applyGroup">
        <input
          autofocus
          v-model="groupName"
          aria-label="分组名称"
          placeholder="分组名称，用 / 建立子分组"
        />
        <footer>
          <button type="button" class="btn danger" @click="dissolve">移除分组</button>
          <span class="grow" />
          <button type="button" class="btn" @click="manage = ''">取消</button>
          <button class="btn primary" :disabled="!groupName.trim()">保存</button>
        </footer>
      </form>
    </Modal>
    <Modal v-if="moving" title="移动到分组" @close="moving = undefined">
      <input v-model.trim="destination" aria-label="目标分组" list="moveGroups" placeholder="未分组" />
      <datalist id="moveGroups">
        <option v-for="group of allGroups" :key="group">{{ group }}</option>
      </datalist>
      <footer>
        <button class="btn" @click="moving = undefined">取消</button>
        <button class="btn primary" @click="move(moving, destination)">移动</button>
      </footer>
    </Modal>
    <ExportObjects
      v-if="exporting && w.online.has(exporting.p.id)"
      :profile="exporting.p"
      :node="exporting.n"
      :data="exporting.data"
      @close="exporting = undefined"
    />
    <ObjectBrowser
      v-if="browser && w.online.has(browser.p.id)"
      :profile="browser.p"
      :node="browser.n"
      @edit="editStructure(browser.p, browser.n)"
      @open="openFromBrowser"
      @close="browser = undefined"
    />
    <Modal v-if="details" :title="details.n.label" :width="690" @close="details = undefined">
      <div class="sub">
        {{
          [
            details.p.name,
            details.n.db,
            details.n.schema !== details.n.db && details.n.schema,
            details.n.parent,
          ]
            .filter(Boolean)
            .join(' / ')
        }}
      </div>
      <pre class="preview">{{ details.text }}</pre>
      <footer>
        <button class="btn" @click="copy(details.text)">
          <Copy />
          复制
        </button>
        <button class="btn primary" @click="details = undefined">关闭</button>
      </footer>
    </Modal>
  </aside>
</template>
<style scoped>
.search-scope {
  display: flex;
  align-items: center;
  padding: 2px 9px 7px;
  font-size: 12px;
}
.search-scope svg {
  width: 13px;
  height: 13px;
}
.tree-status {
  width: 100%;
  height: 26px;
  color: var(--sub);
  font-size: 12px;
  justify-content: flex-start;
}
.tree-status.danger {
  color: var(--red);
}
.tree-status:disabled {
  opacity: 1;
  cursor: default;
}
.tree-row[data-kind] > span.name {
  flex: none;
  max-width: calc(100% - 60px);
}
.tree-row[data-kind] > small.name {
  flex: 0 1 auto;
}
.tree-row[data-kind='field'] .chev,
.tree-row[data-kind='object'] .chev {
  width: 6px;
}
.tree-row .pin {
  width: 12px;
}
.tree-tools {
  padding: 5px 6px;
  gap: 4px;
}
.tree-tools .search {
  flex: 1;
  margin: 0;
  min-width: 0;
}
.tree-tools button {
  border: 1px solid var(--line);
  color: var(--sub);
  width: 24px;
  height: 25px;
}
.tree-tools button.on {
  color: var(--blue);
}
.tree-tools svg {
  width: 14px;
}
.tree-row.group {
  position: relative;
  font-weight: 600;
}
.group-actions {
  display: flex;
  margin-left: auto;
}
.group:not(:hover, :focus-within) .group-actions {
  position: absolute;
  right: 6px;
}
.group:focus-within .more {
  opacity: 1;
}
.tree-row.creating {
  cursor: default;
}
.creating input {
  height: 22px;
  padding: 0 4px;
  border-radius: 4px;
}
.tree.drop-root {
  box-shadow: inset 0 0 0 1px var(--blue);
}
.tree-row.drop {
  background: var(--select);
  outline: 1px solid var(--blue);
  outline-offset: -1px;
}
.root .pin,
.root svg.amber,
.root svg.danger {
  width: 12px;
}
.lost {
  background: var(--red);
}
.db-menu {
  width: 192px;
  outline: none;
  max-height: calc(100vh - 12px);
  overflow: auto;
}
.db-menu button {
  height: 28px;
  font-size: 12px;
}
.db-menu svg {
  width: 14px;
}
.sql-entry > button[aria-expanded='true'] {
  background: var(--active);
}
.submenu-arrow {
  margin-left: auto;
  color: var(--sub);
}
.sql-menu {
  width: 132px;
  max-height: calc(100vh - 12px);
  overflow: auto;
}
</style>
