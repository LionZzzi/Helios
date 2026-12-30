<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  Pin,
  RefreshCw,
  LoaderCircle,
  Pencil,
  Search,
  KeyRound,
  Table2,
  ChevronRight,
  FileText,
} from '@lucide/vue'
import {
  type Node,
  type Group,
  isRelation,
  labels,
  scopeGroups,
  tableGroups,
  listGroup,
  pageSize,
  pinned,
  togglePin,
  ordered,
  nodeId,
  canPin,
} from '../objectTree'
import type { Profile, Column, Grid } from '../types'
import { message, run } from '../api'
import Modal from './Modal.vue'
import ExportGrid from './ExportGrid.vue'
import StructureChanges from './StructureChanges.vue'

const props = defineProps<{ profile: Profile; node: Node; editing: boolean }>()
const emit = defineEmits<{ close: []; open: [n: Node] }>()
const p = props.profile,
  n = props.node,
  pg = p.kind === 'postgres',
  relation = isRelation(n)
const schema = ref(n.schema),
  schemas = ref<string[]>([])
const scope = pg && n.kind === 'database'
const groups = computed<Group[]>(() => {
  if (relation) return tableGroups(n.kind === 'table')
  if (scope && !schema.value) return ['extensions', 'eventTriggers', 'queries']
  return scopeGroups(pg)
})
const group = ref<Group>(
  !props.editing && n.group && groups.value.includes(n.group) ? n.group : groups.value[0],
)
const term = ref(''),
  error = ref(''),
  loading = ref(false),
  more = ref(false)
const rows = ref<Node[]>([]),
  columns = ref<Column[]>([])
