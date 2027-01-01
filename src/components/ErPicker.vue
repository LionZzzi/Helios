<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ChevronsRight, Search, Table2 } from '@lucide/vue'
import { qualified, type Entity } from '../er/model'

const props = defineProps<{
  scope: Entity[]
  qualify: boolean
  notes: Record<string, string>
  visible: Set<string>
  selection: string
  field: string
}>()
const emit = defineEmits<{
  show: [ids: Set<string> | null]
  toggle: [t: Entity]
  locate: [t: Entity, column?: string]
  close: []
}>()
const search = ref<HTMLInputElement>()
const term = ref('')
const limit = ref(100)
const name = (t: Entity) => (props.qualify ? qualified(t) : t.name)
const results = computed(() => {
  const q = term.value.trim().toLowerCase()
  const out: { t: Entity; column?: string }[] = []
  for (const t of props.scope) {
    if (
      !q ||
      [qualified(t), t.comment, props.notes[t.id], ...t.relations.map((r) => r.name)]
        .join(' ')
        .toLowerCase()
        .includes(q)
    )
      out.push({ t })
    if (q)
      for (const f of t.fields.values()) {
        if ([f.name, f.type, f.comment].join(' ').toLowerCase().includes(q)) out.push({ t, column: f.name })
      }
  }
  return out
})

function locate(t: Entity, column?: string) {
  emit('locate', t, column)
  emit('close')
}
watch(term, () => (limit.value = 100))
onMounted(() => search.value?.focus())
defineExpose({ focus: () => search.value?.select() })
</script>
<template>
  <aside class="table-picker" aria-label="选择画布表" @keydown.esc.stop.prevent="emit('close')">
    <div class="line list-tools">
      <strong class="grow">
        表
        <span class="sub">{{ visible.size }} / {{ scope.length }}</span>
      </strong>
      <button @click="emit('show', null)">全部</button>
      <button
        title="仅显示有关系的表"
        @click="emit('show', new Set(scope.filter((t) => t.relations.length).map((t) => t.id)))"
      >
        有关联
      </button>
      <button title="从画布移除所有表" @click="emit('show', new Set())">清空</button>
    </div>
    <label class="search">
      <Search />
      <input
        type="search"
        ref="search"
        placeholder="搜索表、字段或备注"
        aria-label="搜索表、字段或备注"
        v-model="term"
        @keydown.enter.prevent="results[0] && locate(results[0].t, results[0].column)"
      />
    </label>
    <div class="entries scroll grow">
      <div
        v-for="({ t, column }, i) of results.slice(0, limit)"
        :key="i"
        class="line entry"
        :class="{ current: t.id === selection && (!column || field === column) }"
      >
        <input
          type="checkbox"
          v-if="!column"
          :aria-label="'显示 ' + qualified(t)"
          :checked="visible.has(t.id)"
          @change="emit('toggle', t)"
        />
        <button
          :aria-label="'定位 ' + qualified(t) + (column ? '.' + column : '')"
          :class="{ column }"
          :title="[qualified(t), column, t.comment, notes[t.id]].filter(Boolean).join(' · ')"
          @click="locate(t, column)"
        >
          <Table2 v-if="!column" class="green" />
          <ChevronsRight v-else />
          <span class="name grow">
            {{ name(t) }}
            <b v-if="column">.{{ column }}</b>
          </span>
          <small v-if="!column && t.relations.length" title="关系数">{{ t.relations.length }}</small>
        </button>
      </div>
      <button class="link" v-if="results.length > limit" @click="limit += 100">显示更多</button>
      <p v-if="!results.length" class="sub">{{ term ? '没有匹配项' : '没有可读表' }}</p>
    </div>

    <slot />
  </aside>
</template>
<style scoped>
.table-picker {
  position: absolute;
  z-index: 6;
  top: 40px;
  left: 6px;
  background: var(--raised);
  border-radius: 8px;
  font-size: 12px;
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
  width: min(320px, 96%);
  max-height: min(470px, calc(100% - 55px));
}
.list-tools {
  flex: none;
}
.list-tools {
  padding: 10px 9px 0 13px;
  gap: 0;
}
.list-tools button {
  padding-inline: 5px;
  color: var(--sub);
}
.list-tools .sub {
  font-weight: 400;
  margin-left: 2px;
}
.search {
  margin: 8px 12px;
  height: 30px;
}
.entries {
  padding: 0 6px 8px;
}
.entry {
  gap: 3px;
  border-radius: 6px;
  padding-left: 8px;
}
.entry:hover {
  background: var(--hover);
}
.entry.current,
.entry.current:hover {
  color: var(--blue);
  background: var(--select);
}
.entry button {
  font: 12px var(--mono);
  text-align: left;
  justify-content: flex-start;
  min-width: 0;
  height: 30px;
  flex: 1;
  background: none;
}
.entry button svg {
  width: 14px;
  height: 14px;
}
.entry input {
  appearance: auto;
  accent-color: var(--blue);
  margin: 0;
  width: 13px;
  height: 13px;
  cursor: pointer;
  flex: none;
}
.entry .column {
  padding-left: 21px;
  color: var(--sub);
}
.column b {
  color: var(--blue);
}
.entries p {
  padding: 0 8px;
}
</style>
