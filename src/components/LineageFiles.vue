<script setup lang="ts">
import { computed, ref } from 'vue'
import { FileDown, Save, History, Workflow, ImageDown } from '@lucide/vue'
import { message, saveText } from '../api'
import { notify } from '../work'
import type { DiagramEdge, DiagramNode, LineageResult } from '../lineage/model'
import type { FieldGraph } from '../lineage/fields'
import { snapshot, diagramSvg, compare, importRuns } from '../lineage/exchange'
import Modal from './Modal.vue'

const props = defineProps<{
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  graph?: FieldGraph
  fieldMode: boolean
  databaseMode: boolean
  vertical: boolean
  reorderRows: boolean
  scope: string
}>()
const emit = defineEmits<{ runs: [data: LineageResult] }>()
const opened = ref(false),
  input = ref<HTMLInputElement>(),
  mode = ref<'diff' | 'run'>('diff')
const current = computed(() => snapshot(props.nodes, props.edges, props.graph!, props.scope))
const diff = ref<ReturnType<typeof compare>>()
const error = ref('')
function open() {
  error.value = ''
  diff.value = undefined
  opened.value = true
}
function pick(kind: 'diff' | 'run') {
  mode.value = kind
  input.value?.click()
}
async function load() {
  const file = input.value?.files?.[0]
  if (!file) return
  input.value!.value = ''
  diff.value = undefined
  error.value = ''
  try {
    if (file.size > 8000000) throw Error('文件过大，请限制在 8 MB 内')
    const data = JSON.parse(await file.text())
    if (mode.value === 'run') {
      const result = importRuns(data)
      opened.value = false
      emit('runs', result)
    } else diff.value = compare(current.value, data)
  } catch (e) {
    error.value = message(e)
  }
}
async function save(kind: 'json' | 'svg') {
  try {
    const content =
      kind === 'svg'
        ? diagramSvg(
            props.nodes,
            props.edges,
            props.fieldMode ? props.graph : undefined,
            props.vertical,
            props.reorderRows,
          )
        : JSON.stringify(current.value, null, 2)
    if (await saveText('Helios-lineage.' + kind, content))
      notify('已导出血缘' + (kind === 'svg' ? '图' : '快照'))
  } catch (e) {
    error.value = message(e)
  }
}
</script>
<template>
  <button class="icon" title="血缘导入、导出与对比" @click="open">
    <FileDown />
  </button>
  <Modal v-if="opened" title="血缘导入、导出与对比" :width="570" @close="opened = false">
    <div class="files">
      <p>{{ scope }} · 导出完整分析范围，包含对象、字段名称。快照还包含表达式，可能含敏感常量。</p>
      <div class="options">
        <button :disabled="!graph" @click="save('svg')">
          <ImageDown />
          导出 SVG 图
        </button>
        <button :disabled="!graph" @click="save('json')">
          <Save />
          保存快照
        </button>
        <button :disabled="!graph" @click="pick('diff')">
          <History />
          对比快照
        </button>
      </div>
      <template v-if="diff">
        <p>对比 {{ diff.scope }} · {{ diff.time }}</p>
        <p v-if="!diff.comparable" class="amber">旧快照未记录完整口径，本次仅比较关系与列。</p>
        <strong>新增 {{ diff.added.length }} 项，移除 {{ diff.removed.length }} 项</strong>
        <div class="changes">
          <div v-for="item in diff.added" :key="'+' + item" class="green">新增　{{ item }}</div>
          <div v-for="item in diff.removed" :key="'-' + item" class="danger">移除　{{ item }}</div>
        </div>
      </template>
      <template v-if="!databaseMode">
        <hr />
        <p>
          导入本地 OpenLineage 运行事件 JSON，支持单条或数组。展示已完成作业的数据集和明确上报的字段映射。
        </p>
        <div class="options">
          <button @click="pick('run')">
            <Workflow />
            导入运行事件
          </button>
        </div>
      </template>
      <input ref="input" type="file" hidden accept=".json" @change="load" />
      <p v-if="error" class="danger" role="alert">{{ error }}</p>
    </div>
  </Modal>
</template>
<style scoped>
.files {
  padding: 6px 18px 18px;
  line-height: 1.6;
}
p {
  font-size: 13px;
  color: var(--sub);
}
.options {
  display: flex;
  gap: 8px;
  margin-block: 10px 14px;
}
.options button {
  font-size: 12px;
  gap: 6px;
  border: 1px solid var(--strong);
  padding: 7px 10px;
}
.options svg {
  width: 15px;
  color: var(--blue);
}
.changes {
  max-height: 32vh;
  overflow: auto;
  font: 12px/1.8 var(--mono);
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
hr {
  border: none;
  border-top: 1px solid var(--line);
}
input[hidden] {
  display: none;
}
</style>
