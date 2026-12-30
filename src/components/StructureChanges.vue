<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Profile, Column, Table } from '../types'
import { quoted } from '../connections'
import { newQuery, w } from '../work'
const props = defineProps<{ profile: Profile; db: string; table: Table; columns: Column[] }>()
const emit = defineEmits<{ close: [] }>()
const p = props.profile,
  pg = p.kind === 'postgres'
const q = (name: string) => quoted(p.kind, name)
const path = q(props.table.schema) + '.' + q(props.table.name)
const op = ref('新增字段'),
  field = ref(''),
  name = ref(''),
  type = ref(''),
  unique = ref(false)
const ops = ['新增字段', '重命名字段', '删除字段', '新增索引', '删除索引', '重命名表']
if (pg) ops.splice(2, 0, '修改字段类型', '设为非空', '允许为空')
const needField = computed(() => !['新增字段', '重命名表', '删除索引'].includes(op.value))
const needType = computed(() => ['新增字段', '修改字段类型'].includes(op.value))
const needName = computed(() =>
  ['新增字段', '重命名字段', '新增索引', '删除索引', '重命名表'].includes(op.value),
)
watch(
  () => props.columns,
  (cols) => (field.value = cols[0]?.name || ''),
  { immediate: true },
)
watch(op, () => {
  name.value = ''
  type.value = ''
  unique.value = false
})
const nameLabel = computed(() =>
  op.value.endsWith('索引') ? '索引名' : op.value === '重命名表' ? '新表名' : '新字段名',
)
const sql = computed(() => {
  if (
    (needName.value && !name.value.trim()) ||
    (needType.value && !type.value.trim()) ||
    (needField.value && !field.value)
  )
    return ''
  const prefix = 'ALTER TABLE ' + path + ' ',
    n = q(name.value),
    col = q(field.value)
  switch (op.value) {
    case '新增字段':
      return prefix + 'ADD COLUMN ' + n + ' ' + type.value.trim() + ';'
    case '重命名字段':
      return prefix + 'RENAME COLUMN ' + col + ' TO ' + n + ';'
    case '删除字段':
      return prefix + 'DROP COLUMN ' + col + ';'
    case '修改字段类型':
      return prefix + 'ALTER COLUMN ' + col + ' TYPE ' + type.value.trim() + ';'
    case '设为非空':
      return prefix + 'ALTER COLUMN ' + col + ' SET NOT NULL;'
    case '允许为空':
      return prefix + 'ALTER COLUMN ' + col + ' DROP NOT NULL;'
    case '新增索引':
      return 'CREATE ' + (unique.value ? 'UNIQUE ' : '') + 'INDEX ' + n + ' ON ' + path + ' (' + col + ');'
    case '删除索引':
      return 'DROP INDEX ' + (pg ? q(props.table.schema) + '.' + n : n + ' ON ' + path) + ';'
    case '重命名表':
      return prefix + 'RENAME TO ' + n + ';'
    default:
      return ''
  }
})
function submit() {
  if (!sql.value || p.readOnly || !w.online.has(p.id)) return
  newQuery(sql.value, p.id, props.db, props.table.schema, '编辑结构 · ' + props.table.name)
  emit('close')
}
</script>
<template>
  <form class="changes" @submit.prevent="submit">
    <div class="line">
      <select aria-label="变更类型" v-model="op">
        <option v-for="v of ops" :key="v">{{ v }}</option>
      </select>
      <select v-if="needField" aria-label="原字段" v-model="field">
        <option v-for="c in columns" :key="c.name" :value="c.name">{{ c.name }}</option>
      </select>
      <input v-if="needName" :aria-label="nameLabel" v-model="name" :placeholder="nameLabel" />
      <input v-if="needType" aria-label="字段类型" v-model="type" placeholder="字段类型，如 varchar(100)" />
      <label v-if="op === '新增索引'" class="remember">
        <input type="checkbox" v-model="unique" />
        唯一
      </label>
    </div>
    <footer>
      <code class="name" :title="sql">{{ sql || '在查询页核对变更，执行前会再次确认' }}</code>
      <span class="grow" />
      <button class="btn primary" :disabled="!sql">生成变更 SQL</button>
    </footer>
  </form>
</template>
<style scoped>
.changes {
  border-top: 1px solid var(--line);
  padding-top: 14px;
  margin-top: 13px;
}
.changes select {
  max-width: 180px;
  appearance: auto;
}
.changes code {
  font: 12px var(--mono);
  color: var(--sub);
}
.changes label {
  white-space: nowrap;
}
.changes footer {
  margin-top: 10px;
}
</style>
