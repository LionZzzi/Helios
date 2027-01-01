<script setup lang="ts">
import { computed, reactive, ref, watch, nextTick, onBeforeUnmount } from 'vue'
import { Monitor, Moon, Sun, RotateCcw, Check, ChevronDown, Search, ChevronRight, X } from '@lucide/vue'
import { defaults, fontFamily, keys, prefs, systemDark, valid, type PreferenceKey } from '../preferences'
import { categories, fields } from '../preferenceCatalog'
import {
  actionNames,
  assignable,
  conflict,
  formatShortcut,
  isShortcut,
  shortcutCode,
  type Shortcut,
} from '../shortcuts'
import { ask, closeTabs, updatePreferences, settingTarget, w } from '../work'
import type { Tab } from '../types'

const { tab } = defineProps<{ tab: Tab }>()
const selected = ref(0)
const category = computed(() => categories[selected.value])
const draft = reactive({ ...prefs })
const baseline = { ...prefs }
const changed = computed(() => keys.filter((k) => prefs[k] !== draft[k]))
const conflicts = reactive(new Set<PreferenceKey>())
const errors = computed(() =>
  keys.filter((k) => !valid(k, draft[k]) || (isShortcut(k) && conflict(draft, k))),
)
const keyNotice = ref<Shortcut>()
function record(event: KeyboardEvent, key: PreferenceKey) {
  if (!isShortcut(key) || event.key === 'Tab') return
  event.preventDefault()
  if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return
  if (event.key === 'Escape') return (event.target as HTMLInputElement).blur()
  const code = shortcutCode(event)
  if (!assignable(code)) {
    keyNotice.value = key
    return
  }
  keyNotice.value = undefined
  draft[key] = code
}
const themes = [
  { id: 'system', label: '跟随系统', icon: Monitor },
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
] as const
const previewDark = computed(() => (draft.theme === 'system' ? systemDark.value : draft.theme === 'dark'))
const saved = ref(false)
const body = ref<HTMLElement>()
const find = ref('')
const selectedMatch = ref(0)
watch(find, () => (selectedMatch.value = 0))
function navigate(index: number) {
  find.value = ''
  selected.value = index
}
const highlight = ref<PreferenceKey>()
let timer: number
const matches = computed(() => {
  const words = find.value.trim().toLowerCase().split(/\s+/)
  return fields.filter((field) => words.every((word) => field.search.includes(word)))
})
function searchKey(e: KeyboardEvent) {
  const length = matches.value.length
  if (!find.value.trim() || !length || e.isComposing) return
  if (e.key === 'Enter') {
    e.preventDefault()
    void jump(matches.value[selectedMatch.value]?.key)
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    selectedMatch.value = (selectedMatch.value + (e.key === 'ArrowDown' ? 1 : -1) + length) % length
    body.value?.querySelector('#pref-match-' + selectedMatch.value)?.scrollIntoView({ block: 'nearest' })
  }
}
async function jump(key?: PreferenceKey) {
  const field = fields.find((f) => f.key === key)
  if (!field) return
  navigate(field.index)
  highlight.value = key
  clearTimeout(timer)
  timer = window.setTimeout(() => (highlight.value = undefined), 2200)
  await nextTick()
  const el = body.value?.querySelector<HTMLElement>('[data-pref="' + key + '"]')
  el?.scrollIntoView({ block: 'center' })
  el?.querySelector<HTMLElement>('input,select,button')?.focus({ preventScroll: true })
  body.value?.querySelector('nav [aria-current]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
}
watch(
  settingTarget,
  (key) => {
    if (key) {
      void jump(key)
      settingTarget.value = undefined
    }
  },
  { immediate: true, flush: 'post' },
)
onBeforeUnmount(() => clearTimeout(timer))

watch(
  changed,
  (list) => {
    tab.dirty = list.length > 0
    for (const k of conflicts) if (!list.includes(k)) conflicts.delete(k)
    saved.value = false
  },
  { flush: 'sync' },
)
// Shortcuts outside this page can also change a preference while a draft is open.
watch(
  prefs,
  () => {
    for (const key of keys) {
      if (baseline[key] === prefs[key]) continue
      if (draft[key] === baseline[key]) Object.assign(draft, { [key]: prefs[key] })
      else if (draft[key] !== prefs[key]) conflicts.add(key)
    }
    Object.assign(baseline, prefs)
  },
  { flush: 'sync' },
)

function reset() {
  for (const { fields } of category.value.groups) {
    for (const { key } of fields) {
      Object.assign(draft, { [key]: defaults[key] })
      conflicts.delete(key)
    }
  }
}
async function apply(close = false) {
  if (errors.value.length || conflicts.size) return
  const patch = Object.fromEntries(changed.value.map((k) => [k, draft[k]]))
  const impacts = [
    patch.keepHistory === false && '移除本机保存的执行历史。',
    patch.keepDrafts === false && '移除本机的工作区和 SQL 草稿快照。',
    draft.historyLimit < w.history.length &&
      '移除最早的 ' + (w.history.length - draft.historyLimit) + ' 条执行记录。',
  ].filter(Boolean)
  if (
    impacts.length &&
    !(await ask(
      '确认更改保留设置？',
      impacts.join('') + '已打开的标签和 SQL 库不受影响。',
      '移除并应用',
      undefined,
      true,
    ))
  )
    return
  if (!updatePreferences(patch)) return
  saved.value = true
  if (close) void closeTabs([tab])
}
</script>

<template>
  <section class="preferences" aria-label="全局设置" ref="body">
    <div class="pref-header">
      <strong>全局设置</strong>
      <div class="search">
        <Search />
        <input
          type="search"
          aria-label="搜索设置"
          placeholder="搜索设置…"
          v-model="find"
          :aria-activedescendant="find.trim() && matches.length ? 'pref-match-' + selectedMatch : undefined"
          @keydown="searchKey"
          @keydown.esc.stop="find = ''"
        />
        <button v-if="find" aria-label="清除搜索" @click="find = ''"><X /></button>
      </div>
    </div>
    <div class="pref-layout">
      <nav aria-label="设置分类">
        <select
          class="compact-nav"
          :value="selected"
          aria-label="选择设置分类"
          @change="navigate(Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="(item, i) in categories" :key="item.title" :value="i">{{ item.title }}</option>
        </select>
        <button
          v-for="(item, i) in categories"
          :key="item.title"
          :aria-current="!find.trim() && selected === i ? 'page' : undefined"
          @click="navigate(i)"
        >
          <component :is="item.icon" />
          {{ item.title }}
          <span class="grow" />
          <i
            v-if="item.groups.some((g) => g.fields.some((f) => changed.includes(f.key)))"
            aria-label="未应用"
          />
        </button>
      </nav>
      <div v-if="find.trim()" class="pref-scroll" :key="find">
        <div class="pref-body">
          <h2>搜索结果 · {{ matches.length }}</h2>
          <p v-if="!matches.length">没有匹配的设置，请换个关键词。</p>
          <button
            v-for="(field, index) in matches"
            :id="'pref-match-' + index"
            :key="field.key"
            class="pref-hit"
            :class="{ matched: selectedMatch === index }"
            @click="jump(field.key)"
          >
            <component :is="categories[field.index].icon" />
            <span>
              {{ field.title }}
              <small>{{ field.category }} / {{ field.group }}</small>
            </span>
            <span class="grow" />
            <ChevronRight />
          </button>
        </div>
      </div>
      <div v-else class="pref-scroll" :key="category.title">
        <div class="pref-body">
          <h2>{{ category.title }}</h2>
          <p v-if="category.title === '快捷键'">
            选中快捷键框后按下组合键。使用 ⌘ 或 Ctrl 搭配字母、数字、逗号或回车，可加
            Shift。常用编辑和系统按键保留。
          </p>
          <p v-if="category.title === '安全'">
            可能写入的 SQL
            始终需要确认。生产环境保护和只读模式在各连接的「安全」中单独管理，恢复全局默认不会改动它们。
          </p>
          <p v-if="category.title === '连接'">
            已有连接保留单独设置的值。可在「编辑连接 → 高级」中恢复继承。
          </p>
          <div v-for="group in category.groups" :key="group.title" class="pref-group">
            <h3>{{ group.title }}</h3>
            <div
              v-for="field in group.fields"
              :key="field.key"
              class="pref-row"
              :data-pref="field.key"
              :class="{ highlight: highlight === field.key }"
            >
              <div class="pref-label">
                <strong>{{ field.title }}</strong>
                <p>{{ field.hint }}</p>
                <template v-if="isShortcut(field.key)">
                  <p v-if="keyNotice === field.key" class="danger">此组合不可用，请换一个快捷键</p>
                  <p v-if="conflict(draft, field.key)" class="danger">
                    与「{{ actionNames[conflict(draft, field.key)!] }}」冲突
                  </p>
                </template>
                <p v-if="errors.includes(field.key) && field.range" class="danger" role="alert">
                  请输入 {{ field.range[0] }} 至 {{ field.range[1] }} 的整数
                </p>
              </div>
              <div v-if="isShortcut(field.key)" class="line">
                <input
                  readonly
                  data-record-shortcut
                  class="binding"
                  :value="formatShortcut(draft[field.key])"
                  :aria-invalid="errors.includes(field.key)"
                  :aria-label="field.title + '快捷键'"
                  @keydown.stop="record($event, field.key)"
                  @blur="keyNotice = undefined"
                />
                <button
                  class="icon"
                  :title="'恢复' + field.title + '快捷键'"
                  :disabled="draft[field.key] === defaults[field.key]"
                  @click="draft[field.key] = defaults[field.key]"
                >
                  <RotateCcw />
                </button>
              </div>
              <div v-else-if="field.key === 'theme'" class="segments" role="group" aria-label="主题">
                <button
                  v-for="item in themes"
                  :key="item.id"
                  :class="{ on: draft.theme === item.id }"
                  :aria-pressed="draft.theme === item.id"
                  @click="draft.theme = item.id"
                >
                  <component :is="item.icon" />
                  {{ item.label }}
                </button>
              </div>
              <div class="choice" v-else-if="field.options">
                <select :aria-label="field.title" v-model="draft[field.key]">
                  <option v-for="value in field.options" :key="value" :value="value">
                    {{ field.labels?.[value] ?? value }}{{ field.unit }}
                  </option>
                </select>
                <ChevronDown />
              </div>
              <div v-else-if="field.range" class="line">
                <input
                  type="number"
                  :aria-label="field.title"
                  :aria-invalid="errors.includes(field.key)"
                  v-model.number="draft[field.key]"
                  :min="field.range[0]"
                  :max="field.range[1]"
                />
                <span class="sub">{{ field.unit }}</span>
              </div>
              <input
                v-else
                type="checkbox"
                role="switch"
                :aria-label="field.title"
                v-model="draft[field.key]"
              />
              <div v-if="conflicts.has(field.key)" class="pref-conflict line">
                此项已在其他位置修改
                <button class="link" @click="conflicts.delete(field.key)">保留草稿</button>
                <button class="link" @click="Object.assign(draft, { [field.key]: prefs[field.key] })">
                  使用新值
                </button>
              </div>
            </div>
          </div>
          <div v-if="selected === 0" class="sample" :class="{ night: previewDark }">
            <div class="sample-head">SQL 预览</div>
            <pre
              :style="{
                fontFamily: fontFamily(draft.editorFont),
                fontSize:
                  (valid('editorSize', draft.editorSize) ? draft.editorSize : prefs.editorSize) + 'px',
              }"
            ><b>SELECT</b> id, name, created_at
