<script setup lang="ts">
import { computed, reactive, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ClipboardPaste,
  Columns3,
  Copy,
  Filter as FilterIcon,
  Info,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  SquarePen,
  Settings2,
  Trash2,
  Undo2,
  X,
} from '@lucide/vue'
import {
  w,
  recover,
  profileFor,
  label,
  notify,
  copy,
  copiedRow,
  ask,
  resize,
  openTable,
  openSettings,
} from '../work'
import { run, message } from '../api'
import { pageKey, tableDefault, prefs, pageSizes } from '../preferences'
import type { Cell, Change, Column, Grid, Row, Tab } from '../types'
import { describeFilter, type Filter } from '../gridFilter'
import ExportGrid from './ExportGrid.vue'
import ResultControls from './ResultControls.vue'
import type { Result } from '../queryResults'
import { useResultWindow } from '../resultWindow'
import Fold from './Fold.vue'
import GridFilter from './GridFilter.vue'
import { hasProduction, isProduction } from '../connections'
import Modal from './Modal.vue'

const props = defineProps<{ tab: Tab; result?: Result; queryMs?: number }>()
const t = props.tab,
  table = t.table
const loaded = ref<Grid>()
const grid = computed(() => props.result ?? loaded.value)
const cols = computed(() => grid.value?.columns ?? [])
const profile = computed(() => profileFor(t.id))
const production = computed(() => !!table && isProduction(profile.value, t.db))
const protectedTarget = computed(() => hasProduction(profile.value))
const editable = computed(
  () => !profile.value?.readOnly && !!table && !!loaded.value && !loaded.value.reason && !t.busy,
)
const error = ref(''),
  ms = ref(0),
  page = ref(1),
  size = ref((table && tableDefault(t)) ?? prefs.tablePageSize),
  sort = ref(''),
  desc = ref(false)
const filter = ref<Filter | null>(null)
const filterText = computed(() => filter.value && describeFilter(filter.value))
const whereButton = ref<HTMLButtonElement>()
const selected = ref<{ r: number; c: number }>(),
  editing = ref<{ r: number; c: number; expanded: boolean }>(),
  input = ref('')
const preview = ref(false),
  filtering = ref(false)
