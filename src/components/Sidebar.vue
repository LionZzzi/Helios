<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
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
  RefreshCcw,
  FileText,
  ArrowUpToLine,
  ArrowDownToLine,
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
  openTable,
  active,
  reloadDbs,
  defaultDatabase,
  setDefaultTarget,
  recover,
  allGroups,
  copy,
  ask,
  inspectLineage,
} from '../work'
import { run, message } from '../api'
import { demoId, type Column, type Profile } from '../types'
import { catalog, forgetCatalog } from '../catalog'
import { groupPath, hasProduction, quoted } from '../connections'
import Modal from './Modal.vue'
import Engine from './Engine.vue'
type Node = {
  label: string
  kind: 'database' | 'schema' | 'tables' | 'views' | 'table' | 'view' | 'field'
  db: string
  schema: string
  pk?: boolean
  ty?: string
  comment?: string
  parent?: string
  children?: Node[]
  fields?: Node[]
  loading?: boolean
  expanded?: boolean
}
const roots = ref<Record<string, Node[]>>({})
const term = ref('')
const closed = ref(new Set<string>())
const menu = ref<{ p: Profile; x: number; y: number; n?: Node }>()
const groupsDialog = ref(false),
  manage = ref(''),
  groupName = ref(''),
  onlyOnline = ref(false)
const ddl = ref(''),
  dragged = ref(''),
  over = ref('')
const moving = ref<Profile>(),
  destination = ref('')
