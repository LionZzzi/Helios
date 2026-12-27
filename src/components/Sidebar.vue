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
} from '../work'
import { run, message } from '../api'
import { demoId, type Column, type Profile } from '../types'
import Engine from './Engine.vue'
type Node = {
  label: string
  kind: 'database' | 'schema' | 'tables' | 'views' | 'table' | 'view' | 'field'
  db: string
  schema: string
  pk?: boolean
  ty?: string
  children?: Node[]
  loading?: boolean
  expanded?: boolean
}
const roots = ref<Record<string, Node[]>>({})
const term = ref('')
const closed = ref(new Set<string>())
const menu = ref<{ p: Profile; x: number; y: number }>()
function hide() {
  menu.value = undefined
}
onMounted(() => window.addEventListener('click', hide))
onBeforeUnmount(() => window.removeEventListener('click', hide))
function context(e: MouseEvent, p: Profile) {
  menu.value = {
    p,
    x: Math.min(e.clientX, window.innerWidth - 175),
    y: Math.min(e.clientY, window.innerHeight - 184),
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
    } else {
      const cols = await run<Column[]>(p.id, db, { action: 'columns', table: { schema, name: node.label } })
      node.children = cols.map((c) => ({ label: c.name, kind: 'field', db, schema, pk: c.pk, ty: c.ty }))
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
  const preferred = roots.value[p.id].find((n) => n.db === (p.database || w.db))
  if (preferred) void expand(p, preferred)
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
    const match = node.label.toLowerCase().includes(query)
    const children =
      node.children && (query || node.expanded) ? flat(node.children, match ? '' : query, depth + 1) : []
    return match || children.length ? [{ node, depth }, ...children] : []
  })
}
const items = computed(() =>
  profiles.value
    .map((p) => {
      const query = term.value.trim().toLowerCase(),
        match = p.name.toLowerCase().includes(query)
      return { p, match, rows: flat(roots.value[p.id] ?? [], match ? '' : query) }
    })
    .filter((i) => i.match || i.rows.length),
)
function onRoot(p: Profile) {
  if (!w.online.has(p.id)) return open(p)
  choose(p.id, p.database || w.databases[p.id]?.[0])
  if (closed.value.has(p.id)) closed.value.delete(p.id)
  else closed.value.add(p.id)
}
function click(p: Profile, n: Node) {
  choose(p.id, n.db, n.kind === 'database' ? undefined : n.schema)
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
</script>
<template>
  <aside class="sidebar">
    <div class="bar side-head">
      <strong>连接</strong>
      <span class="grow" />
      <button class="icon" title="新建连接" @click="w.connection = {}"><Plus /></button>
      <button class="icon" title="刷新连接树" @click="refresh">
        <RefreshCw :class="{ spin: refreshing }" />
      </button>
      <button class="icon" title="收起连接栏" @click="w.sidebar = false"><ChevronsLeft /></button>
    </div>
    <div class="search">
      <Search />
      <input v-model="term" type="text" placeholder="搜索连接与对象…" aria-label="搜索连接与对象" />
      <button v-if="term" class="icon" title="清空" @click="term = ''"><X /></button>
    </div>
    <div class="tree">
      <div v-for="{ p, rows } in items" :key="p.id" class="branch">
        <div
          class="tree-row root"
          :title="p.name"
          @contextmenu.prevent="context($event, p)"
          @click="onRoot(p)"
        >
          <ChevronRight class="chev" :class="{ rotated: w.online.has(p.id) && !closed.has(p.id) }" />
          <Engine :kind="p.id === demoId ? demoId : p.kind" />
          <span class="name" :style="{ color: p.color || undefined }">{{ p.name }}</span>
          <LoaderCircle v-if="w.busy.has(p.id)" class="spin" />
          <i v-else-if="w.online.has(p.id)" class="online" title="已连接" />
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
            :title="n.label + (n.ty ? ' · ' + n.ty : '')"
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
            <small v-if="n.ty" class="name sub">{{ n.ty }}</small>
          </div>
        </template>
      </div>
      <div v-if="!items.length" class="tree-empty">
        <span>{{ term ? '没有匹配的对象' : '暂无连接' }}</span>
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
      <div class="menu" v-if="menu" :style="{ top: menu.y + 'px', left: menu.x + 'px' }">
        <button
          v-if="w.online.has(menu.p.id)"
          @click="newQuery('', menu.p.id, menu.p.database || w.databases[menu.p.id]?.[0])"
        >
          <FilePlus2 />
          新建查询
        </button>
        <button v-if="w.online.has(menu.p.id)" @click="stop(menu.p.id)">
          <Unplug />
          {{ menu.p.id === demoId ? '退出演示' : '断开连接' }}
        </button>
        <button v-else @click="open(menu.p)">
          <Plug />
          连接
        </button>
        <template v-if="menu.p.id !== demoId">
          <button @click="w.connection = { profile: menu.p }">
            <SquarePen />
            编辑连接
          </button>
          <hr />
          <button class="danger" @click="remove(menu.p)">
            <Trash2 />
            删除连接
          </button>
        </template>
      </div>
    </Teleport>
  </aside>
</template>
