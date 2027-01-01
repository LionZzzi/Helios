<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CornerDownLeft, Database, FileCode2 } from '@lucide/vue'
import { fieldGraph } from '../lineage/fields'
import { objectName, type DiagramNode } from '../lineage/model'
import type { useDatabaseGraph } from '../lineage/useDatabaseGraph'
import type { useLineage } from '../lineage/useLineage'
import Modal from './Modal.vue'
const { analysis, scan } = defineProps<{
  analysis: ReturnType<typeof useLineage>
  scan: ReturnType<typeof useDatabaseGraph>
}>()
const emit = defineEmits<{ close: []; choose: [database: boolean, id: string, column?: string] }>()
const query = ref('')
const cursor = ref(0)
const list = ref<HTMLElement>()
const limit = ref(80)
type Item = { id: string; database: boolean; label: string; column?: string; hint?: string }
function entries(nodes: DiagramNode[], database: boolean) {
  const graph = fieldGraph(nodes)
  const out: Item[] = []
  for (const node of nodes) {
    const id = node.id
    out.push({ id, database, label: objectName(node), hint: node.metadata?.comment })
    for (const row of graph.rows.get(id) ?? []) {
      out.push({
        id,
        database,
        column: row.name,
        label: graph.label(row),
        hint: row.comment?.text ?? row.sourceComments?.map((c) => c.text).join('、'),
      })
    }
  }
  return out
}
const index = computed(() => {
  const draft = entries(analysis.nodes.value, false)
  const catalog = entries(scan.summary?.graph.nodes ?? [], true)
  return scan.active ? [...catalog, ...draft] : [...draft, ...catalog]
})
const matches = computed(() => {
  const terms = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return index.value.filter((row) =>
    terms.length
      ? terms.every((t) => (row.label + ' ' + (row.hint ?? '')).toLowerCase().includes(t))
      : !row.column,
  )
})
watch(matches, () => {
  cursor.value = 0
  limit.value = 80
  if (list.value) list.value.scrollTop = 0
})
function pick(row?: Item) {
  if (row) emit('choose', row.database, row.id, row.column)
}
async function keys(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'Enter') {
    event.preventDefault()
    return pick(matches.value[cursor.value])
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
  event.preventDefault()
  cursor.value = Math.max(
    0,
    Math.min(matches.value.length - 1, cursor.value + (event.key === 'ArrowUp' ? -1 : 1)),
  )
  if (cursor.value >= limit.value) limit.value += 80
  await nextTick()
  list.value?.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
}
</script>
<template>
  <Modal title="搜索血缘" :width="530" @close="emit('close')">
    <input
      type="search"
      autofocus
      v-model="query"
      aria-label="搜索图谱对象和字段"
      placeholder="搜索表、视图、过程、字段或备注"
      @keydown="keys"
    />
    <div class="summary">
      <span>{{ scan.summary ? '当前分析与扫描结果' : '当前分析' }}</span>
      <span>{{ matches.length }} 个匹配项</span>
    </div>
    <div ref="list" class="matches">
      <button
        v-for="(row, i) of matches.slice(0, limit)"
        :key="i"
        :class="{ active: cursor === i }"
        :aria-label="'图谱定位 ' + row.label"
        @click="pick(row)"
      >
        <Database v-if="row.database" class="green" />
        <FileCode2 v-else class="blue" />
        <small>{{ row.database ? '库内' : '当前' }}{{ row.column ? '字段' : '对象' }}</small>
        <span>
          <code>{{ row.label }}</code>
          <small v-if="row.hint">{{ row.hint }}</small>
        </span>
        <CornerDownLeft v-if="cursor === i" />
      </button>
      <p v-if="!matches.length">当前范围没有匹配项{{ scan.summary ? '' : '，可在顶栏扫描数据库' }}</p>
      <button v-if="limit < matches.length" class="link" @click="limit += 80">显示更多</button>
    </div>
  </Modal>
</template>
<style scoped>
.summary {
  display: flex;
  justify-content: space-between;
  color: var(--sub);
  font-size: 12px;
  margin: 10px 2px;
}
.matches {
  max-height: 54vh;
  overflow: auto;
}
.matches button {
  width: 100%;
  justify-content: flex-start;
  gap: 10px;
  padding: 8px;
  text-align: left;
}
.active {
  background: var(--select);
  color: var(--blue);
}
.matches span {
  flex: 1;
  display: grid;
  white-space: normal;
  overflow-wrap: anywhere;
  min-width: 0;
}
code {
  font: 12px var(--mono);
}
p {
  color: var(--sub);
  text-align: center;
}
</style>
