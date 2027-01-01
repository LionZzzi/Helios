<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ChevronDown, Play } from '@lucide/vue'
import type { Kind, QueryParameter } from '../types'
import { binding, inputError, parameterKind, preview, type Input } from '../sql/parameters'
import Modal from './Modal.vue'

const props = defineProps<{
  sql: string
  kind: Kind
  target: string
  inputs: Pick<Input, 'name' | 'positions'>[]
  previous?: QueryParameter[]
  next: boolean
  production: boolean
}>()
const emit = defineEmits<{ close: []; confirm: [values: QueryParameter[]] }>()
// Reuse values from the estimate, never its offsets. ANALYZE changes the prefix.
const previous = new Map(props.previous?.map((p) => [p.name, p]))
const rows = ref<Input[]>(
  props.inputs.map((p) => {
    const last = previous.get(p.name)
    return {
      ...p,
      type: last?.kind ?? 'auto',
      text: last?.value ?? '',
      mode: last?.value === null ? 'null' : last?.value === '' ? 'empty' : 'value',
    }
  }),
)
const types = {
  text: '文本',
  integer: '整数',
  decimal: '小数',
  boolean: '布尔',
  date: '日期',
  timestamp: '日期时间',
}
const focused = ref(0)
const previewBox = ref<HTMLElement>()
function revealParameter() {
  const box = previewBox.value
  const mark = box?.querySelector('.highlight')
  if (!box || !mark) return
  const bounds = box.getBoundingClientRect()
  const rect = mark.getBoundingClientRect()
  if (rect.top < bounds.top || rect.bottom > bounds.bottom)
    box.scrollTop += rect.top - bounds.top - bounds.height / 2
}
onMounted(revealParameter)
watch(focused, revealParameter, { flush: 'post' })
const submitted = ref(false)
const rendered = computed(() => preview(props.sql, rows.value, props.kind))
const errors = computed(() => rows.value.map(inputError))
function submit() {
  submitted.value = true
  const first = errors.value.findIndex(Boolean)
  if (first !== -1) {
    fields.value?.querySelectorAll<HTMLInputElement>('input[type="text"]')[first]?.focus()
    return
  }
  emit('confirm', rows.value.map(binding))
}
const fields = ref<HTMLElement>()
const placeholder = (row: Input) => {
  if (row.mode === 'null') return 'NULL'
  if (row.mode === 'empty') return "''"
  switch (row.type) {
    case 'date':
      return 'YYYY-MM-DD'
    case 'timestamp':
      return 'YYYY-MM-DD HH:mm:ss'
    case 'boolean':
      return 'true / false'
    default:
      return '输入值'
  }
}
</script>

<template>
  <Modal title="执行参数" :width="690" @close="emit('close')">
    <form autocomplete="off" @submit.prevent="submit">
      <div class="target">
        <span class="name" :class="{ danger: production }">{{ target }}</span>
        <span class="grow" />
        {{ rows.length }} 个参数
      </div>
      <div class="labels line">
        <span>参数</span>
        <span>类型</span>
        <span>值</span>
        <span>空值</span>
      </div>
      <div class="fields" ref="fields">
        <div v-for="(row, i) in rows" :key="row.name" class="line" @focusin="focused = i">
          <div class="key">
            <strong class="name" :title="row.name">{{ row.name }}</strong>
            <small v-if="row.positions.length > 1">×{{ row.positions.length }}</small>
          </div>
          <div class="select">
            <select v-model="row.type" :aria-label="row.name + ' 的类型'" :disabled="row.mode === 'empty'">
              <option value="auto">
                自动{{ row.text && row.mode === 'value' ? ' · ' + types[parameterKind(row)] : '' }}
              </option>
              <option v-for="(label, type) in types" :key="type" :value="type">{{ label }}</option>
            </select>
            <ChevronDown />
          </div>
          <div class="value">
            <input
              type="text"
              v-model="row.text"
              :placeholder="placeholder(row)"
              :aria-label="row.name + ' 的值'"
              :disabled="row.mode !== 'value'"
              :autofocus="i === 0"
              spellcheck="false"
              :aria-invalid="!!errors[i] && submitted"
            />
            <button
              type="button"
              class="empty"
              :disabled="row.mode === 'null'"
              :aria-label="row.name + ' 设为空串'"
              :aria-pressed="row.mode === 'empty'"
              @click="row.mode = row.mode === 'empty' ? 'value' : 'empty'"
            >
              空串
            </button>
          </div>
          <label class="remember">
            <input
              type="checkbox"
              v-model="row.mode"
              true-value="null"
              false-value="value"
              :aria-label="row.name + ' 设为 NULL'"
            />
            NULL
          </label>
          <small v-if="errors[i] && (submitted || row.text)" class="danger validation">
            {{ errors[i] }}
          </small>
        </div>
      </div>
      <div class="caption">
        SQL 预览
        <span class="grow" />
        文本无需引号，执行时单独绑定
      </div>
      <pre
        ref="previewBox"
        aria-label="SQL 预览"
        dir="ltr"
      ><span v-for="(part,i) in rendered" :key="i" :class="{marker:part.index!==undefined,highlight:part.index===focused}">{{ part.text }}</span></pre>
      <footer>
        <small>参数值不会写入执行历史</small>
        <span class="grow" />
        <button type="button" class="btn" @click="emit('close')">取消</button>
        <button class="btn primary">
          <Play v-if="!next" />
          {{ next ? '下一步' : '执行' }}
        </button>
      </footer>
    </form>
  </Modal>
</template>

<style scoped>
.target,
.key,
.caption {
  display: flex;
  align-items: center;
  gap: 8px;
}
.target,
.caption,
.labels {
  color: var(--sub);
  font-size: 12px;
}
.target {
  margin: -6px 0 15px;
}
.line {
  display: grid;
  grid-template-columns: minmax(75px, 1fr) 116px minmax(150px, 2fr) 62px;
  gap: 6px 12px;
  align-items: center;
  padding: 6px 4px;
}
.labels {
  border-bottom: 1px solid var(--line);
  padding-block: 4px 7px;
}
.fields {
  max-height: 34vh;
  overflow: auto;
  padding-block: 3px;
}
.key {
  font: 13px var(--mono);
  min-width: 0;
}
.line:focus-within strong {
  color: var(--blue);
}
.value {
  position: relative;
}
.value input {
  padding-right: 53px;
  font-family: var(--mono);
}
.value input[aria-invalid='true'] {
  border-color: var(--red);
}
.value input:disabled {
  background: var(--strip);
}
.empty {
  position: absolute;
  right: 5px;
  top: 4px;
  height: 24px;
  font-size: 11px;
  color: var(--sub);
}
.empty[aria-pressed='true'] {
  color: var(--blue);
  background: var(--select);
}
.validation {
  grid-column: 3/-1;
}
.caption {
  margin: 12px 0 7px;
}
pre {
  margin: 0;
  background: var(--strip);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 11px 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 21vh;
  overflow: auto;
  font: 12px/1.65 var(--mono);
  user-select: text;
  -webkit-user-select: text;
}
.marker {
  color: var(--sql-type);
  font-weight: 600;
}
.highlight {
  background: var(--select);
  color: var(--blue);
  outline: 2px solid var(--select);
  border-radius: 2px;
}
@media (max-width: 620px) {
  .line {
    grid-template-columns: minmax(0, 1fr) 120px;
  }
  .labels {
    display: none;
  }
  .validation {
    grid-column: 1/-1;
  }
}
</style>