<b>FROM</b> customers
<b>WHERE</b> status = <em>'active'</em>
<b>LIMIT</b> <span>100</span>;</pre>
          </div>
        </div>
      </div>
    </div>
    <footer>
      <button
        :disabled="!!find.trim()"
        @click="reset"
        title="只重置当前分类，应用后生效"
        aria-label="恢复本页默认"
      >
        <RotateCcw />
        <span>恢复本页默认</span>
      </button>
      <span class="grow" />
      <button
        v-if="errors.length || conflicts.size"
        class="danger"
        @click="jump(errors[0] ?? [...conflicts][0])"
      >
        检查设置
      </button>
      <span v-else-if="changed.length" class="sub">{{ changed.length }} 项未应用</span>
      <span v-else-if="saved" class="green line">
        <Check />
        已应用
      </span>
      <button class="btn" @click="closeTabs([tab])">关闭</button>
      <button
        class="btn"
        :disabled="!changed.length || !!errors.length || !!conflicts.size"
        @click="apply()"
      >
        应用
      </button>
      <button class="btn primary" :disabled="!!errors.length || !!conflicts.size" @click="apply(true)">
        应用并关闭
      </button>
    </footer>
  </section>
</template>
<style scoped>
.preferences,
.pref-layout {
  display: flex;
  min-height: 0;
  flex: 1;
  min-width: 0;
}
.preferences {
  flex-direction: column;
  container-type: inline-size;
}
.pref-header {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);
}
.pref-header strong {
  white-space: nowrap;
  min-width: 154px;
}
.search {
  margin: 0;
  max-width: 440px;
  flex: 1;
  min-width: 0;
  background: var(--chrome);
  height: 32px;
  border-radius: 7px;
}
.search button {
  padding: 2px;
}
.search input::-webkit-search-cancel-button {
  display: none;
}
.pref-hit {
  width: 100%;
  text-align: left;
  gap: 12px;
  padding: 12px 8px;
  border-bottom: 1px solid var(--line);
}
.pref-hit small {
  display: block;
  margin-top: 3px;
}
.pref-hit.matched {
  background: var(--select);
  color: var(--blue);
}
.pref-row.highlight {
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  box-shadow: 0 0 0 6px color-mix(in srgb, var(--blue) 8%, transparent);
  border-radius: 5px;
}
input[role='switch'] {
  cursor: pointer;
  width: 34px;
  height: 20px;
  background: var(--strong);
  border: 0;
  border-radius: 12px;
  padding: 2px;
  margin: 0;
}
input[role='switch']::before {
  content: '';
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: white;
  box-shadow: 0 1px 3px #0002;
}
input[role='switch']:checked {
  background: var(--blue);
}
input[role='switch']:checked::before {
  transform: translateX(14px);
}
input[role='switch']:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 3px;
}
nav {
  width: 176px;
  padding: 16px 10px;
  overflow: auto;
  flex: none;
  border-right: 1px solid var(--line);
  background: var(--chrome);
}
nav button {
  width: 100%;
  padding: 9px 12px;
  gap: 10px;
  margin-bottom: 3px;
  border-radius: 7px;
}
nav button[aria-current] {
  color: var(--blue);
  background: color-mix(in srgb, var(--blue) 10%, var(--surface));
  font-weight: 600;
}
nav i {
  height: 6px;
  width: 6px;
  border-radius: 50%;
  background: var(--blue);
}
.pref-scroll {
  flex: 1;
  min-width: 0;
  overflow: auto;
}
.pref-body {
  max-width: 900px;
  margin: 0 auto;
  padding: 20px clamp(20px, 3.4cqw, 42px) 20px;
}
h2,
h3,
p,
pre {
  margin: 0;
}
h2 {
  font-size: 20px;
  font-weight: 600;
}
h3 {
  font-size: 13px;
  font-weight: 600;
  color: var(--sub);
  margin: 18px 0 2px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
}
.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 20px;
  flex-wrap: wrap;
  padding: 10px 0;
}
.pref-row + .pref-row {
  border-top: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
}
.pref-label {
  flex: 1 1 176px;
}
.pref-label strong {
  font-weight: 500;
  font-size: 14px;
}
p {
  color: var(--sub);
  font-size: 12px;
  margin-top: 3px;
}
.pref-conflict {
  flex-basis: 100%;
  color: var(--amber);
  flex-wrap: wrap;
}
.segments button {
  padding: 4px 12px;
}
.choice {
  position: relative;
}
.choice svg {
  position: absolute;
  right: 8px;
  top: 9px;
  pointer-events: none;
  color: var(--sub);
  width: 14px;
  height: 14px;
}
select {
  padding-right: 30px;
  min-width: 155px;
}
input[type='number'] {
  width: 104px;
  font-variant-numeric: tabular-nums;
}
.binding {
  width: 124px;
  cursor: pointer;
  text-align: center;
  font-family: var(--mono);
}
input.binding:focus {
  background: var(--select);
}
input[aria-invalid='true'] {
  border-color: var(--red);
}
.sample {
  border-radius: 8px;
  overflow: hidden;
  margin-top: 12px;
  border: 1px solid var(--line);
  background: #fafbfc;
  color: #185b9d;
}
.sample-head {
  font:
    12px/1.5 -apple-system,
    sans-serif;
  padding: 8px 14px;
  color: #6b7081;
  border-bottom: 1px solid #88909930;
}
pre {
  padding: 13px 18px;
  line-height: 1.5;
  overflow: auto;
  user-select: text;
  -webkit-user-select: text;
}
.sample b {
  color: #1028df;
  font-weight: 400;
}
.sample em {
  color: #ad2222;
  font-style: normal;
}
.sample span {
  color: #008255;
}
.sample.night {
  background: #19191c;
  color: #9cdcfe;
}
.night .sample-head {
  color: #a7a7ad;
}
.night b {
  color: #82aaff;
}
.night em {
  color: #ecac83;
}
.night span {
  color: #7bbe76;
}
footer {
  margin: 0;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  flex-wrap: wrap;
  background: var(--chrome);
}
@container (max-width:680px) {
  .pref-header strong {
    min-width: 0;
  }
  .pref-layout {
    flex-direction: column;
  }
  nav {
    width: 100%;
    display: flex;
    gap: 4px;
    padding: 6px 10px;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
  nav button {
    width: auto;
    padding: 7px 7px;
    margin: 0;
    gap: 6px;
    font-size: 12px;
  }
  nav .grow {
    display: none;
  }
  .pref-body {
    padding: 14px 18px;
  }
  footer {
    padding: 8px;
    gap: 5px;
  }
  footer .btn {
    padding: 5px 9px;
  }
  footer > span:not(.grow) {
    display: none;
  }
}
.compact-nav {
  display: none;
}
@container (max-width:620px) {
  nav button svg {
    display: none;
  }
  nav button {
    flex: 1;
    position: relative;
    padding: 6px 4px;
  }
  nav i {
    position: absolute;
    right: 0;
    top: 0;
  }
}
@container (max-width:500px) {
  nav {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 2px;
  }
  .pref-label {
    flex-basis: 145px;
  }
  .pref-row {
    gap: 8px;
  }
  footer {
    gap: 4px;
  }
  footer button {
    font-size: 12px;
    padding-inline: 4px;
  }
  .pref-hit {
    white-space: normal;
  }
}
@container (max-width:345px) {
  nav {
    display: block;
    background: var(--chrome);
  }
  nav button,
  footer button span,
  .pref-header strong {
    display: none;
  }
  .compact-nav {
    display: block;
    appearance: auto;
    width: 100%;
    min-width: 0;
  }
  .pref-body {
    padding: 12px;
  }
  .segments {
    width: 100%;
  }
  .segments button {
    padding-inline: 4px;
  }
  .segments svg {
    display: none;
  }
  footer .btn {
    padding-inline: 6px;
  }
  footer {
    padding-inline: 6px;
  }
  .pref-label {
    flex-basis: 136px;
  }
}
</style>
