<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Search, ArrowUpRight } from '@lucide/vue'
import type { FieldGraph, FieldRow } from '../lineage/fields'
import { objectName, type DiagramNode } from '../lineage/model'
import Modal from './Modal.vue'

const props = defineProps<{ fields: FieldGraph; nodes: DiagramNode[] }>()
const emit = defineEmits<{ select: [id: string, row: FieldRow] }>()
const visible = ref(false)
const scope = ref<string>()
const query = ref('')
const input = ref<HTMLInputElement>()
const results = ref<HTMLElement>()
const cursor = ref(0)
const page = 80
const limit = ref(page)
const object = computed(() => props.nodes.find((n) => n.id === scope.value))
const index = computed(() =>
  props.nodes.flatMap((node) => {
    const note = node.metadata?.comment?.trim()
    return (props.fields.rows.get(node.id) ?? []).map((row) => {
      const label = props.fields.label(row)
      const comment = row.comment?.text ?? row.sourceComments?.map((c) => c.text).join('、')
      const description = [comment, note].filter(Boolean).join(' · ')
      return { row, label, description, text: (label + ' ' + description).toLowerCase() }
    })
  }),
)
const matches = computed(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/)
  return index.value.filter(
    ({ row, text }) =>
      (!scope.value || scope.value === row.nodeId) && terms.every((term) => text.includes(term)),
  )
})
function reset() {
  cursor.value = 0
  limit.value = page
  if (results.value) results.value.scrollTop = 0
}
watch([query, scope], reset)
watch(
  () => props.fields,
  () => (visible.value = false),
)
function open(node?: string) {
  scope.value = node
  query.value = ''
  reset()
  visible.value = true
  nextTick(() => input.value?.focus())
}
function allObjects() {
  scope.value = undefined
  input.value?.focus()
}
// In WebKit a mouse click can leave focus on the document. Keep Find local to
// the editor and modal dialogs when either is handling keyboard input.
function shortcut(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    e.isComposing ||
    e.altKey ||
    e.shiftKey ||
    !(e.metaKey || e.ctrlKey) ||
    e.key.toLowerCase() !== 'f'
  )
    return
  if (
    document.querySelector('dialog[open]') ||
    (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]'))
  )
    return
  e.preventDefault()
  open()
}
onMounted(() => window.addEventListener('keydown', shortcut))
onBeforeUnmount(() => window.removeEventListener('keydown', shortcut))
function pick(row: FieldRow) {
  visible.value = false
  emit('select', row.nodeId, row)
}
async function keys(e: KeyboardEvent) {
  if (e.isComposing || !matches.value.length) return
  if (e.key === 'Enter') {
    // WebKit otherwise activates the newly focused graph button as the dialog closes.
    e.preventDefault()
    return pick(matches.value[cursor.value].row)
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  cursor.value = Math.min(
    matches.value.length - 1,
    Math.max(0, cursor.value + (e.key === 'ArrowDown' ? 1 : -1)),
  )
  if (cursor.value >= limit.value) limit.value += page
  await nextTick()
  results.value?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
}
defineExpose({ open })
</script>
<template>
  <button
    class="find"
    title="搜索字段 (⌘F)"
    aria-label="搜索字段"
    aria-keyshortcuts="Meta+f Control+f"
    @click="open()"
  >
    <Search />
    <span>搜索字段</span>
  </button>
  <Modal v-if="visible" title="搜索字段" :width="496" @close="visible = false">
    <input
      ref="input"
      v-model="query"
      autofocus
      aria-label="搜索表名、字段名或备注"
      placeholder="表名、字段名或备注"
      aria-controls="field-matches"
      :aria-activedescendant="matches.length ? 'match-' + cursor : undefined"
      @keydown="keys"
    />
    <div class="summary">
      <span v-if="object" class="name" :title="objectName(object)">{{ objectName(object) }}</span>
      <button v-if="object" class="link" @click="allObjects">全部对象</button>
      <span class="grow"></span>
      <small role="status">{{ matches.length }} 个字段</small>
    </div>
    <div id="field-matches" ref="results" role="listbox" aria-label="匹配字段" class="matches">
      <button
        v-for="({ row, label, description }, i) in matches.slice(0, limit)"
        :id="'match-' + i"
        :key="i"
        role="option"
        :aria-selected="i === cursor"
        :aria-label="label"
        :title="[label, description, fields.expression(row)].filter(Boolean).join('\n')"
        @click="pick(row)"
      >
        <span>
          <code>{{ label }}</code>
          <small v-if="description">{{ description }}</small>
          <small v-if="row.pending || row.name === '*'" class="amber">
            {{ row.pending ? '来源待定' : '通配符未展开' }}
          </small>
        </span>
        <ArrowUpRight />
      </button>
      <p v-if="!matches.length">没有匹配的字段</p>
    </div>
    <button v-if="matches.length > limit" class="link more" @click="limit += page">显示更多</button>
  </Modal>
</template>
<style scoped>
.find {
  height: 25px;
  font-size: 11px;
  gap: 5px;
  padding: 0 6px;
  flex: none;
  color: var(--fg);
}
.find svg,
.matches svg {
  width: 14px;
  height: 14px;
}
.summary {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  font-size: 12px;
}
.summary small,
.matches small,
p {
  color: var(--sub);
  font-size: 12px;
}
.matches {
  max-height: 52vh;
  overflow: auto;
}
.matches button {
  width: 100%;
  justify-content: space-between;
  text-align: left;
  white-space: normal;
  padding: 8px 10px;
}
.matches button[aria-selected='true'] {
  background: var(--select);
  color: var(--blue);
}
.matches span {
  display: grid;
  gap: 2px;
  overflow-wrap: anywhere;
}
.matches code {
  font: 12px var(--mono);
}
.matches small.amber {
  color: var(--amber);
}
.more,
p {
  margin: 8px auto 0;
  text-align: center;
}
@container (max-width: 540px) {
  .find span {
    display: none;
  }
}
</style>
