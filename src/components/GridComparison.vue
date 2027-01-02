<script setup lang="ts">
import { computed, ref, shallowRef, watchEffect } from 'vue'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import { message } from '../api'
import { visit, sliceRows, type Source, type Value } from '../grid/read'
import Modal from './Modal.vue'

const props = defineProps<{
  source: Source
  rows: number
  same: Set<number>
  label: (index: number) => string
}>()
defineEmits<{ close: [] }>()
const differences = ref(true)
const columns = computed(() => props.source.columns.filter((c) => !differences.value || !props.same.has(c)))
const page = ref(0)
const pageSize = 10
const records = shallowRef<{ index: number; cells: Value[] }[]>([])
const error = ref('')
watchEffect(async (cleanup) => {
  let closed = false
  cleanup(() => {
    closed = true
  })
  const data = props.source
  const portion = sliceRows(data, 1 + pageSize * page.value, pageSize)
  portion.bands.unshift(...sliceRows(data, 0, 1).bands)
  const next: typeof records.value = []
  records.value = []
  error.value = ''
  try {
    await visit(
      portion,
      (index, _, value) => {
        const cells: Value[] = []
        for (const c of data.columns) cells[c] = value(c)
        next.push({ index, cells })
      },
      () => closed,
    )
    if (!closed) records.value = next
  } catch (e) {
    if (!closed) error.value = message(e)
  }
})
</script>
<template>
  <Modal title="对比所选行" :width="Math.min(1040, 170 + rows * 244)" @close="$emit('close')">
    <div class="line compare-tools">
      <label class="line">
        <input type="checkbox" v-model="differences" />
        只看差异
      </label>
      <span class="sub">
        {{ rows }} 行 · {{ source.columns.length - same.size }} / {{ source.columns.length }} 列有差异
      </span>
    </div>
    <div class="comparison">
      <div v-if="error" class="failure">{{ error }}</div>
      <div v-else-if="!columns.length" class="center sub">所选行的可见字段全部相同</div>
      <div v-else-if="!records.length" class="center sub">读取选中行…</div>
      <table v-else>
        <thead>
          <tr>
            <th>字段</th>
            <th v-for="row in records" :key="row.index">{{ label(row.index) }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in columns" :key="c">
            <th :title="source.grid.columns[c].ty">{{ source.grid.columns[c].name }}</th>
            <td
              v-for="row in records"
              :key="row.index"
              :class="{ diff: row.cells[c] !== records[0].cells[c] }"
            >
              <span v-if="row.cells[c] == null" class="muted">
                {{ row.cells[c] === null ? 'NULL' : 'DEFAULT' }}
              </span>
              <span v-else-if="row.cells[c] === ''" class="muted">空字符串</span>
              <template v-else>{{ row.cells[c] }}</template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer>
      <span class="sub grow">高亮与首行不同的值</span>
      <template v-if="rows > pageSize + 1">
        <button class="icon" title="上一组" :disabled="page === 0" @click="page--"><ChevronLeft /></button>
        {{ page + 1 }} / {{ Math.ceil((rows - 1) / pageSize) }}
        <button class="icon" title="下一组" :disabled="(page + 1) * pageSize >= rows - 1" @click="page++">
          <ChevronRight />
        </button>
      </template>
      <button class="btn primary" @click="$emit('close')">关闭</button>
    </footer>
  </Modal>
</template>
<style scoped>
.compare-tools {
  justify-content: space-between;
  flex-wrap: wrap;
  margin: 8px 0 12px;
  font-size: 12px;
}
input {
  appearance: auto;
  accent-color: var(--blue);
  width: 14px;
  height: 14px;
}
.comparison {
  border: 1px solid var(--line);
  border-radius: 8px;
  max-height: 58vh;
  overflow: auto;
}
.comparison .center {
  padding: 30px 10px;
}
table {
  min-width: 100%;
  text-align: left;
  font-size: 12px;
}
td,
th {
  min-width: 126px;
  max-width: 300px;
  padding: 8px 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  vertical-align: top;
  border-bottom: 1px solid var(--line);
  border-right: 1px solid var(--line);
}
th {
  position: sticky;
  background: var(--chrome);
  font-weight: 500;
}
th:first-child {
  left: 0;
}
thead th {
  top: 0;
  z-index: 1;
}
thead th:first-child {
  z-index: 2;
}
td {
  font-family: var(--mono);
  user-select: text;
  -webkit-user-select: text;
}
td.diff {
  color: var(--blue);
  background: var(--select);
}
footer {
  font-size: 12px;
}
</style>
