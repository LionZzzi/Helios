<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ChevronDown, Copy, FilePenLine, LoaderCircle, RefreshCw } from '@lucide/vue'
import { message, run } from '../api'
import { copy } from '../work'
import { readView } from '../lineage/scan'
import type { useDatabaseGraph } from '../lineage/useDatabaseGraph'
import type { FieldRow } from '../lineage/fields'
import { objectName, type DiagramNode } from '../lineage/model'
import { atPosition, tableDefinition, type Definition } from '../lineage/source'
import LineageEditor from './LineageEditor.vue'

const { scan, node, row, fieldMode } = defineProps<{
  scan: ReturnType<typeof useDatabaseGraph>
  node?: DiagramNode
  row?: FieldRow
  fieldMode: boolean
}>()
const arrange = defineModel<boolean>('arrange', { required: true })
const emit = defineEmits<{
  pick: [target: { id: string; column?: string }]
  edit: [text: string, title: string]
}>()
const summary = computed(() => scan.summary)
const dialect = computed(() => (scan.postgres ? 'postgres' : 'mysql'))
const related = computed(() => {
  const graph = summary.value?.graph
  if (!graph || !node) return []
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const writers: DiagramNode[] = [],
    consumers: DiagramNode[] = []
  for (const e of graph.edges) {
    const source = byId.get(e.from),
      target = byId.get(e.to)
    if (e.to === node.id && source?.kind === 'procedure') writers.push(source)
    if (e.from === node.id && (target?.kind === 'view' || target?.kind === 'procedure'))
      consumers.push(target)
  }
  return [
    { label: '写入来源', items: writers, prefix: 'w:' },
    { label: '下游引用', items: consumers, prefix: 'r:' },
  ].filter((group) => group.items.length)
})
const reference = ref<{ owner: string; id: string; column?: string; write?: boolean }>()
const owner = computed(
  () => summary.value?.graph.nodes.find((n) => n.id === reference.value?.owner) ?? node,
)
function reset() {
  reference.value = undefined
}
watch([() => node, () => row, summary], reset, { flush: 'sync' })
const sourceKey = computed(() =>
  !reference.value || owner.value === node
    ? ''
    : (reference.value.write ? 'w:' : 'r:') + reference.value.owner,
)
function relatedSource(key: string) {
  if (!node || !key) return reset()
  const id = key.slice(2)
  const write = key.startsWith('w:')
  const projected = write
    ? node.fields.find((f) => f.name === row?.name)?.sources.find((s) => s.nodeId === id)
    : undefined
  reference.value = projected
    ? { owner: id, id, column: projected.column, write }
    : { owner: id, id: node.id, column: write ? undefined : row?.name, write }
}
function edge(from: string, source?: string, target?: string) {
  if (!node) return
  const write = summary.value?.graph.nodes.find((n) => n.id === from)?.kind === 'procedure'
  reference.value = write
    ? { owner: from, id: source ? from : node.id, column: source, write: true }
    : { owner: node.id, id: target ? node.id : from, column: target }
}
defineExpose({ reset, edge })
const definition = shallowRef<Definition>()
const failure = ref('')
const loading = ref(false)
const retry = ref(0)
watch(
  [summary, owner, retry],
  async ([snapshot, object], _, cleanup) => {
    definition.value = undefined
    failure.value = ''
    loading.value = false
    if (!snapshot || !object) return
    const cached = snapshot.definitions.get(object.id)
    if (cached) {
      definition.value = cached
      return
    }
    if (cached === null) {
      failure.value = '视图定义不可见或过长，请检查目录权限'
      return
    }
    if (!object.metadata || !object.schema || object.kind === 'procedure') {
      failure.value = object.issue || '未取得可读的对象定义'
      return
    }
    const table = { schema: object.schema, name: object.name }
    let stale = false
    cleanup(() => {
      stale = true
    })
    loading.value = true
    try {
      let doc: Definition
      if (object.kind === 'view') {
        const view = await readView(
          { id: scan.connection, db: scan.database, kind: dialect.value },
          table,
          !!object.materialized,
        )
        if (stale) return
        if (!view) throw Error('视图定义不可见或过长，请检查目录权限')
        doc = { sql: view.prefix + view.body, positions: [] }
      } else {
        const raw = await run<string>(scan.connection, scan.database, { action: 'ddl', table })
        if (stale) return
        if (!raw?.trim() || raw.length > 250000) throw Error('建表定义不可见或过长，请检查目录权限')
        doc = tableDefinition(raw.replace(/\r\n?/g, '\n'), dialect.value, object)
      }
      snapshot.definitions.set(object.id, doc)
      definition.value = doc
    } catch (e) {
      if (!stale) failure.value = message(e)
    } finally {
      if (!stale) loading.value = false
    }
  },
  { immediate: true },
)
function reload() {
  if (owner.value) summary.value?.definitions.delete(owner.value.id)
  retry.value++
}
const highlight = computed(() => {
  const match = reference.value ?? { id: node?.id, column: row?.name }
  const positions = definition.value?.positions
  if (!positions) return
  return (
    positions.find(
      (p) =>
        p.nodeId === match.id &&
        p.column === match.column &&
        (p.column || !reference.value || !!p.write === !!reference.value.write),
    ) ?? positions.find((p) => p.nodeId === match.id && !p.column)
  )
})
function locate(pos: number) {
  const target = atPosition(definition.value?.positions ?? [], pos)
  if (target) emit('pick', { id: target.nodeId, column: target.column })
}
</script>
<template>
  <template v-if="node && owner">
    <label v-if="related.length" class="related">
      <select
        aria-label="对象定义与关联 SQL"
        :value="sourceKey"
        @change="relatedSource(($event.target as HTMLSelectElement).value)"
      >
        <option value="">
          {{
            node.kind === 'table'
              ? '建表 DDL'
              : node.kind === 'procedure'
                ? '存储过程定义'
                : node.materialized
                  ? '物化视图定义'
                  : '视图定义'
          }}
        </option>
        <optgroup v-for="group in related" :key="group.label" :label="group.label">
          <option v-for="item in group.items" :key="item.id" :value="group.prefix + item.id">
            {{ group.label }} · {{ objectName(item) }}
          </option>
        </optgroup>
      </select>
      <ChevronDown />
    </label>
    <LineageEditor
      v-if="definition"
      :key="owner.id"
      :model-value="definition.sql"
      :dialect
      readonly
      :highlight
      @locate="locate"
    />
    <div v-else class="placeholder">
      <template v-if="loading">
        <LoaderCircle class="spin" />
        正在读取对象定义…
      </template>
      <template v-else>
        <span>{{ failure }}</span>
        <button class="link" v-if="owner.metadata" @click="reload">
          <RefreshCw />
          重新读取
        </button>
      </template>
    </div>
    <div class="line source-actions" v-if="definition">
      <button class="btn" @click="copy(definition.sql)">
        <Copy />
        复制
      </button>
      <span class="grow" />
      <button
        class="btn"
        title="将原文复制到新草稿，在本地分析"
        @click="emit('edit', definition.sql, objectName(owner))"
      >
        <FilePenLine />
        编辑并分析
      </button>
    </div>
  </template>
  <div v-else class="placeholder">在画布中选择对象，查看 SQL 定义</div>
  <div v-if="scan.progress" class="status line" role="status">
    <LoaderCircle class="spin" />
    <span class="name">{{ scan.progress.stage }}</span>
  </div>
  <div v-if="scan.error && summary" class="status danger" role="alert">
    {{ scan.error }}，仍显示上次扫描结果。
  </div>
  <div v-if="summary" class="status">
    <div v-if="fieldMode" class="line sort">
      画布字段顺序
      <span class="grow" />
      <div class="segments" role="group" aria-label="画布字段顺序">
        <button :aria-pressed="arrange" :class="{ on: arrange }" @click="arrange = true">减少交叉</button>
        <button :aria-pressed="!arrange" :class="{ on: !arrange }" @click="arrange = false">
          原始顺序
        </button>
      </div>
    </div>
    <details>
      <summary role="status">
        扫描完成 · {{ summary.views }} 个视图 · {{ summary.procedures }} 个存储过程 ·
        {{ summary.tables }} 张关联表
      </summary>
      <div>{{ scan.updated }} · {{ summary.graph.edges.length }} 条对象关系</div>
      <div v-if="summary.views">已核对 {{ summary.mapped }} 个视图的字段映射</div>
      <div v-if="summary.procedures">已识别 {{ summary.connectedProcedures }} 个过程的读写关系</div>
    </details>
  </div>
</template>
<style scoped>
.related {
  position: relative;
  display: flex;
  align-items: center;
  padding: 6px 11px;
  border-bottom: 1px solid var(--line);
}
.related select {
  font-size: 12px;
  height: 27px;
  padding: 0 24px 0 6px;
  text-overflow: ellipsis;
  border: 0;
}
.related svg {
  position: absolute;
  right: 18px;
  width: 13px;
  pointer-events: none;
}
.placeholder {
  flex: 1;
  min-height: 64px;
  overflow: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  padding: 18px;
  gap: 9px;
  text-align: center;
  overflow-wrap: anywhere;
  color: var(--sub);
  font-size: 12px;
}
.source-actions,
.status {
  padding: 9px 12px;
  border-top: 1px solid var(--line);
}
.source-actions svg {
  width: 14px;
}
.btn {
  font-size: 12px;
  padding: 4px 9px;
}
.status {
  font-size: 11px;
  color: var(--sub);
  line-height: 1.8;
  max-height: 30%;
  overflow: auto;
}
.status.danger {
  color: var(--red);
}
.status summary {
  cursor: pointer;
}
.sort {
  margin-bottom: 7px;
}
.sort button {
  height: 23px;
  padding: 2px 6px;
  font-size: 11px;
}
</style>
