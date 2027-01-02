<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDown, ArrowUp, Pin, PinOff, RotateCcw } from '@lucide/vue'
import type { Column } from '../types'
import type { GridLayout } from '../grid/layout'
import Modal from './Modal.vue'
const props = defineProps<{ layout: GridLayout; columns: Column[] }>()
defineEmits<{ close: [] }>()
const { state, arranged, order } = props.layout
const search = ref('')
const matches = computed(() =>
  arranged.value.filter((c) => {
    const col = props.columns[c]
    return [col.name, col.comment, col.ty].some((v) =>
      v?.toLowerCase().includes(search.value.trim().toLowerCase()),
    )
  }),
)
function toggle(c: number) {
  if (state.value.hidden.includes(c)) props.layout.show([c])
  else props.layout.hide([c])
}
function showMatches() {
  props.layout.show(matches.value)
  props.layout.hide(arranged.value.filter((c) => !matches.value.includes(c)))
}
function reset() {
  props.layout.reset()
  search.value = ''
}
function shift(index: number, delta: number) {
  const list = arranged.value
  props.layout.move(list[index], list[index + delta])
}
</script>
<template>
  <Modal title="管理列" :width="480" @close="$emit('close')">
    <input
      type="search"
      autofocus
      v-model="search"
      aria-label="搜索列"
      placeholder="搜索列名、类型或注释"
    />
    <div class="line column-tools">
      <span class="grow sub">可见 {{ order.length }} / {{ columns.length }} 列</span>
      <button :disabled="!matches.length || !search.trim()" @click="showMatches">只显示匹配列</button>
      <button :disabled="!state.hidden.length" @click="layout.show()">显示全部</button>
    </div>
    <div class="fields">
      <div class="line" v-for="(c, i) in matches" :key="c">
        <label class="line grow" :title="columns[c].comment">
          <input
            type="checkbox"
            :checked="!state.hidden.includes(c)"
            :disabled="order.length === 1 && order[0] === c"
            @change="toggle(c)"
          />
          <span class="name">{{ columns[c].name }}</span>
          <small class="sub name">{{ columns[c].ty }}</small>
        </label>
        <button
          class="icon"
          :class="{ blue: state.pins.includes(c) }"
          :title="(state.pins.includes(c) ? '取消冻结 ' : '冻结 ') + columns[c].name"
          @click="layout.pin([c], !state.pins.includes(c))"
        >
          <PinOff v-if="state.pins.includes(c)" />
          <Pin v-else />
        </button>
        <button
          class="icon"
          :title="'上移 ' + columns[c].name"
          :disabled="!!search.trim() || !i || i === state.pins.length"
          @click="shift(i, -1)"
        >
          <ArrowUp />
        </button>
        <button
          class="icon"
          :title="'下移 ' + columns[c].name"
          :disabled="!!search.trim() || i === matches.length - 1 || i + 1 === state.pins.length"
          @click="shift(i, 1)"
        >
          <ArrowDown />
        </button>
      </div>
      <p v-if="!matches.length" class="center sub">没有匹配的列</p>
    </div>
    <footer>
      <button class="btn" @click="reset">
        <RotateCcw />
        重置布局
      </button>
      <span class="grow sub">自动保存在本机</span>
      <button class="btn primary" @click="$emit('close')">完成</button>
    </footer>
  </Modal>
</template>
<style scoped>
.column-tools {
  font-size: 12px;
  padding-block: 8px;
}
.fields {
  max-height: min(46vh, 410px);
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.fields > .line {
  padding: 3px 7px;
  gap: 3px;
}
.fields > .line:hover {
  background: var(--hover);
}
.fields label {
  min-width: 0;
  cursor: pointer;
  height: 28px;
}
.fields label input {
  appearance: auto;
  width: 14px;
  height: 14px;
  accent-color: var(--blue);
  flex: none;
}
.fields small {
  max-width: 40%;
}
footer .sub {
  font-size: 11px;
}
</style>