const scroller = ref<HTMLElement>()
const drafts = reactive(new Map<number, Change>())
const added = ref<number[]>([])
const widths = reactive<Record<number, number>>({})
const pick = computed(() => selected.value)
const rowHeader = -1
const canPasteRow = computed(
  () =>
    editable.value &&
    copiedRow.value?.tabKey === t.key &&
    pick.value &&
    drafts.get(pick.value.r)?.kind === 'insert',
)
const batch = computed(() => props.result?.batch)
const {
  indices,
  before: spaceAbove,
  after: spaceBelow,
  row: resultRow,
  scroll: scrollResults,
  reveal,
} = useResultWindow(
  () => props.result,
  scroller,
  () => selected.value?.r,
)
const visible = computed(() =>
  batch.value ? indices.value : [...added.value, ...(grid.value?.rows.map((_, i) => i) ?? [])],
)
const readonly = computed(() => (profile.value?.readOnly ? '只读连接' : grid.value?.reason))
const detail = ref<{ raw: string; text: string }>()
const contextMenu = ref<{ x: number; y: number; r: number; c: number }>()
function showMenu(e: MouseEvent, r: number, c: number) {
  selected.value = { r, c }
  contextMenu.value = {
    x: Math.min(window.innerWidth - 182, e.clientX),
    y: Math.max(3, Math.min(window.innerHeight - 270, e.clientY)),
    r,
    c,
  }
}
function hideMenu() {
  contextMenu.value = undefined
}
onMounted(() => {
  window.addEventListener('click', hideMenu)
  window.addEventListener('contextmenu', hideMenu, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('click', hideMenu)
  window.removeEventListener('contextmenu', hideMenu, true)
})
function cellDetail(r: number, c: number) {
  selected.value = { r, c }
  const v = value(r, c)
  const raw = v ?? display(v)
  let text = raw
  if (/^\s*[{[]/.test(text))
    try {
      text = JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      /* plain text */
    }
  detail.value = { raw, text }
}
function filterSelection() {
  const v = pick.value
  if (!v) return
  const data = value(v.r, v.c)
  setFilter({
    logic: 'AND',
    conditions: [{ column: cols.value[v.c].name, op: data === null ? 'null' : 'eq', value: data ?? '' }],
  })
}
const pending = computed(() => Array.from(drafts.entries()))
const showPageSettings = ref(false)
function showDefaults() {
  showPageSettings.value = false
  openSettings('tablePageSize')
}
function savePageSize(inherit: boolean) {
  try {
    if (inherit) localStorage.removeItem(pageKey(t))
    else localStorage.setItem(pageKey(t), String(size.value))
    showPageSettings.value = false
    notify('下次打开此表时，每页显示 ' + (inherit ? prefs.tablePageSize : size.value) + ' 行')
  } catch {
    notify('无法保存此表的分页设置', true)
  }
}
let nextId = 0
function before(r: number): Row {
  return Object.fromEntries(cols.value.map((col, i) => [col.name, grid.value!.rows[r][i]]))
}
function value(r: number, c: number): Cell | undefined {
  const change = drafts.get(r),
    key = cols.value[c].name
  if (change && change.kind !== 'delete' && Object.hasOwn(change.values, key)) return change.values[key]
  return batch.value ? resultRow(r)?.[c] : grid.value?.rows[r]?.[c]
}
function changed(r: number, col: Column) {
  const d = drafts.get(r)
  return d && d.kind !== 'delete' && Object.hasOwn(d.values, col.name)
}
function record(r: number, change?: Change) {
  if (change) drafts.set(r, change)
  else drafts.delete(r)
  t.dirty = drafts.size > 0
}
function reset() {
  editing.value = undefined
  selected.value = undefined
  drafts.clear()
  added.value = []
  t.dirty = false
  error.value = ''
}
async function rollback() {
  if (
    await ask('回滚所有变更？', '未提交的增删改会被丢弃，数据库中的记录不会改变。', '回滚', undefined, true)
  )
    reset()
}
async function load(nextFilter?: Filter | null) {
  if (!table || t.busy || !w.online.has(t.id)) return
  t.busy = true
  error.value = ''
  selected.value = undefined
  const start = performance.now()
  try {
    loaded.value = await run<Grid>(t.id, t.db, {
      action: 'page',
      table,
      page: nextFilter === undefined ? page.value : 1,
      size: size.value,
      sort: sort.value,
      desc: desc.value,
      filter: nextFilter === undefined ? filter.value : nextFilter,
    })
    if (nextFilter !== undefined) {
      filter.value = nextFilter
      page.value = 1
    }
    ms.value = Math.round(performance.now() - start)
    if (scroller.value) scroller.value.scrollTop = 0
  } catch (e) {
    error.value = message(e)
    // A rejected predicate leaves the previous page and its field list available for correction.
    if (nextFilter === undefined) loaded.value = undefined
  } finally {
    t.busy = false
  }
}
function canReload() {
  if (t.busy) return false
  if (t.dirty) {
    notify('请先提交或回滚表格变更')
    return false
  }
  return true
}
function reload(fn?: () => void) {
  if (!canReload()) return
  fn?.()
  void load()
}
function sortBy(c: string) {
  if (!table) return
  reload(() => {
    if (sort.value === c && desc.value) {
      sort.value = ''
      desc.value = false
    } else {
      desc.value = sort.value === c
      sort.value = c
    }
    page.value = 1
  })
}
function changeSize(e: Event) {
  const el = e.target as HTMLSelectElement
  if (t.dirty) {
    el.value = String(size.value)
    notify('请先提交或回滚表格变更')
    return
  }
  reload(() => {
    size.value = Number(el.value)
    page.value = 1
  })
}
function setFilter(next: Filter | null) {
  if (canReload()) void load(next)
}
function closeFilter() {
  filtering.value = false
  whereButton.value?.focus()
}
function canEdit(r: number, c: number) {
  const col = cols.value[c]
  return (
    editable.value && !!col && !col.generated && !(r >= 0 && col.pk) && drafts.get(r)?.kind !== 'delete'
  )
}
async function edit(r: number, c: number) {
  if (!canEdit(r, c)) {
    if (editable.value) notify('此字段由数据库生成或用于定位记录，不可修改')
    else if (grid.value?.reason) notify(grid.value.reason)
    return
  }
  selected.value = { r, c }
  input.value = value(r, c) ?? ''
  editing.value = { r, c, expanded: needsExpandedCell(input.value) }
  if (editing.value.expanded) return
  await nextTick()
  const field = scroller.value?.querySelector<HTMLInputElement>('.cell-editor')
  field?.focus()
  field?.select()
}
function write(r: number, c: number, v: Cell | undefined) {
  if (!canEdit(r, c)) return
  const col = cols.value[c]
  const prev = drafts.get(r)
  const values: Row = Object.assign(Object.create(null), prev && prev.kind !== 'delete' ? prev.values : {})
  if (v === undefined || v === grid.value!.rows[r]?.[c]) delete values[col.name]
  else values[col.name] = v
  if (r < 0) record(r, { kind: 'insert', values })
  else if (Object.keys(values).length) record(r, { kind: 'update', values, before: before(r) })
  else record(r)
}
function finish(save = true) {
  if (!editing.value) return
  const { r, c } = editing.value
  editing.value = undefined
  if (save) write(r, c, input.value)
}
async function insert() {
  if (!editable.value) return
  const r = --nextId
  added.value.unshift(r)
  record(r, { kind: 'insert', values: {} })
  const c = cols.value.findIndex((col) => !col.generated)
  selected.value = { r, c: Math.max(c, 0) }
  await nextTick()
  scroller.value?.focus({ preventScroll: true })
  if (scroller.value) scroller.value.scrollTop = 0
}
async function remove(r: number) {
  if (!editable.value) return
  if (r < 0) {
    added.value = added.value.filter((i) => i !== r)
    record(r)
    selected.value = undefined
  } else if (drafts.get(r)?.kind === 'delete') record(r)
  else {
    const original = grid.value
    if (
      prefs.confirmDelete &&
      !(await ask(
        '标记删除此行？',
        table!.name + ' · 第 ' + rowNum(r) + ' 行。提交前可以撤销。',
        '标记删除',
        undefined,
        true,
      ))
    )
      return
    if (editable.value && original === grid.value) record(r, { kind: 'delete', before: before(r) })
  }
}
function rowNum(r: number) {
  return r < 0 ? '+' : (page.value - 1) * size.value + r + 1
}
function display(v: Cell | undefined) {
  return v === null ? 'NULL' : v === undefined ? 'DEFAULT' : v === '' ? "''" : v
}
const previewLimit = 256
function needsExpandedCell(v: Cell | undefined) {
  return v != null && (v.length > previewLimit || /[\r\n]/.test(v))
}
function cellPreview(v: Cell | undefined) {
  if (v === null) return prefs.nullLabel
  if (v === undefined) return display(v)
  const text =
    v.length > previewLimit ? v.slice(0, previewLimit).replace(/[\uD800-\uDBFF]$/, '') + '...' : v
  if (!/[\r\n]/.test(text)) return text
  return text.split(/[\r\n]/).find((line) => /\S/.test(line)) ?? ''
}
function width(c: number, i: Column) {
  if (widths[c]) return widths[c]
  const len = (s: string) => s.replace(/[^\x00-\xff]/g, 'xx').length
  const cellLengths = grid.value?.rows.slice(0, 30).map((r) => len(cellPreview(r[c]))) ?? []
  return Math.min(290, Math.max(94, len(i.name) * 8 + 50, Math.max(...cellLengths) * 7.6 + 30))
}
function drag(e: PointerEvent, c: number, col: Column) {
  const start = width(c, col)
  resize(e, (dx) => (widths[c] = Math.max(64, start + dx)))
}
function copyCell() {
  const s = pick.value
  if (!s || s.c === rowHeader) return
  if (batch.value && !resultRow(s.r)) return notify('数据加载中，请稍后再复制')
  void copy(value(s.r, s.c) ?? 'NULL')
}
function copyRow() {
  if (!pick.value) return
  const { r } = pick.value
  if (batch.value && !resultRow(r)) return notify('数据加载中，请稍后再复制')
  const cells = cols.value.map((_, c) => value(r, c))
  const text = cells.map((v) => (v === undefined ? 'DEFAULT' : (v ?? 'NULL'))).join('\t')
  const row = editable.value
    ? { tabKey: t.key, fields: new Map(cols.value.map((col, c) => [col.name, cells[c]] as const)) }
    : undefined
  void copy(text, row)
}
function pasteRow(event?: ClipboardEvent) {
  const row = copiedRow.value
  if (editing.value || !canPasteRow.value || !pick.value || !row) return
  event?.preventDefault()
  if (
    event &&
    row.clipboardText !== undefined &&
    event.clipboardData?.getData('text/plain') !== row.clipboardText
  ) {
    copiedRow.value = undefined
    notify('剪贴板内容已更改，请在本表重新复制整行')
    return
  }
  const { r } = pick.value
  const values: Row = Object.create(null)
  const missingKeys: string[] = []
  for (const [c, col] of cols.value.entries()) {
    if (col.generated) continue
    const v = col.pk || !row.fields.has(col.name) ? value(r, c) : row.fields.get(col.name)
    if (col.pk && v == null && col.default == null) missingKeys.push(col.name)
    if (v !== undefined) values[col.name] = v
  }
  record(r, { kind: 'insert', values })
  scroller.value?.focus({ preventScroll: true })
  notify(missingKeys.length ? '已粘贴，提交前请填写主键 ' + missingKeys.join('、') : '已粘贴到新增行')
}
function onKey(e: KeyboardEvent) {
  if (editing.value || !pick.value) return
  const { r, c } = pick.value
  if (e.key === 'Enter' && editable.value && c !== rowHeader) {
    e.preventDefault()
    void edit(r, c)
  } else if ((e.metaKey || e.ctrlKey) && e.key === 'c') {
    e.preventDefault()
    if (c === rowHeader) copyRow()
    else copyCell()
  } else if ((e.metaKey || e.ctrlKey) && e.key === 'v') {
    if (e.metaKey && canPasteRow.value && copiedRow.value?.clipboardText !== undefined) {
      // WebKit can dispatch native paste to a selection in a hidden SQL editor instead of the focused grid.
      window.getSelection()?.removeAllRanges()
      return
    }
    e.preventDefault()
    pasteRow()
  } else if (e.key.startsWith('Arrow')) {
    e.preventDefault()
    const i =
      (batch.value ? r : visible.value.indexOf(r)) +
      (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0)
    const j = c + (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0)
    if (
      i >= 0 &&
      i < (batch.value?.loaded ?? visible.value.length) &&
      j >= rowHeader &&
      j < cols.value.length
    ) {
      if (batch.value) reveal(i)
      selected.value = { r: batch.value ? i : visible.value[i], c: j }
      nextTick(() =>
        scroller.value?.querySelector('td.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
      )
    }
  }
}
function summary(change: Change) {
  const entries =
    change.kind === 'insert'
      ? []
      : cols.value.filter((col) => col.pk).map((col) => col.name + ' = ' + display(change.before[col.name]))
  return entries.join(', ')
}
function showPreview() {
  preview.value = true
  error.value = ''
}
function endInput(save: boolean) {
  finish(save)
  scroller.value?.focus()
}
async function commit() {
  if (!table || !editable.value || !drafts.size) return
  t.busy = true
  error.value = ''
  const n = drafts.size
  try {
    await run(t.id, t.db, {
      action: 'commit',
      table,
      changes: [...drafts.values()],
      production: protectedTarget.value,
    })
    preview.value = false
    reset()
    notify('已提交 ' + n + ' 条变更')
  } catch (e) {
    error.value = message(e)
    return
  } finally {
    t.busy = false
  }
  await load()
}
onMounted(load)
onBeforeUnmount(() => {
  if (copiedRow.value?.tabKey === t.key) copiedRow.value = undefined
})
watch(
  () => t.refresh,
  () => reload(),
)
watch(
  () => props.result,
  () => {
    selected.value = undefined
    Object.keys(widths).forEach((k) => delete widths[Number(k)])
  },
)
</script>
<template>
  <section
    class="grid-view"
    :class="{ production }"
    :data-env="production ? '生产环境 · ' + profile?.name : ''"
  >
    <template v-if="table">
      <div class="bar grid-head">
        <strong class="tag name">{{ table.name }}</strong>
        <span class="tag sub name">{{ table.schema === t.db ? t.db : table.schema + '@' + t.db }}</span>
        <span class="grow" />
        <span v-if="production" class="env-tag">生产</span>
        <span class="sub">{{ cols.length }} 字段</span>
        <ExportGrid v-if="grid" :grid="grid" :name="table.name" />
        <button :disabled="!w.online.has(t.id)" @click="openTable(t.id, t.db, table, 'structure')">
          <Columns3 />
          表结构
        </button>
      </div>
      <div class="bar grid-actions">
        <button
          ref="whereButton"
          class="clause"
          :class="{ on: filter }"
          :disabled="!cols.length && !filtering"
          :aria-expanded="filtering"
          :aria-controls="'where-' + t.key"
          @click="filtering = !filtering"
        >
          <FilterIcon />
          WHERE
          <ChevronRight class="chev" :class="{ rotated: filtering }" />
          <span v-if="filterText" class="name" :title="filterText">{{ filterText }}</span>
        </button>
        <button v-if="filter && !filtering" class="icon" title="清除筛选" @click="setFilter(null)">
          <X />
        </button>
        <label class="clause order">
          ORDER BY
          <select
            aria-label="排序字段"
            :value="sort"
            @change="sortBy(($event.target as HTMLSelectElement).value)"
          >
            <option value="">默认</option>
            <option v-for="col in cols" :key="col.name">{{ col.name }}</option>
          </select>
        </label>
        <button
          v-if="sort"
          class="icon"
          title="切换排序"
          @click="
            reload(() => {
              desc = !desc
              page = 1
            })
          "
        >
          <ArrowDown v-if="desc" />
          <ArrowUp v-else />
        </button>
        <span class="grow" />
        <button title="刷新" :disabled="t.busy" @click="reload()">
          <RefreshCw :class="{ spin: t.busy }" />
          <span class="refresh-label">刷新</span>
        </button>
        <span v-if="readonly" class="sub" :title="readonly">
          <LockKeyhole />
          只读
        </span>
        <template v-else>
          <button
            aria-label="复制整行"
            title="复制整行 (选中行号后按 ⌘C)"
            :disabled="!pick || !editable"
            @click="copyRow"
          >
            <Copy />
            <span class="row-label">复制整行</span>
          </button>
          <button :disabled="!editable" @click="insert">
            <Plus />
            新增行
          </button>
          <button
            aria-label="粘贴整行"
            title="粘贴整行到新增行 (⌘V)"
            :disabled="!canPasteRow"
            @click="pasteRow()"
          >
            <ClipboardPaste />
            <span class="row-label">粘贴整行</span>
          </button>
          <button
            class="icon"
            :disabled="!pick || !editable"
            :title="pick && drafts.get(pick.r)?.kind === 'delete' ? '撤销删除' : '删除行'"
            @click="pick && remove(pick.r)"
          >
            <Undo2 v-if="pick && drafts.get(pick.r)?.kind === 'delete'" />
            <Trash2 v-else />
          </button>
          <button class="commit" :disabled="!drafts.size || t.busy" @click="showPreview">
            <Save />
            提交{{ drafts.size ? ' ' + drafts.size : '' }}
          </button>
          <button :disabled="!drafts.size || t.busy" @click="rollback">
            <RotateCcw />
            回滚
          </button>
        </template>
      </div>
      <Fold :open="filtering">
        <GridFilter
          :id="'where-' + t.key"
          :columns="cols"
          :selected="pick && cols[pick.c]?.name"
          :filter="filter"
          :busy="t.busy"
          @apply="setFilter"
          @close="closeFilter"
        />
      </Fold>
    </template>
    <div v-if="error && !preview" class="failure">{{ error }}</div>
    <div v-if="!grid" class="center sub">
      <LoaderCircle v-if="t.busy" class="spin" />
      <template v-if="table && profile && !w.online.has(t.id)">
        连接后重新加载数据
        <button class="link" @click="recover(profile)">连接 {{ profile.name }}</button>
      </template>
      <template v-else>{{ t.busy ? '加载中…' : '未加载数据' }}</template>
    </div>
    <template v-else>
      <div v-if="batch && !cols.length" class="center sub">暂无数据</div>
      <div v-else-if="!cols.length" class="center sub">
        <Check class="green" />
        执行成功 · {{ grid.affected }} 行受影响
      </div>
      <div
        v-else
        ref="scroller"
        class="grid-scroll"
        tabindex="0"
        @scroll="scrollResults"
        @keydown="onKey"
        @paste="pasteRow"
      >
        <table class="data" :class="{ results: !table, virtual: batch, unstriped: !prefs.stripes }">
          <colgroup>
            <col :style="{ width: batch ? '72px' : '48px' }" />
            <col v-for="(col, c) in cols" :key="c" :style="{ width: width(c, col) + 'px' }" />
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              <th
                v-for="(col, c) in cols"
                :key="c"
                :class="{ sortable: table }"
                :title="[col.name, col.ty, col.comment].filter(Boolean).join(' · ')"
                @click="sortBy(col.name)"
              >
                <div class="line">
                  <KeyRound v-if="col.pk" class="amber" />
                  <b class="name">{{ col.name }}</b>
                  <i class="grow" />
                  <template v-if="table">
                    <ArrowUpDown v-if="sort !== col.name" class="muted" />
                    <ArrowDown v-else-if="desc" class="blue" />
                    <ArrowUp v-else class="blue" />
                  </template>
                </div>
                <small
                  v-if="col.ty"
                  class="name"
                  :class="/int|num|float|double|decimal|real/i.test(col.ty) ? 'blue' : 'green'"
                >
                  {{ col.ty }}
                </small>
                <i class="handle x" @pointerdown.stop="drag($event, c, col)" @click.stop />
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="batch && spaceAbove" aria-hidden="true" class="row-spacer">
              <td :colspan="cols.length + 1" :style="{ height: spaceAbove + 'px' }" />
            </tr>
            <tr
              v-for="r in visible"
              :key="r"
              :class="[drafts.get(r)?.kind, { focus: pick?.r === r, stripe: batch && r % 2 === 1 }]"
              :aria-selected="pick?.r === r && pick.c === rowHeader"
            >
              <td
                class="row-index"
                :class="{ sel: pick?.r === r && pick.c === rowHeader }"
                title="选中整行 (⌘C 复制)"
                @click="selected = { r, c: rowHeader }"
              >
                {{ rowNum(r) }}
              </td>
              <td v-if="batch && !resultRow(r)" :colspan="cols.length" class="muted">…</td>
              <td
                v-else
                v-for="(col, c) in cols"
                :key="c"
                @contextmenu.prevent="showMenu($event, r, c)"
                :class="{
                  sel: pick?.r === r && pick.c === c,
                  modified: changed(r, col),
                  muted: value(r, c) == null,
                }"
                :title="display(value(r, c))"
                @click="selected = { r, c }"
                @dblclick="edit(r, c)"
              >
                <input
                  v-if="editing?.r === r && editing.c === c && !editing.expanded"
                  class="cell-editor"
                  v-model="input"
                  @blur="finish()"
                  @keydown.enter.stop.prevent="endInput(true)"
                  @keydown.esc.stop.prevent="endInput(false)"
                />
                <template v-else>
                  <span>{{ cellPreview(value(r, c)) }}</span>
                  <button
                    v-if="needsExpandedCell(value(r, c))"
                    class="cell-detail"
                    title="单元格详情"
                    @click.stop="cellDetail(r, c)"
                    @dblclick.stop
                    @keydown.stop
                  >
                    <Info />
                  </button>
                </template>
              </td>
            </tr>
            <tr v-if="batch && spaceBelow" aria-hidden="true" class="row-spacer">
              <td :colspan="cols.length + 1" :style="{ height: spaceBelow + 'px' }" />
            </tr>
          </tbody>
        </table>
        <div v-if="!visible.length" class="tree-empty">暂无数据</div>
      </div>
      <div class="grid-foot line" :class="{ 'result-foot': batch }">
        <ResultControls v-if="batch" :batch="batch" :ms="queryMs" />
        <template v-else>
          <span>
            {{
              table
                ? grid.rows.length
                  ? (page - 1) * size + 1 + '–' + ((page - 1) * size + grid.rows.length)
                  : '0'
                : grid.truncated
                  ? '前 ' + grid.rows.length
                  : grid.rows.length
            }}
            行
          </span>
          <span>{{ table ? ms : queryMs }} ms</span>
          <span class="grow" />
        </template>
        <template v-if="pick && pick.c !== rowHeader">
          <button class="icon" title="复制单元格" @click="copyCell"><Copy /></button>
          <template v-if="canEdit(pick.r, pick.c)">
            <button class="icon" title="编辑单元格" @click="edit(pick.r, pick.c)"><SquarePen /></button>
            <button v-if="cols[pick.c].nullable" @click="write(pick.r, pick.c, null)">设为 NULL</button>
            <button v-if="changed(pick.r, cols[pick.c])" @click="write(pick.r, pick.c, undefined)">
              还原
            </button>
          </template>
        </template>
        <span v-else-if="table" class="name" :title="readonly || grid.sql">{{ readonly || grid.sql }}</span>
        <span v-if="!batch" class="grow" />
        <template v-if="table">
          <select
            aria-label="每页行数"
            title="仅当前表数据页"
            :value="size"
            :disabled="t.busy"
            @change="changeSize"
          >
            <option v-for="n in pageSizes" :value="n" :key="n">{{ n }} / 页</option>
          </select>
          <button class="icon" title="表格分页设置" @click="showPageSettings = true"><Settings2 /></button>
          <button
            class="icon"
            title="首页"
            :disabled="page === 1 || t.busy"
            @click="reload(() => (page = 1))"
          >
            <ChevronsLeft />
          </button>
          <button
            class="icon"
            title="上一页"
            :disabled="page === 1 || t.busy"
            @click="reload(() => page--)"
          >
            <ChevronLeft />
          </button>
          {{ page }}
          <button
            class="icon"
            title="下一页"
            :disabled="!grid.truncated || t.busy"
            @click="reload(() => page++)"
          >
            <ChevronRight />
          </button>
        </template>
        <template v-else-if="!batch">只读</template>
      </div>
    </template>
    <Teleport to="body">
      <div
        v-if="contextMenu"
        class="menu cell-menu"
        :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
      >
        <template v-if="table">
          <button
            @click="
              reload(() => {
                sort = cols[contextMenu!.c].name
                desc = false
                page = 1
              })
            "
          >
            <ArrowUp />
            升序排序
          </button>
          <button
            @click="
              reload(() => {
                sort = cols[contextMenu!.c].name
                desc = true
                page = 1
              })
            "
          >
            <ArrowDown />
            降序排序
          </button>
          <button @click="filterSelection">
            <FilterIcon />
            按此值筛选
          </button>
          <hr />
        </template>
        <button @click="cellDetail(contextMenu!.r, contextMenu!.c)">
          <Columns3 />
          单元格详情
        </button>
        <button @click="copyCell">
          <Copy />
          复制单元格
        </button>
        <button @click="copyRow">
          <ClipboardPaste />
          复制整行
        </button>
        <button v-if="editable" @click="remove(contextMenu.r)" class="danger">
          <Trash2 />
          删除该行
        </button>
      </div>
    </Teleport>
    <Modal v-if="showPageSettings && table" title="表格分页设置" @close="showPageSettings = false">
      <p class="detail">
        {{ table.name }} · 当前每页 {{ size }} 行，重新打开时使用{{
          tableDefault(t) ? '此表默认值 ' + tableDefault(t) : '全局默认值 ' + prefs.tablePageSize
        }}
        行。
      </p>
      <button class="link" @click="showDefaults">修改全局设置</button>
      <footer>
        <button class="btn" :disabled="!tableDefault(t)" @click="savePageSize(true)">使用全局默认值</button>
        <button class="btn primary" @click="savePageSize(false)">设为此表的默认值</button>
      </footer>
    </Modal>
    <Modal
      v-if="editing?.expanded"
      :title="'编辑单元格 · ' + cols[editing.c].name"
      :width="620"
      @close="endInput(false)"
    >
      <textarea
        v-model="input"
        class="preview cell-text-editor"
        aria-label="单元格原文"
        autofocus
        spellcheck="false"
        @keydown.meta.enter.prevent="endInput(true)"
      />
      <footer>
        <button class="btn" @click="endInput(false)">取消</button>
        <button class="btn primary" @click="endInput(true)">暂存</button>
      </footer>
    </Modal>
    <Modal v-if="detail !== undefined" title="单元格详情" :width="620" @close="detail = undefined">
      <pre class="preview">{{ detail.text }}</pre>
      <footer>
        <button class="btn" @click="copy(detail!.raw)">
          <Copy />
          复制原文
        </button>
        <button class="btn primary" @click="detail = undefined">关闭</button>
      </footer>
    </Modal>
    <Modal
      v-if="preview"
      :title="protectedTarget ? '生产环境保护 · 核对写入目标' : '提交变更'"
      :width="550"
      :busy="t.busy"
      @close="preview = false"
    >
      <p class="sub">
        {{ label(t.id, t.db) }} / {{ table?.schema }}.{{ table?.name }} · {{ drafts.size }} 条变更
      </p>
      <div class="dialog-scroll">
        <div class="change" v-for="[r, d] in pending" :key="r">
          <strong :class="d.kind === 'delete' ? 'danger' : d.kind === 'insert' ? 'green' : 'blue'">
            {{ d.kind === 'delete' ? '删除' : d.kind === 'update' ? '修改' : '新增' }}
          </strong>
          <code>{{ summary(d) }}</code>
          <div v-if="d.kind !== 'delete'">
            <div v-for="(v, k) in d.values" :key="k">
              <b>{{ k }}</b>
              &nbsp;
              <span v-if="d.kind === 'update'" class="sub">{{ display(d.before[k]) }} →</span>
              {{ display(v) }}
            </div>
            <span v-if="!Object.keys(d.values).length">使用默认值</span>
          </div>
        </div>
      </div>
      <div v-if="error" class="failure">{{ error }}</div>
      <footer>
        <button class="btn" :disabled="t.busy" @click="preview = false">取消</button>
        <button class="btn primary" :disabled="t.busy" @click="commit">
          {{ protectedTarget ? '确认生产写入' : '确认提交' }}
        </button>
      </footer>
    </Modal>
  </section>
</template>
