<script setup lang="ts">
import { ref } from 'vue'
import { Download } from '@lucide/vue'
import { saveText, message } from '../api'
import { notify } from '../work'
import type { Grid, Cell } from '../types'
import Modal from './Modal.vue'
const props = defineProps<{ grid: Grid; name: string }>()
const open = ref(false),
  format = ref('csv'),
  saving = ref(false)
function csv(v: Cell) {
  if (v === null) return ''
  const value = /^[=+@\t\r]|^-(?!\d)/.test(v) ? "'" + v : v
  return '"' + value.replaceAll('"', '""') + '"'
}
async function save() {
  const { columns, rows } = props.grid
  const keys = columns.map((c) => c.name)
  const used = new Set<string>()
  const names = keys.map((k) => {
    let name = k,
      i = 1
    while (used.has(name)) name = k + '_' + ++i
    used.add(name)
    return name
  })
  saving.value = true
  try {
    const data =
      format.value === 'json'
        ? JSON.stringify(
            rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i]]))),
            null,
            2,
          )
        : '\uFEFF' +
          [keys, ...rows].map((r) => r.map(csv).join(format.value === 'csv' ? ',' : '\t')).join('\r\n')
    if (await saveText(props.name.replace(/\.sql$/i, '') + '.' + format.value, data)) {
      notify('已导出 ' + rows.length + ' 行')
      open.value = false
    }
  } catch (e) {
    notify(message(e), true)
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <button title="导出结果" @click="open = true">
    <Download />
    <span class="export-label">导出</span>
  </button>
  <Modal v-if="open" title="导出结果" :busy="saving" @close="open = false">
    <p class="detail">
      导出当前已加载的 {{ grid.rows.length }} 行、{{ grid.columns.length }} 列。{{
        grid.truncated ? '仅导出当前显示范围。' : ''
      }}不含未提交的修改。
    </p>
    <div class="segments">
      <button
        v-for="f in ['csv', 'tsv', 'json']"
        :key="f"
        :class="{ on: format === f }"
        @click="format = f"
      >
        {{ f.toUpperCase() }}
      </button>
    </div>
    <footer>
      <button class="btn" @click="open = false" :disabled="saving">取消</button>
      <button class="btn primary" :disabled="saving" @click="save">保存文件</button>
    </footer>
  </Modal>
</template>
