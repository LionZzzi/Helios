<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { Copy, KeyRound, RotateCcw, Trash2, Undo2 } from '@lucide/vue'
import type { StructureDraft, Field } from '../structure'
import { parameterKind } from '../columnTypes'
import ColumnTypeSelect from './ColumnTypeSelect.vue'
import { fieldDraft, fieldChanged, fieldType } from '../structure'

const props = defineProps<{ draft: StructureDraft; pg: boolean; editable: boolean; search: string }>()
const emit = defineEmits<{ clearSearch: [] }>()
const body = ref<HTMLElement>()
const visible = computed(() =>
  props.draft.fields
    .map((field, index) => ({ field, index }))
    .filter(
      ({ field: f }) =>
        !props.search ||
        [f.name, f.original?.name, fieldType(f), f.comment, f.defaultValue]
          .join(' ')
          .toLowerCase()
          .includes(props.search),
    ),
)
const mysqlHint = 'MySQL 修改此属性需要完整的字段定义，请在查询页使用完整 DDL'
function attributesLocked(f: Field) {
  return !!f.original && ((!props.pg && !f.original.mysql) || !!f.original.generated)
}
async function add(from?: Field) {
  const fields = props.draft.fields
  emit('clearSearch')
  const next = fieldDraft(props.draft.nextId++)
  if (from) {
    next.name = from.name + '_copy'
    next.type = from.type
    next.length = from.length
    next.notNull = from.notNull
    next.comment = from.comment
  }
  fields.push(next)
  await nextTick()
  const input = body.value?.querySelector<HTMLInputElement>('tr:last-child .field-name')
  input?.scrollIntoView({ block: 'nearest', inline: 'center' })
  input?.focus({ preventScroll: true })
  input?.select()
}
function remove(f: Field) {
  if (f.original) f.dropped = !f.dropped
  else props.draft.fields.splice(props.draft.fields.indexOf(f), 1)
}
defineExpose({ add })
</script>

<template>
  <div class="structure-scroll">
    <table class="fields" aria-label="字段列表">
      <colgroup>
        <col :style="{ width: editable ? '96px' : '40px' }" />
        <col style="width: 19%" />
        <col style="width: 18%" />
        <col style="width: 9%" />
        <col style="width: 54px" />
        <col style="width: 54px" />
        <col style="width: 16%" />
        <col />
      </colgroup>
      <thead>
        <tr>
          <th>
            <div class="line">
              <span class="number">#</span>
              <span v-if="editable" class="grow">操作</span>
            </div>
          </th>
          <th>字段名</th>
          <th>数据类型</th>
          <th>长度</th>
          <th class="flag">非空</th>
          <th class="flag">主键</th>
          <th>默认值</th>
          <th>注释</th>
        </tr>
      </thead>
      <tbody ref="body">
        <tr
          v-for="{ field: f, index } in visible"
          :key="f.id"
          :class="{ added: !f.original, modified: f.original && fieldChanged(f), removed: f.dropped }"
        >
          <td>
            <div class="line">
              <span class="number">{{ index + 1 }}</span>
              <template v-if="editable">
                <button
                  v-if="f.original && !f.dropped && fieldChanged(f)"
                  class="icon"
                  :title="'撤销字段修改 ' + f.original.name"
                  @click="Object.assign(f, fieldDraft(f.id, f.original))"
                >
                  <RotateCcw />
                </button>
                <button
                  v-else
                  class="icon"
                  :disabled="f.dropped"
                  :title="'复制字段 ' + f.name"
                  @click="add(f)"
                >
                  <Copy />
                </button>
                <button
                  class="icon"
                  :class="{ danger: !f.dropped }"
                  :title="(f.dropped ? '恢复字段 ' : '删除字段 ') + f.name"
                  @click="remove(f)"
                >
                  <Undo2 v-if="f.dropped" />
                  <Trash2 v-else />
                </button>
              </template>
            </div>
          </td>
          <td>
            <input
              class="field-name"
              :aria-label="f.original ? '字段名 ' + f.original.name : '新字段名'"
              :title="f.name"
              placeholder="字段名"
              v-model="f.name"
              :disabled="!editable || f.dropped"
            />
          </td>
          <td>
            <ColumnTypeSelect
              :field="f"
              :pg="pg"
              :hint="attributesLocked(f) && !pg ? mysqlHint : fieldType(f)"
              :disabled="!editable || f.dropped || attributesLocked(f)"
            />
          </td>
          <td>
            <input
              :aria-label="'长度或精度 ' + f.name"
              v-model="f.length"
              :placeholder="parameterKind(f.type, pg) === 'values' ? '\'a\',\'b\'' : '—'"
              :title="
                parameterKind(f.type, pg) === 'values'
                  ? '可选值，如 \'a\',\'b\''
                  : '长度或精度，如 100 或 10,2'
              "
              :disabled="
                !editable || f.dropped || attributesLocked(f) || (!parameterKind(f.type, pg) && !f.length)
              "
            />
          </td>
          <td class="flag">
            <input
              type="checkbox"
              :aria-label="'非空 ' + f.name"
              v-model="f.notNull"
              :title="attributesLocked(f) && !pg ? mysqlHint : '非空'"
              :disabled="!editable || f.dropped || attributesLocked(f) || f.original?.pk"
            />
          </td>
          <td class="flag">
            <KeyRound v-if="f.original?.pk" class="amber" aria-label="主键" />
            <span v-else class="muted">—</span>
          </td>
          <td>
            <span v-if="f.original?.generated" class="sub" :title="f.defaultValue || '自动生成'">
              自动生成
            </span>
            <input
              v-else
              :aria-label="'默认值 ' + f.name"
              v-model="f.defaultValue"
              :title="f.defaultValue || 'SQL 表达式，如 0、\'待处理\' 或 CURRENT_TIMESTAMP'"
              placeholder="—"
              :disabled="!editable || f.dropped"
            />
          </td>
          <td>
            <input
              :aria-label="'注释 ' + f.name"
              :title="!pg && attributesLocked(f) ? mysqlHint : f.comment"
              placeholder="—"
              v-model="f.comment"
              :disabled="!editable || f.dropped || (!pg && attributesLocked(f))"
            />
          </td>
        </tr>
      </tbody>
    </table>
    <div v-if="!visible.length" class="tree-empty">{{ search ? '没有匹配的字段' : '暂无字段' }}</div>
  </div>
</template>

<style scoped>
.fields {
  min-width: 836px;
}
.fields .line {
  gap: 2px;
  text-align: center;
}
.number {
  flex: none;
  width: 26px;
  color: var(--sub);
  font-variant-numeric: tabular-nums;
  border-right: 1px solid var(--line);
  margin-right: 2px;
}
.fields .flag {
  text-align: center;
}
.fields .icon {
  width: 23px;
  height: 24px;
}
.field-name {
  font-weight: 500;
}
</style>
