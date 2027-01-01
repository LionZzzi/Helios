<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search, Table2, ChevronDown, X, ArrowRight, ListChecks, LoaderCircle } from '@lucide/vue'
import { modes, type Item, type Mode } from '../transfer/model'
import type { TransferEndpoint } from '../transfer/endpoint'
const props = defineProps<{ from: TransferEndpoint; to: TransferEndpoint; items: Item[] }>()
const emit = defineEmits<{ select: [names: string[], value: boolean]; mode: [item: Item, mode: Mode] }>()
const search = ref('')
const visible = computed(() =>
  props.from.tables.filter((t) => t.toLowerCase().includes(search.value.trim().toLowerCase())),
)
const selected = computed(() => new Set(props.items.map((t) => t.source)))
const checked = computed(() => visible.value.filter((n) => selected.value.has(n)).length)
const bulkMode = computed(() =>
  props.items.every((t) => t.mode === props.items[0]?.mode) ? props.items[0]?.mode : '',
)
function changeAll(e: Event) {
  for (const t of props.items) emit('mode', t, (e.target as HTMLSelectElement).value as Mode)
}
</script>
<template>
  <div class="table-selection">
    <div class="source-list">
      <div class="bar section-head">
        <strong>源表</strong>
        <span class="sub">{{ from.tables.length }}</span>
        <label class="search grow">
          <Search />
          <input v-model="search" type="search" placeholder="搜索表名" aria-label="搜索源表" />
        </label>
      </div>
      <label class="remember check-all" v-if="visible.length">
        <input
          type="checkbox"
          :indeterminate="checked > 0 && checked < visible.length"
          :checked="checked === visible.length"
          @change="emit('select', visible, checked !== visible.length)"
        />
        {{ search ? '全选匹配项' : '全选' }}
        <span class="grow" />
        {{ checked }} / {{ visible.length }}
      </label>
      <div class="list" v-if="visible.length">
        <label
          class="remember source-item"
          v-for="name in visible"
          :key="name"
          :class="{ picked: selected.has(name) }"
        >
          <input
            type="checkbox"
            :aria-label="'选择源表 ' + name"
            :checked="selected.has(name)"
            @change="emit('select', [name], !selected.has(name))"
          />
          <Table2 />
          <span class="name" :title="name">{{ name }}</span>
        </label>
      </div>
      <div v-else class="center sub">
        <LoaderCircle v-if="from.loading" class="spin" />
        {{
          from.loading
            ? '正在读取…'
            : !from.ready
              ? '请选择并连接源库'
              : search
                ? '没有匹配的表'
                : '源库没有可见表'
        }}
      </div>
    </div>
    <div class="target-list">
      <div class="bar section-head">
        <strong>表映射</strong>
        <span class="sub">已选 {{ items.length }} 张</span>
        <span class="grow" />
        <template v-if="items.length > 1">
          <span class="sub">批量设置</span>
          <span class="select">
            <select :value="bulkMode" aria-label="批量设置传输方式" @change="changeAll">
              <option disabled value="">多种方式</option>
              <option
                v-for="(label, mode) in modes"
                :key="mode"
                :value="mode"
                :disabled="mode === 'append' && !to.tables.length"
              >
                {{ label }}
              </option>
            </select>
            <ChevronDown />
          </span>
        </template>
      </div>
      <div v-if="items.length" class="list">
        <div class="table-row headings">
          <span>源表</span>
          <span />
          <span>目标表</span>
          <span>传输方式</span>
        </div>
        <div v-for="item of items" :key="item.source" class="table-row">
          <span class="name" :title="item.source">{{ item.source }}</span>
          <ArrowRight class="muted" />
          <span class="select" v-if="item.mode === 'append'">
            <select
              v-model="item.target"
              :aria-label="item.source + ' 目标表'"
              @change="item.columns = undefined"
            >
              <option disabled value="">选择已有表</option>
              <option v-for="name in to.tables" :key="name" :value="name">{{ name }}</option>
            </select>
            <ChevronDown />
          </span>
          <input
            v-else
            v-model="item.target"
            :aria-label="item.source + ' 目标表'"
            placeholder="新表名称"
            spellcheck="false"
          />
          <span class="select">
            <select
              :value="item.mode"
              :aria-label="item.source + ' 传输方式'"
              @change="emit('mode', item, ($event.target as HTMLSelectElement).value as Mode)"
            >
              <option
                v-for="(label, mode) in modes"
                :key="mode"
                :value="mode"
                :disabled="mode === 'append' && !to.tables.length"
              >
                {{ label }}
              </option>
            </select>
            <ChevronDown />
          </span>
          <button
            class="icon sub"
            :title="'移除 ' + item.source"
            @click="emit('select', [item.source], false)"
          >
            <X />
          </button>
        </div>
      </div>
      <div v-else class="center empty">
        <ListChecks class="blue" />
        <strong>选择要传输的表</strong>
        <span class="sub">勾选左侧源表后，可逐表修改目标名称和传输方式。</span>
      </div>
    </div>
  </div>
</template>
<style scoped>
.table-selection {
  display: grid;
  grid-template-columns: minmax(185px, 27%) minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}
.source-list,
.target-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.source-list {
  border-right: 1px solid var(--line);
}
.section-head {
  height: 42px;
  padding: 0 13px;
  gap: 7px;
}
.search {
  flex: 1;
  min-width: 0;
  margin: 0 0 0 6px;
  background: var(--surface);
}
.list {
  overflow: auto;
  flex: 1;
}
.remember {
  padding: 0 14px;
  min-height: 32px;
  gap: 9px;
}
.check-all {
  border-bottom: 1px solid var(--line);
  background: var(--strip);
}
.source-item {
  color: var(--fg);
}
.source-item svg {
  color: var(--sub);
}
.source-item.picked {
  background: var(--select);
}
.source-item.picked svg {
  color: var(--blue);
}
.source-item:hover {
  background: var(--hover);
}
.source-item input,
.check-all input {
  accent-color: var(--blue);
  flex: none;
}
.table-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1.3fr) 119px 24px;
  gap: 8px;
  align-items: center;
  padding: 7px 12px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
}
.headings {
  color: var(--sub);
  background: var(--strip);
  min-height: 32px;
  position: sticky;
  top: 0;
  z-index: 1;
}
select,
input:not([type='checkbox']) {
  height: 29px;
  font-size: 12px;
}
select {
  padding-right: 24px;
  text-overflow: ellipsis;
}
.select {
  min-width: 0;
}
.select svg,
.icon svg {
  width: 14px;
}
.empty {
  flex-direction: column;
  padding: 16px;
  text-align: center;
}
.empty svg {
  width: 30px;
  height: 30px;
  margin-bottom: 6px;
}
.center {
  font-size: 12px;
}
.empty strong {
  font-size: 14px;
}
</style>