const tree = ref<HTMLElement>()
function hide() {
  menu.value = undefined
}
onMounted(() => window.addEventListener('click', hide))
onBeforeUnmount(() => window.removeEventListener('click', hide))
function context(e: MouseEvent, p: Profile, n?: Node) {
  menu.value = {
    p,
    n,
    x: Math.max(4, Math.min(e.clientX, window.innerWidth - 202)),
    y: Math.max(4, Math.min(e.clientY, window.innerHeight - (n ? 320 : 420))),
  }
}
async function expand(p: Profile, node: Node) {
  if (node.kind === 'field' || node.loading) return
  if (node.children) {
    node.expanded = !node.expanded
    return
  }
  const { db, schema } = node
  node.loading = true
  try {
    if (node.kind === 'database' && p.kind === 'postgres') {
      const schemas = await run<string[][]>(p.id, db, { action: 'schemas' })
      node.children = schemas.map(([label]) => ({ kind: 'schema', label, db, schema: label }))
    } else if (node.kind === 'database' || node.kind === 'schema') {
      const objects = await run<string[][]>(p.id, db, { action: 'objects', schema })
      node.children = ([false, true] as const).map((view) => ({
        label: view ? '视图' : '表',
        kind: view ? 'views' : 'tables',
        db,
        schema,
        expanded: !view,
        children: objects
          .filter((o) => (o[1] === 'VIEW') === view)
          .map((o) => ({ label: o[0], kind: view ? 'view' : 'table', schema, db })),
      }))
      if (!objects.length) return
      const snapshot = node.children
      void catalog(p, db, schema)
        .then((data) => {
          if (node.children !== snapshot) return
          const tables = new Map(node.children?.flatMap((g) => g.children ?? []).map((t) => [t.label, t]))
          for (const [name, field, ty, comment, description] of data) {
            const t = tables.get(name)
            if (t) {
              if (description) t.comment = description
              ;(t.fields ??= []).push({
                label: field,
                kind: 'field',
                schema,
                db,
                ty,
                comment: comment ?? '',
                parent: name,
              })
            }
          }
        })
        .catch(() => {})
    } else {
      const cols = await run<Column[]>(p.id, db, { action: 'columns', table: { schema, name: node.label } })
      node.children = cols.map((c) => ({
        label: c.name,
        kind: 'field',
        db,
        schema,
        pk: c.pk,
        ty: c.ty,
        comment: c.comment,
        parent: node.label,
      }))
    }
    node.expanded = true
  } catch (e) {
    notify(message(e), true)
  } finally {
    node.loading = false
  }
}
function build(p: Profile) {
  closed.value.delete(p.id)
  roots.value[p.id] = (w.databases[p.id] ?? []).map((db) => ({
    db,
    schema: p.id === demoId ? 'main' : db,
    kind: 'database',
    label: db,
  }))
  const preferred = roots.value[p.id].find((n) => n.db === defaultDatabase(p))
  if (preferred)
    void expand(p, preferred).then(() => {
      const preferredSchema = preferred.children?.find((n) => n.kind === 'schema' && n.label === p.schema)
      if (preferredSchema && !preferredSchema.expanded) void expand(p, preferredSchema)
    })
}
watch(
  () => [...w.online],
  (ids) => {
    for (const id of Object.keys(roots.value)) if (!ids.includes(id)) delete roots.value[id]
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
        await reloadDbs(p)
        build(p)
      }
  } catch (e) {
    notify(message(e), true)
  } finally {
    refreshing.value = false
  }
}
watch(() => w.revision, refresh)
function flat(nodes: Node[], query: string, depth = 1): { node: Node; depth: number }[] {
  return nodes.flatMap((node) => {
    const match = [node.label, node.comment].join(' ').toLowerCase().includes(query)
    const children =
      node.children && (query || node.expanded)
        ? flat(node.children, match ? '' : query, depth + 1)
        : query && !match && node.fields
          ? flat(node.fields, query, depth + 1)
          : []
    return match || children.length ? [{ node, depth }, ...children] : []
  })
}
const items = computed(() =>
  profiles.value
    .map((p) => {
      const query = term.value.trim().toLowerCase(),
        match = [p.name, p.group, p.note, p.host].join(' ').toLowerCase().includes(query)
      return { p, match, rows: flat(roots.value[p.id] ?? [], match ? '' : query) }
    })
    .filter((i) => (!onlyOnline.value || w.online.has(i.p.id)) && (i.match || i.rows.length))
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
  choose(p.id, n.db, n.kind === 'database' ? p.schema : n.schema)
  if (n.kind === 'table' || n.kind === 'view') openTable(p.id, n.db, { name: n.label, schema: n.schema })
  else void expand(p, n)
}
function selected(p: Profile, n: Node) {
  const t = active.value
  return (
    t?.id === p.id &&
    t.db === n.db &&
    t.table?.schema === n.schema &&
    t.table?.name === n.label &&
    (n.kind === 'table' || n.kind === 'view')
  )
}
const sections = computed(() => {
  const paths = ['', ...allGroups.value]
  return paths
    .map((path) => ({
      path,
      indent: Math.max(0, path.split('/').length - 1) * 12,
      folded: !term.value && w.folded.includes(path),
      entries: items.value.filter(({ p }) => (p.group || '') === path),
    }))
    .filter(
      (g) =>
        !g.path ||
        (!term.value && !onlyOnline.value
          ? !w.folded.some((f) => g.path.startsWith(f + '/'))
          : items.value.some(({ p }) => p.group === g.path || p.group?.startsWith(g.path + '/'))),
    )
})
function toggle(path: string) {
  if (w.folded.includes(path)) w.folded = w.folded.filter((s) => s !== path)
  else w.folded.push(path)
}
function editGroup(path = '') {
  groupName.value = manage.value = path
  groupsDialog.value = true
}
function applyGroup() {
  const before = manage.value,
    after = groupPath(groupName.value)
  if (!after) return
  const replace = (v: string) =>
    before && (v === before || v.startsWith(before + '/')) ? after + v.slice(before.length) : v
  w.groups = [...new Set([...w.groups.map(replace), after])]
  for (const p of w.profiles) if (p.group) p.group = replace(p.group)
  w.folded = w.folded.map(replace)
  groupsDialog.value = false
}
async function dissolve() {
  const name = manage.value
  if (!(await ask('移除分组？', '分组中的连接会被移到未分组。', '移除分组'))) return
  const within = (s: string) => s === name || s.startsWith(name + '/')
  w.groups = w.groups.filter((s) => !within(s))
  for (const p of w.profiles) if (p.group && within(p.group)) p.group = ''
  w.folded = w.folded.filter((s) => !within(s))
  groupsDialog.value = false
}
function move(p: Profile, path: string) {
  if (p.group && !w.groups.includes(p.group)) w.groups.push(p.group)
  path = groupPath(path)
  p.group = path
  w.folded = w.folded.filter((g) => g !== path && !path.startsWith(g + '/'))
  moving.value = undefined
}
function beginDrag(p: Profile, e: DragEvent) {
  dragged.value = p.id
  e.dataTransfer?.setData('text/plain', p.name)
}
function chooseGroup(p: Profile) {
  moving.value = p
  destination.value = p.group || ''
}
function drop(path: string, anchor?: Profile, e?: DragEvent) {
  const p = w.profiles.find((v) => v.id === dragged.value)
  dragged.value = over.value = ''
  if (!p || anchor === p) return
  move(p, path)
  if (anchor && anchor.id !== demoId && e) {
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
  const schema = n && n.kind !== 'database' ? n.schema : p.schema
  newQuery(sql, p.id, n?.db ?? defaultDatabase(p), false, schema ?? '')
}
function pathOf(p: Profile, n: Node) {
  const q = (s: string) => quoted(p.id === demoId ? 'postgres' : p.kind, s)
  return q(n.schema) + '.' + q(n.parent || n.label)
}
async function definition(p: Profile, n: Node) {
  try {
    ddl.value = await run<string>(p.id, n.db, { action: 'ddl', table: { name: n.label, schema: n.schema } })
  } catch (e) {
    notify(message(e), true)
  }
}
async function template(p: Profile, n: Node, action: string) {
  const path = pathOf(p, n)
  if (action === 'SELECT') return queryAt(p, n, 'SELECT * FROM ' + path + ' LIMIT 100;')
  try {
    const cols = await run<Column[]>(p.id, n.db, {
      action: 'columns',
      table: { name: n.label, schema: n.schema },
    })
    const q = (c: Column) => quoted(p.id === demoId ? 'postgres' : p.kind, c.name)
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
  term.value = ''
  onlyOnline.value = false
  const t = active.value
  if (!t) return
  closed.value.delete(t.id)
  const p = profiles.value.find((p) => p.id === t.id)
  w.folded = w.folded.filter((g) => !p?.group || !(p.group === g || p.group.startsWith(g + '/')))
  if (p && t.table) {
    const db = roots.value[p.id]?.find((n) => n.db === t.db)
    if (db) {
      if (!db.expanded) await expand(p, db)
      const n = p.kind === 'postgres' ? db.children?.find((n) => n.label === t.table?.schema) : db
      if (n && !n.expanded) await expand(p, n)
      const folder = n?.children?.find((n) => n.children?.some((c) => c.label === t.table?.name))
      if (folder) folder.expanded = true
    }
  }
  setTimeout(() =>
    tree.value
      ?.querySelector('.selected,.branch.current:not(:has(.selected)) .root')
      ?.scrollIntoView({ block: 'center' }),
  )
}
async function localRefresh(p: Profile, n: Node) {
  forgetCatalog()
  n.children = undefined
  n.fields = undefined
  await expand(p, n)
}
function lineage(p: Profile, n: Node, dependencies = false) {
  const sql = dependencies ? '' : 'SELECT * FROM ' + pathOf(p, n)
  void inspectLineage(
    {
      key: '',
      id: p.id,
      db: n.db,
      schema: n.schema,
      title: n.label,
      sql,
      type: 'query',
      refresh: 0,
      dirty: false,
      busy: false,
    },
    sql,
    dependencies ? { schema: n.schema, name: n.label } : undefined,
  )
}
</script>
<template>
  <aside class="sidebar">
    <div class="bar side-head">
      <strong>连接</strong>
      <span class="grow" />
      <button class="icon" title="导入连接配置" @click="w.importing = true"><Import /></button>
      <button class="icon" title="新建分组" @click="editGroup()"><FolderPlus /></button>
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
    <div class="tree" ref="tree" @dragover.prevent @drop.prevent="drop('')">
      <template v-for="g of sections" :key="g.path">
        <div
          v-if="g.path"
          class="tree-row group"
          :class="{ drop: over === 'g' + g.path }"
          :style="{ paddingLeft: 5 + g.indent + 'px' }"
          @click="toggle(g.path)"
          @contextmenu.prevent="editGroup(g.path)"
          @dragover.prevent.stop="over = 'g' + g.path"
          @drop.prevent.stop="drop(g.path)"
        >
          <ChevronRight class="chev" :class="{ rotated: !g.folded }" />
          <component :is="g.folded ? FolderClosed : FolderOpen" class="amber" />
          <span class="name">{{ g.path.split('/').at(-1) }}</span>
          <small class="sub">{{ g.entries.length }}</small>
          <span class="grow" />
          <button class="icon more" title="在分组中新建连接" @click.stop="w.connection = { group: g.path }">
            <Plus />
          </button>
          <button class="icon more" title="管理分组" @click.stop="editGroup(g.path)"><Ellipsis /></button>
        </div>
        <template v-if="!g.folded">
          <div
            v-for="{ p, rows } in g.entries"
            :key="p.id"
            class="branch"
            :class="{ current: active?.id === p.id }"
            :style="{ paddingLeft: (g.path ? g.indent + 11 : 0) + 'px' }"
          >
            <div
              class="tree-row root"
              :title="
                [p.name, p.note, p.host && p.user + '@' + p.host + ':' + p.port, w.servers[p.id]?.version]
                  .filter(Boolean)
                  .join(' · ')
              "
              :draggable="p.id !== demoId"
              :class="{ drop: over === p.id }"
              @dragstart="beginDrag(p, $event)"
              @dragend="over = dragged = ''"
              @dragover.prevent.stop="over = p.id"
              @drop.prevent.stop="drop(g.path, p, $event)"
              @contextmenu.prevent="context($event, p)"
              @click="onRoot(p)"
            >
              <ChevronRight class="chev" :class="{ rotated: w.online.has(p.id) && !closed.has(p.id) }" />
              <Engine :kind="p.id === demoId ? demoId : p.kind" />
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
            <template v-if="!closed.has(p.id) || term">
              <div
                v-for="({ node: n, depth }, i) in rows"
                :key="i"
                class="tree-row"
                :class="{ selected: selected(p, n) }"
                :style="{ paddingLeft: 5 + depth * 16 + 'px' }"
                :title="[n.label, n.ty, n.comment].filter(Boolean).join(' · ')"
                @contextmenu.prevent="context($event, p, n)"
                @click="click(p, n)"
              >
                <LoaderCircle v-if="n.loading" class="chev spin" />
                <ChevronRight
                  v-else-if="n.kind !== 'field'"
                  class="chev"
                  :class="{ rotated: n.expanded }"
                  @click.stop="expand(p, n)"
                />
                <span v-else class="chev" />
                <Database v-if="n.kind === 'database'" class="amber" />
                <component
                  :is="n.expanded ? FolderOpen : FolderClosed"
                  v-else-if="n.kind === 'schema'"
                  class="blue"
                />
                <Eye v-else-if="n.kind === 'view' || n.kind === 'views'" class="violet" />
                <Table2 v-else-if="n.kind === 'tables' || n.kind === 'table'" class="green" />
                <KeyRound v-else-if="n.pk" class="amber" />
                <Columns2 v-else class="blue" />
                <span class="name">{{ n.label }}</span>
                <small v-if="n.kind === 'tables' || n.kind === 'views'">{{ n.children?.length }}</small>
                <small class="name sub" v-if="n.comment">{{ n.comment }}</small>
                <small v-if="n.ty" class="name sub">{{ n.ty }}</small>
              </div>
            </template>
          </div>
        </template>
      </template>
      <div v-if="!items.length && (!allGroups.length || term || onlyOnline)" class="tree-empty">
        <span>{{ term || onlyOnline ? '没有匹配的对象' : '暂无连接' }}</span>
        <button v-if="!term" class="link" @click="w.connection = {}">
          <Plus />
          新建连接
        </button>
      </div>
    </div>
    <div class="side-bottom" v-if="w.online.has(demoId)">
      <span class="grow">SQLite · 内存演示</span>
      <button title="退出演示" @click="stop(demoId)">
        <Unplug />
        退出
      </button>
    </div>
    <Teleport to="body">
      <div class="menu db-menu" v-if="menu" :style="{ top: menu.y + 'px', left: menu.x + 'px' }">
        <template v-if="menu.n">
          <button @click="queryAt(menu.p, menu.n)">
            <FilePlus2 />
            新建查询
          </button>
          <button
            v-if="menu.p.id !== demoId && ['database', 'schema'].includes(menu.n.kind)"
            @click="setDefaultTarget(menu.p, menu.n.db, menu.n.kind === 'schema' ? menu.n.schema : '')"
          >
            <Pin />
            设为默认{{ menu.n.kind === 'schema' ? '模式' : '数据库' }}
          </button>
          <template v-if="['table', 'view'].includes(menu.n.kind)">
            <button @click="click(menu.p, menu.n)">
              <Table2 />
              打开数据
            </button>
            <button @click="definition(menu.p, menu.n)">
              <FileCode2 />
              查看 DDL
            </button>
            <button @click="lineage(menu.p, menu.n, true)" title="查询可见的上下游视图并解析可读定义">
              <Network />
              查看依赖与影响
            </button>
            <button @click="lineage(menu.p, menu.n)" title="生成 SELECT * 并在本地分析">
              <Network />
              分析血缘
            </button>
            <hr />
            <button
              v-for="action of menu.n.kind === 'view' || menu.p.readOnly
                ? ['SELECT']
                : ['SELECT', 'INSERT', 'UPDATE', 'DELETE']"
              :key="action"
              @click="template(menu.p, menu.n!, action)"
            >
              <FileText />
              生成 {{ action }}
            </button>
          </template>
          <hr />
          <button @click="copy(menu.n.label)">
            <Copy />
            复制名称
          </button>
          <button
            v-if="['database', 'schema', 'table', 'view'].includes(menu.n.kind)"
            @click="localRefresh(menu.p, menu.n)"
          >
            <RefreshCw />
            刷新当前节点
          </button>
        </template>
        <template v-else>
          <button v-if="w.online.has(menu.p.id)" @click="queryAt(menu.p)">
            <FilePlus2 />
            新建查询
          </button>
          <button
            v-if="menu.p.id !== demoId && (w.online.has(menu.p.id) || w.lost.has(menu.p.id))"
            @click="recover(menu.p)"
          >
            <RefreshCcw />
            重新连接
          </button>
          <button v-if="w.online.has(menu.p.id) || w.lost.has(menu.p.id)" @click="stop(menu.p.id)">
            <Unplug />
            {{ menu.p.id === demoId ? '退出演示' : '断开连接' }}
          </button>
          <button v-else @click="open(menu.p)">
            <Plug />
            连接
          </button>
          <template v-if="menu.p.id !== demoId">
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
        </template>
      </div>
    </Teleport>
    <Modal v-if="groupsDialog" :title="manage ? '管理分组' : '新建分组'" @close="groupsDialog = false">
      <form @submit.prevent="applyGroup">
        <input
          autofocus
          v-model="groupName"
          aria-label="分组名称"
          placeholder="分组名称，用 / 建立子分组"
        />
        <footer>
          <button type="button" v-if="manage" class="btn danger" @click="dissolve">移除分组</button>
          <span class="grow" />
          <button type="button" class="btn" @click="groupsDialog = false">取消</button>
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
    <Modal v-if="ddl" title="查看 DDL" :width="710" @close="ddl = ''">
      <pre class="preview">{{ ddl }}</pre>
      <footer>
        <button class="btn" @click="copy(ddl)">
          <Copy />
          复制 DDL
        </button>
        <button class="btn primary" @click="ddl = ''">关闭</button>
      </footer>
    </Modal>
  </aside>
</template>
<style scoped>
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
  font-weight: 600;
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
</style>
