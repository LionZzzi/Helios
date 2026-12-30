<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { LoaderCircle } from '@lucide/vue'
import { exportTable, run, message, saveText } from '../api'
import { isRelation, listGroup, pageSize, type Node } from '../objectTree'
import { notify, w } from '../work'
import type { Profile, RelationGroup } from '../types'
import Modal from './Modal.vue'
const props = defineProps<{ profile: Profile; node: Node; data: boolean }>()
const emit = defineEmits<{ close: [] }>()
const p = props.profile,
  n = props.node
const busy = ref(false),
  fmt = ref('csv'),
  progress = ref(''),
  error = ref('')
let cancelled = false
onBeforeUnmount(() => (cancelled = true))
async function structure() {
  const output: string[] = []
  async function append(schema: string, name: string) {
    progress.value = '读取 ' + schema + '.' + name
    const ddl = await run<string>(p.id, n.db, { action: 'ddl', table: { schema, name } })
    output.push(ddl)
  }
  if (isRelation(n)) await append(n.schema, n.label)
  else {
    const schemas =
      p.kind === 'postgres' && n.kind === 'database'
        ? (await run<string[][]>(p.id, n.db, { action: 'schemas' })).map((s) => s[0])
        : [n.schema]
    const groups: RelationGroup[] =
      p.kind === 'postgres' ? ['tables', 'views', 'materialized'] : ['tables', 'views']
    for (const group of groups)
      for (const schema of schemas) {
        let offset = 0
        while (!cancelled) {
          const rows = await listGroup(p, { kind: 'group', label: '', db: n.db, schema, group }, offset)
          for (const r of rows.slice(0, pageSize)) {
            if (cancelled) return
            await append(r.schema, r.label)
          }
          if (rows.length <= pageSize) break
          offset += pageSize
        }
      }
  }
  if (cancelled) return
  if (!output.length) throw Error('没有可导出的表或视图')
  progress.value = '选择保存位置'
  if (await saveText(n.label + '.sql', output.join('\n\n')))
    return '已导出 ' + output.length + ' 个对象的结构'
}
async function save() {
  if (busy.value || !w.online.has(p.id)) return
  busy.value = true
  w.busy.add(p.id)
  error.value = ''
  try {
    let text: string | undefined
    if (props.data) {
      const count = await exportTable(p.id, n.db, { name: n.label, schema: n.schema }, fmt.value)
      if (count !== null) text = '已导出 ' + count + ' 行'
    } else text = await structure()
    if (text) {
      notify(text)
      emit('close')
    }
  } catch (e) {
    error.value = message(e)
  } finally {
    w.busy.delete(p.id)
    busy.value = false
  }
}
</script>
<template>
  <Modal :title="data ? '导出数据' : '导出结构'" :busy="busy" @close="emit('close')">
    <strong>
      {{
        [
          p.name,
          n.db,
          n.schema !== n.db && n.schema,
          n.kind !== 'database' && n.kind !== 'schema' && n.label,
        ]
          .filter(Boolean)
          .join(' / ')
      }}
    </strong>
    <template v-if="data">
      <p class="detail">
        导出数据库中所有已提交的行，不使用表格页的筛选条件。JSON 保留空值，其他值按文本保存。
      </p>
      <div class="segments">
        <button
          v-for="f in ['csv', 'tsv', 'json']"
          :key="f"
          :disabled="busy"
          :class="{ on: fmt === f }"
          @click="fmt = f"
        >
          {{ f.toUpperCase() }}
        </button>
      </div>
    </template>
    <p v-else class="detail">
      将{{ isRelation(n) ? '此对象' : '当前范围内可见的表和视图' }}的定义保存为 SQL 文件。{{
        p.kind === 'postgres' ? 'PostgreSQL 表定义为字段及约束摘要，不含分区子表、索引与依赖排序。' : ''
      }}不含数据。
    </p>
    <p v-if="busy" class="line sub">
      <LoaderCircle class="spin" />
      <span class="name">{{ progress || '正在导出…' }}</span>
    </p>
    <p class="danger" v-if="error">{{ [progress, error].filter(Boolean).join(' · ') }}</p>
    <footer>
      <button class="btn" @click="emit('close')" :disabled="busy && (data || progress === '选择保存位置')">
        取消
      </button>
      <button class="btn primary" :disabled="busy" @click="save">保存文件</button>
    </footer>
  </Modal>
</template>
