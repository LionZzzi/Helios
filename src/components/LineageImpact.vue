<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, shallowRef } from 'vue'
import { Download, FolderSearch, Search } from '@lucide/vue'
import { impact, impactCsv, type ImpactRow } from '../lineage/impact'
import type { Direction, FieldGraph, FieldRow } from '../lineage/fields'
import { objectName, type DiagramNode, type DiagramEdge } from '../lineage/model'
import { message, saveText } from '../api'
import { notify, w } from '../work'
import { examples, demoId } from '../types'
import { findReferences, type LocalQuery, type Reference } from '../lineage/references'
import type { Target } from '../lineage/enrich'
import Modal from './Modal.vue'
const props = defineProps<{
  node: DiagramNode
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  fields?: FieldGraph
  active?: FieldRow
  scope: string
  target?: Target
}>()
defineEmits<{ pick: [id: string, row?: FieldRow] }>()
const direction = ref<Direction>('down'),
  depth = ref(200),
  query = ref(''),
  type = ref(''),
  limit = ref(80)
const name = computed(() => (props.active ? props.fields!.label(props.active) : objectName(props.node)))
const files = ref<HTMLInputElement>()
const local = shallowRef<Reference[]>([])
const selectedQuery = shallowRef<Reference>()
const summary = ref('')
const checking = ref(false)
let controller: AbortController | undefined
function isLocal(row: ImpactRow): row is Reference {
  return 'sql' in row
}
function reset() {
  controller?.abort()
  local.value = []
  summary.value = ''
  selectedQuery.value = undefined
  checking.value = false
}
watch([() => props.active, () => props.node, () => props.target?.id, () => props.target?.db], reset)
onBeforeUnmount(reset)
async function scan(sources: LocalQuery[]) {
  const target = props.target
  if (!target) return
  reset()
  const task = new AbortController()
  controller = task
  checking.value = true
  type.value = ''
  direction.value = 'down'
  try {
    const result = await findReferences(
      sources,
      target.kind,
      props.node,
      props.active?.name,
      task.signal,
      target.db,
    )
    if (task.signal.aborted) return
    local.value = result.rows
    summary.value =
      '已检查 ' +
      result.checked +
      ' 份本地 SQL，命中 ' +
      result.rows.length +
      ' 份' +
      (result.partial ? '，部分解析 ' + result.partial + ' 份' : '') +
      (result.skipped ? '，跳过 ' + result.skipped + ' 份' : '')
  } catch (e) {
    if (!task.signal.aborted) summary.value = message(e)
  } finally {
    if (!task.signal.aborted) checking.value = false
  }
}
function checkWorkspace() {
  const target = props.target!
  const matches = (item: { id: string; db: string }) => item.id === target.id && item.db === target.db
  const queries: LocalQuery[] = [
    ...w.tabs.filter((t) => matches(t) && t.type === 'query').map((t) => ({ ...t, origin: '打开的查询' })),
    ...w.library.filter(matches).map((t) => ({ ...t, origin: 'SQL 库' })),
    ...w.history
      .filter((t) => matches(t) && !t.error)
      .map((t) => ({ ...t, origin: '执行历史 ' + (t.date ?? '') + ' ' + t.time })),
  ]
  if (target.id === demoId) queries.push(...examples.map((t) => ({ ...t, origin: '演示查询' })))
  scan(
    queries.map((q) => ({
      ...q,
      schema: target.kind === 'postgres' ? q.schema || 'public' : props.node.schema,
    })),
  )
}
async function checkFiles() {
  const list = Array.from(files.value?.files ?? [])
  if (!list.length) return
  files.value!.value = ''
  const node = props.node
  if (list.reduce((n, f) => n + f.size, 0) > 8000000) return notify('请分批选择文件，每次不超过 8 MB', true)
  try {
    const sources = await Promise.all(
      list.map(async (file) => ({
        title: file.name,
        sql: await file.text(),
        schema: node.schema,
        origin: '选定文件',
      })),
    )
    if (node === props.node) await scan(sources)
  } catch (e) {
    notify(message(e), true)
  }
}
const all = computed(() => [
  ...impact(
    props.nodes,
    props.edges,
    props.fields,
    props.node.id,
    props.active,
    direction.value,
    depth.value,
  ),
  ...(direction.value === 'down' ? local.value : []),
])
const filtered = computed(() =>
  all.value.filter(
    (r) =>
      (!type.value || r.type === type.value) &&
      [r.name, r.via, r.reason].join(' ').toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
watch([direction, depth, query, type, () => props.active, () => props.node], () => (limit.value = 80))
watch([direction, depth, () => props.node], () => (type.value = ''))
async function download() {
  try {
    if (
      await saveText(
        'Helios-impact.csv',
        impactCsv(
          filtered.value,
          name.value,
          direction.value,
          props.scope + (local.value.length && direction.value === 'down' ? '与本地引用' : ''),
        ),
      )
    )
      notify('已导出影响清单')
  } catch (e) {
    notify(message(e), true)
  }
}
</script>
<template>
  <div class="filters">
    <select v-model="direction" aria-label="影响方向">
      <option value="down">下游</option>
      <option value="up">上游</option>
    </select>
    <select v-model="depth" aria-label="影响层数">
      <option :value="1">直接关联</option>
      <option :value="2">两层内</option>
      <option :value="200">全部层级</option>
    </select>
    <select v-model="type" aria-label="影响对象类型">
      <option value="">全部类型</option>
      <option v-for="label in new Set(all.map((r) => r.type))" :key="label">{{ label }}</option>
    </select>
    <input type="search" v-model="query" placeholder="筛选名称、路径或条件" aria-label="筛选影响对象" />
    <template v-if="target && direction === 'down'">
      <button
        :disabled="checking"
        @click="checkWorkspace"
        title="检查当前连接、数据库下打开的查询、SQL 库及成功的执行历史"
      >
        <Search />
        查本地引用
      </button>
      <button
        :disabled="checking"
        @click="files?.click()"
        title="选择 SQL 文件，未限定表按当前对象的模式匹配"
      >
        <FolderSearch />
        查文件
      </button>
      <input hidden type="file" accept=".sql" multiple ref="files" @change="checkFiles" />
    </template>
    <button @click="download" :disabled="!filtered.length" title="导出筛选后的全部影响记录">
      <Download />
      导出 CSV
    </button>
  </div>
  <p>
    {{ scope }} · {{ name }} · {{ filtered.length }} 项{{
      active ? '（含间接影响，不计入未核实连线）' : ''
    }}
  </p>
  <p v-if="direction === 'down' && (checking || summary)">{{ checking ? '正在本地分析…' : summary }}</p>
  <Modal v-if="selectedQuery" :title="selectedQuery.name" :width="640" @close="selectedQuery = undefined">
    <pre>{{ selectedQuery.sql }}</pre>
  </Modal>
  <table v-if="filtered.length" aria-label="影响清单">
    <thead>
      <tr>
        <th>对象或字段</th>
        <th>类型</th>
        <th>层数</th>
        <th>经由</th>
        <th>关联原因</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="r in filtered.slice(0, limit)" :key="r.name + r.id">
        <td>
          <button v-if="isLocal(r)" @click="selectedQuery = r">{{ r.name }}</button>
          <button v-else @click="$emit('pick', r.id, r.field)">{{ r.name }}</button>
        </td>
        <td>{{ r.type }}</td>
        <td>{{ r.depth }}</td>
        <td>{{ r.via }}</td>
        <td>{{ r.reason }} · {{ r.origin }}</td>
      </tr>
    </tbody>
  </table>
  <p v-else>当前范围没有匹配项。未采集的依赖无法排除。</p>
  <button v-if="limit < filtered.length" @click="limit += 80">显示更多</button>
</template>
<style scoped>
.filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 7px 12px 2px;
}
.filters :is(select, input, button) {
  height: 26px;
  min-width: 0;
  font-size: 12px;
  padding-inline: 6px;
}
select {
  width: auto;
  appearance: auto;
}
input {
  flex: 1;
  min-width: 86px !important;
}
button {
  font-size: 12px;
  color: var(--blue);
  gap: 4px;
}
svg {
  width: 14px;
}
p {
  color: var(--sub);
  font-size: 11px;
  margin: 6px 14px;
}
table {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
}
td,
th {
  text-align: left;
  padding: 6px 12px;
  border-block: 1px solid var(--line);
  overflow-wrap: anywhere;
}
th {
  background: var(--stripe);
  font-weight: 500;
  white-space: nowrap;
}
td button {
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}
pre {
  white-space: pre-wrap;
  max-height: 55vh;
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 10px 18px;
  user-select: text;
  -webkit-user-select: text;
}
input[hidden] {
  display: none;
}
</style>
