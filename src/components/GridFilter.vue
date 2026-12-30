<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Minus, Plus } from '@lucide/vue'
import { needsValue, operators, type Condition, type Filter } from '../gridFilter'
import type { Column } from '../types'

const props = defineProps<{
  columns: Column[]
  selected?: string
  filter: Filter | null
  busy: boolean
}>()
const emit = defineEmits<{ apply: [filter: Filter | null]; close: [] }>()
const rows = ref<HTMLElement>()

function newCondition(): Condition {
  return { column: props.selected ?? props.columns[0]?.name ?? '', op: 'contains', value: '' }
}
function copy(filter: Filter): Filter {
  return { logic: filter.logic, conditions: filter.conditions.map((row) => ({ ...row })) }
}
function initial(): Filter {
  return props.filter ? copy(props.filter) : { logic: 'AND', conditions: [newCondition()] }
}
const draft = ref(initial())
const multiple = computed(() => draft.value.conditions.length > 1)
const ready = computed(() =>
  draft.value.conditions.every(
    ({ column, op, value }) =>
      props.columns.some((col) => col.name === column) &&
      (!needsValue(op) || op === 'eq' || op === 'ne' || value !== ''),
  ),
)
watch(
  () => props.filter,
  () => {
    draft.value = initial()
  },
)

onMounted(() => {
  const row = rows.value?.firstElementChild
  const field = row?.querySelector('input') ?? row?.querySelector('select')
  field?.focus({ preventScroll: true })
})
async function add() {
  draft.value.conditions.push(newCondition())
  await nextTick()
  rows.value?.lastElementChild?.querySelector('select')?.focus()
}
function clear() {
  if (props.filter) emit('apply', null)
  else draft.value = initial()
}
function apply() {
  if (!ready.value || props.busy) return
  const filter = copy(draft.value)
  for (const row of filter.conditions) if (!needsValue(row.op)) row.value = ''
  emit('apply', filter)
}
</script>

<template>
  <form
    class="filters"
    :class="{ multiple }"
    aria-label="筛选记录"
    @submit.prevent="apply"
    @keydown.esc.stop.prevent="emit('close')"
  >
    <div ref="rows" class="conditions">
      <div v-for="(row, i) in draft.conditions" :key="i" class="condition">
        <select v-model="row.column" aria-label="筛选字段" :title="row.column" :disabled="busy">
          <option v-for="col in columns" :key="col.name" :value="col.name">{{ col.name }}</option>
        </select>
        <select v-model="row.op" aria-label="条件" :disabled="busy">
          <option v-for="(label, op) in operators" :key="op" :value="op">{{ label }}</option>
        </select>
        <input
          v-if="needsValue(row.op)"
          v-model="row.value"
          :readonly="busy"
          aria-label="筛选值"
          placeholder="筛选值"
          autocomplete="off"
          spellcheck="false"
        />
        <span v-else />
        <button
          v-if="multiple"
          type="button"
          class="icon sub"
          title="移除条件"
          :disabled="busy"
          @click="draft.conditions.splice(i, 1)"
        >
          <Minus />
        </button>
      </div>
    </div>
    <div class="actions">
      <button type="button" class="blue" :disabled="busy" @click="add">
        <Plus />
        添加条件
      </button>
      <select v-if="multiple" v-model="draft.logic" aria-label="匹配方式" :disabled="busy">
        <option value="AND">全部满足 (AND)</option>
        <option value="OR">任一满足 (OR)</option>
      </select>
      <span class="grow" />
      <button type="button" :disabled="busy" @click="clear">清除筛选</button>
      <button class="btn primary" :disabled="busy || !ready">应用</button>
    </div>
  </form>
</template>

<style scoped>
.filters {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  background: var(--chrome);
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}
.conditions {
  flex: 1;
  min-width: 0;
  max-height: min(23vh, 180px);
  overflow: auto;
  padding: 2px;
  margin: -2px;
}
.condition {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.75fr) minmax(0, 1.5fr);
  align-items: center;
  gap: 6px;
}
.condition + .condition {
  margin-top: 6px;
}
.multiple .condition {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.75fr) minmax(0, 1.5fr) auto;
}
.multiple {
  flex-direction: column;
  align-items: stretch;
}
.multiple .conditions {
  flex: none;
}
input,
select,
button {
  min-height: 0;
  height: 26px;
  padding: 0 7px;
  font-size: inherit;
}
select {
  appearance: auto;
  text-overflow: ellipsis;
}
.actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.actions select {
  width: auto;
}
.actions button {
  gap: 3px;
  font-weight: 500;
}
.actions .btn {
  padding-inline: 14px;
}
svg {
  width: 14px;
  height: 14px;
}
@container (max-width: 620px) {
  .filters {
    flex-direction: column;
    align-items: stretch;
    padding: 6px;
    gap: 6px;
  }
  .conditions {
    flex: none;
  }
  .actions {
    gap: 2px;
  }
  .condition {
    gap: 4px;
  }
}
</style>