const editing = ref(props.editing)
const visible = computed(() =>
  ordered(
    p,
    rows.value.filter((r) =>
      [r.label, r.ty, r.comment, r.detail]
        .join(' ')
        .toLowerCase()
        .includes(term.value.trim().toLowerCase()),
    ),
  ),
)
const grid = computed<Grid>(() => ({
  columns: ['名称', '类型', '说明'].map((name) => ({ name, ty: 'text' })),
  rows: visible.value.map((r) => [r.label, r.ty || '', description(r)]),
  affected: 0,
  truncated: more.value,
  sql: '',
  reason: '',
}))
function description(r: Node) {
  return [
    r.column?.pk && '主键',
    r.column?.nullable === false && '非空',
    r.column?.generated && '自动生成',
    r.column?.default != null && '默认 ' + r.column.default,
    r.comment,
    r.detail,
  ]
    .filter(Boolean)
    .join(' · ')
}
let generation = 0
async function load(append = false) {
  const version = ++generation
  loading.value = true
  error.value = ''
  if (!append) {
    rows.value = []
    more.value = false
  }
  try {
    if (scope && !schemas.value.length) {
      const result = await run<string[][]>(p.id, n.db, { action: 'schemas' })
      if (version !== generation) return
      schemas.value = result.map(([s]) => s)
      if (schemas.value.length && !schema.value && !n.group) {
        schema.value = schemas.value.includes(p.schema || '') ? p.schema! : schemas.value[0]
        group.value = 'tables'
        return
      }
    }
    const folder: Node = {
      kind: 'group',
      label: labels[group.value],
      db: n.db,
      schema: schema.value,
      group: group.value,
      parent: relation ? n.label : undefined,
    }
    const result = await listGroup(p, folder, rows.value.length)
    if (version !== generation) return
    more.value = !['columns', 'queries'].includes(group.value) && result.length > pageSize
    rows.value.push(...(more.value ? result.slice(0, pageSize) : result))
    if (group.value === 'columns') columns.value = rows.value.map((r) => r.column!)
  } catch (e) {
    if (version === generation) error.value = message(e)
  } finally {
    if (version === generation) loading.value = false
  }
}
watch(schema, () => (group.value = groups.value[0]))
watch(
  [schema, group],
  () => {
    term.value = ''
    void load()
  },
  { immediate: true },
)
function edit() {
  group.value = 'columns'
  editing.value = true
}
</script>
<template>
  <Modal
    :title="relation ? (editing ? '编辑结构' : '预览结构') : '对象浏览器'"
    :width="825"
    @close="emit('close')"
  >
    <div class="browser-bar line">
      <Table2 class="blue" />
      <strong class="name">
        {{
          [p.name, n.db, schema && n.db !== schema && !scope && schema, relation && n.label]
            .filter(Boolean)
            .join(' / ')
        }}
      </strong>
      <select v-if="scope" v-model="schema" aria-label="浏览模式">
        <option value="">库级对象</option>
        <option v-for="s of schemas" :key="s">{{ s }}</option>
      </select>
      <span class="grow" />
      <label class="search">
        <Search />
        <input type="text" v-model="term" aria-label="筛选对象" placeholder="筛选已加载的对象…" />
      </label>
      <button class="icon" title="刷新对象" :disabled="loading" @click="load()">
        <RefreshCw :class="{ spin: loading }" />
      </button>
    </div>
    <div class="object-list">
      <nav>
        <button v-for="key of groups" :class="{ on: group === key }" :key="key" @click="group = key">
          {{ labels[key] }}
          <span class="grow" />
          <small v-if="group === key">{{ visible.length }}{{ more ? '+' : '' }}</small>
        </button>
      </nav>
      <div class="object-rows">
        <div class="browser-head">
          <span>名称</span>
          <span>类型 / 属性</span>
          <span>说明</span>
        </div>
        <div class="object-record" v-for="r of visible" :key="nodeId(r)">
          <button
            class="open-object"
            :title="[r.label, r.ty, description(r)].filter(Boolean).join(' · ')"
            @click="emit('open', r)"
          >
            <span class="name">
              <KeyRound v-if="r.pk" class="amber" />
              <FileText v-if="r.kind === 'snippet'" class="blue" />
              {{ r.label }}
            </span>
            <span class="name sub">{{ r.ty || labels[group] }}</span>
            <span class="name sub">{{ description(r) }}</span>
          </button>
          <button
            class="icon"
            v-if="canPin(r)"
            :class="{ blue: pinned(p, r) }"
            :title="pinned(p, r) ? '取消置顶' : '置顶对象'"
            @click="togglePin(p, r)"
          >
            <Pin />
          </button>
          <ChevronRight v-else class="muted" />
        </div>
        <div class="tree-empty" v-if="loading">
          <LoaderCircle class="spin" />
          正在读取…
        </div>
        <div v-else-if="error" class="tree-empty">
          <span class="danger">{{ error }}</span>
          <button class="link" @click="load(!!rows.length)">重试</button>
        </div>
        <template v-else>
          <div v-if="!visible.length" class="tree-empty">
            {{ term ? '没有匹配的对象' : '暂无可见对象' }}
          </div>
          <button v-if="more" class="link more-rows" @click="load(true)">加载更多…</button>
        </template>
      </div>
    </div>
    <StructureChanges
      v-if="editing && !p.readOnly && n.kind === 'table'"
      :columns="columns"
      :profile="p"
      :db="n.db"
      :table="{ name: n.label, schema: n.schema }"
      @close="emit('close')"
    />
    <footer v-else>
      <ExportGrid v-if="visible.length" :grid="grid" :name="n.label + '-' + labels[group]" />
      <span class="grow" />
      <button v-if="!p.readOnly && n.kind === 'table'" class="btn" @click="edit">
        <Pencil />
        编辑结构
      </button>
      <button class="btn primary" @click="emit('close')">关闭</button>
    </footer>
  </Modal>
</template>
<style scoped>
.browser-bar {
  margin-bottom: 9px;
}
.browser-bar .search {
  width: 210px;
  min-width: 105px;
  margin: 0;
}
.browser-bar select {
  max-width: 155px;
  appearance: auto;
}
.object-list {
  display: grid;
  grid-template-columns: 132px 1fr;
  overflow: hidden;
  border-radius: 8px;
  border: 1px solid var(--line);
  height: min(40vh, 374px);
}
nav {
  padding: 6px;
  background: var(--chrome);
  border-right: 1px solid var(--line);
  overflow: auto;
}
nav button {
  width: 100%;
  padding: 7px 9px;
  justify-content: flex-start;
}
.object-rows {
  min-width: 0;
  overflow: auto;
}
.object-record {
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--line);
  padding-right: 7px;
}
.object-record:hover {
  background: var(--hover);
}
.browser-head,
.open-object {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.86fr) minmax(0, 1.1fr);
  gap: 10px;
  flex: 1;
  min-width: 0;
  text-align: left;
  padding: 8px 11px;
  font-size: 12px;
}
.open-object:hover {
  background: transparent;
}
.open-object svg {
  margin-right: 4px;
}
.object-list svg {
  width: 14px;
  height: 14px;
}
.browser-head {
  background: var(--chrome);
  border-bottom: 1px solid var(--line);
  position: sticky;
  top: 0;
  z-index: 1;
  color: var(--sub);
  padding-right: 44px;
}
.more-rows {
  width: 100%;
  height: 32px;
}
</style>
