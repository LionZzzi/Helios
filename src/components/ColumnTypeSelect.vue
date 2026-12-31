<script setup lang="ts">
import { computed, nextTick, onDeactivated, ref, useId, watch } from 'vue'
import { Check, ChevronDown } from '@lucide/vue'
import { typeOptions } from '../columnTypes'
import { changeType, type Field } from '../structure'

const props = defineProps<{ field: Field; pg: boolean; disabled: boolean; hint: string }>()
const id = useId()
const input = ref<HTMLInputElement>()
const menu = ref<HTMLElement>()
const anchor = ref<DOMRect>()
const term = ref<string>()
const cursor = ref(0)
let previous: Pick<Field, 'type' | 'length'>
const choices = computed(() => {
  const items = typeOptions(props.pg, !props.field.original)
  const q = term.value?.trim().toLowerCase()
  if (!q) return items
  const rank = (name: string) => (name === q ? 0 : name.startsWith(q) ? 1 : 2)
  return items
    .filter((item) => item.name.includes(q) || item.label.toLowerCase().includes(q))
    .sort((a, b) => rank(a.name) - rank(b.name))
})
const placement = computed(() => {
  const box = anchor.value!
  const above = box.top - 10
  const below = innerHeight - box.bottom - 10
  const up = below < 284 && above > below
  const width = Math.max(242, box.width)
  return {
    left: Math.min(box.left, innerWidth - width - 6) + 'px',
    top: up ? undefined : box.bottom + 4 + 'px',
    bottom: up ? innerHeight - box.top + 4 + 'px' : undefined,
    width: width + 'px',
    maxHeight: Math.min(284, up ? above : below) + 'px',
  }
})

function reveal() {
  nextTick(() => menu.value?.children[cursor.value]?.scrollIntoView({ block: 'nearest' }))
}
function show() {
  if (anchor.value || props.disabled) return
  const el = input.value!
  previous = { type: props.field.type, length: props.field.length }
  anchor.value = el.getBoundingClientRect()
  term.value = undefined
  cursor.value = Math.max(
    0,
    choices.value.findIndex((o) => o.name === previous.type.toLowerCase()),
  )
  reveal()
}
function expand() {
  if (anchor.value) return
  input.value?.focus()
  input.value?.select()
  show()
}
function close() {
  anchor.value = undefined
  term.value = undefined
}
function filter(e: Event) {
  show()
  term.value = (e.target as HTMLInputElement).value
  // Keep a partial search out of the SQL preview. Exact or custom types can
  // still be entered directly, including a complete type such as numeric(10,2).
  const q = term.value.trim().toLowerCase()
  const partial = q && choices.value.length && choices.value[0].name !== q
  Object.assign(props.field, partial ? previous : changeType(previous, term.value, props.pg))
  cursor.value = 0
  reveal()
}
function pick(name: string) {
  Object.assign(props.field, changeType(previous, name, props.pg))
  close()
  nextTick(() => input.value?.select())
}
function key(e: KeyboardEvent) {
  if (e.isComposing) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    if (!anchor.value) return expand()
    const n = choices.value.length
    if (n) cursor.value = (cursor.value + (e.key === 'ArrowDown' ? 1 : -1) + n) % n
    reveal()
  } else if (anchor.value && e.key === 'Enter') {
    e.preventDefault()
    const item = choices.value[cursor.value]
    if (item) pick(item.name)
    else close()
  } else if (anchor.value && e.key === 'Escape') {
    e.preventDefault()
    Object.assign(props.field, previous)
    close()
  }
}
function scrolled(e: Event) {
  if (e.target !== input.value && !menu.value?.contains(e.target as Node)) close()
}
watch(anchor, (box, _, cleanup) => {
  if (!box) return
  window.addEventListener('scroll', scrolled, true)
  window.addEventListener('resize', close)
  window.addEventListener('blur', close)
  cleanup(() => {
    window.removeEventListener('scroll', scrolled, true)
    window.removeEventListener('resize', close)
    window.removeEventListener('blur', close)
  })
})
onDeactivated(close)
</script>

<template>
  <div class="column-type">
    <input
      ref="input"
      role="combobox"
      aria-autocomplete="list"
      autocomplete="off"
      spellcheck="false"
      :aria-label="field.original ? '字段类型 ' + field.original.name : '字段类型'"
      :aria-expanded="!!anchor"
      :aria-controls="anchor ? id : undefined"
      :aria-activedescendant="anchor && choices[cursor] ? id + '-' + cursor : undefined"
      :value="term ?? field.type"
      placeholder="选择或输入类型"
      :title="hint"
      :disabled="disabled"
      @click="expand"
      @input="filter"
      @keydown="key"
      @blur="close"
    />
    <button
      v-if="!disabled"
      type="button"
      tabindex="-1"
      :aria-label="'选择数据类型 ' + field.name"
      :title="'选择数据类型 ' + field.name"
      @mousedown.prevent
      @click="anchor ? close() : expand()"
    >
      <ChevronDown />
    </button>
    <Teleport v-if="anchor" to="body">
      <div
        ref="menu"
        :id="id"
        class="column-type-menu"
        role="listbox"
        aria-label="数据类型"
        :style="placement"
        @mousedown.prevent
      >
        <button
          v-for="(item, i) in choices"
          :key="item.name"
          :id="id + '-' + i"
          type="button"
          role="option"
          tabindex="-1"
          :aria-label="item.name"
          :aria-selected="item.name === previous.type.toLowerCase()"
          :class="{ current: i === cursor }"
          @mousemove="cursor = i"
          @click="pick(item.name)"
        >
          <Check v-if="item.name === previous.type.toLowerCase()" />
          <span class="name">{{ item.name }}</span>
          <small>{{ item.label }}</small>
        </button>
        <div v-if="!choices.length" class="sub">按 Enter 使用输入的类型</div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.column-type {
  position: relative;
}
.column-type input:not(:disabled) {
  padding-right: 26px;
  text-overflow: ellipsis;
}
.column-type button {
  position: absolute;
  right: 2px;
  top: 2px;
  bottom: 2px;
  width: 23px;
  padding: 0;
  color: var(--sub);
}
.column-type button svg {
  width: 14px;
}
.column-type input[aria-expanded='true'] + button {
  color: var(--blue);
  transform: rotate(180deg);
}
.column-type-menu {
  position: fixed;
  z-index: 25;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  border: 1px solid var(--line);
  background: var(--raised);
  border-radius: 8px;
  box-shadow: var(--shadow);
  font-size: 12px;
  scroll-padding: 4px;
}
.column-type-menu button {
  position: relative;
  justify-content: space-between;
  width: 100%;
  height: 28px;
  padding: 0 8px 0 24px;
}
.column-type-menu svg {
  position: absolute;
  left: 6px;
  width: 14px;
  color: var(--blue);
}
.column-type-menu button.current {
  background: var(--select);
  color: var(--blue);
}
.column-type-menu .sub {
  padding: 7px;
}
</style>
