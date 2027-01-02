<script setup lang="ts">
import { shallowRef, computed, reactive, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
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
  ChevronDown,
  Pin,
  PinOff,
  Eye,
  EyeOff,
  MoveHorizontal,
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
import GridComparison from './GridComparison.vue'
import GridColumns from './GridColumns.vue'
import SelectionStats from './SelectionStats.vue'
import ResultControls from './ResultControls.vue'
import type { Result } from '../queryResults'
import { useGridLayout } from '../grid/layout'
import { useColumnDrag } from '../grid/drag'
import { useGridSelection } from '../grid/selection'
import { compareRows, selectionText, type Source } from '../grid/read'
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
const editing = ref<{ r: number; c: number; expanded: boolean }>(),
  input = ref('')
const preview = ref(false),
  filtering = ref(false)
const scroller = ref<HTMLElement>()
const drafts = reactive(new Map<number, Change>())
const pending = computed(() => Array.from(drafts.entries()))
const added = ref<number[]>([])
const layout = useGridLayout(t, grid, cols)
const { order, state } = layout
const { ghost, begin } = useColumnDrag(scroller, layout.move, selectColumn)
const managing = ref(false)
const displayed = computed(() => {
  let offset = batch.value ? 72 : 48
  return order.value.map((c) => {
    const w = width(c, cols.value[c])
    // Keep the right side scrollable when a saved layout is opened in a narrower tab.
    const pinned = state.value.pins.includes(c) && offset + w <= viewportWidth.value - 96
    const style = pinned ? { left: offset + 'px' } : undefined
    offset += w
    return { c, col: cols.value[c], width: w, pinned, style }
  })
})
const length = computed(
  () => props.result?.batch?.loaded ?? (grid.value?.rows.length ?? 0) + added.value.length,
)
function position(r: number) {
  return r < 0 ? added.value.indexOf(r) : r + added.value.length
}
function rowId(index: number) {
  return added.value[index] ?? index - added.value.length
}
const range = useGridSelection(scroller, order, length)
const { selection, rowSelected, contains, count: cellCount, rows: rowCount } = range
const pick = computed(() => {
  const point = selection.value?.focus
  return point && { r: rowId(point.r), c: point.c }
})
const source = computed<Source>(() => {
  // Draft values are read lazily by the local scan.
  void pending.value

  return {
    grid: grid.value!,
    bands: range.bands.value,
    columns: range.columns.value,
    local: (r, c) => value(rowId(r), c),
  }
})
const rowHeader = -1
function selectColumn(c: number, e: MouseEvent) {
  const previous = selection.value
  const same = previous?.mode === 'columns'
  const focus = { r: 0, c }
  const extend = same && e.shiftKey
  const merge = same && (extend || e.metaKey || e.ctrlKey)
  range.change(
    'columns',
    extend ? previous.focus : focus,
    focus,
    merge ? previous.bands : [],
    merge && !extend && range.columns.value.includes(c),
  )
  scroller.value?.focus({ preventScroll: true })
}
function selectAll() {
  if (!length.value) return
  range.change('all', { r: 0, c: order.value[0] }, { r: 0, c: order.value[0] })
  scroller.value?.focus({ preventScroll: true })
}
const singleRow = computed(
  () => rowCount.value === 1 && (selection.value?.mode === 'rows' || selection.value?.mode === 'cells'),
)
const multipleRows = computed(() => selection.value?.mode === 'rows' && rowCount.value > 1)
const canPasteRow = computed(
  () =>
    editable.value &&
    singleRow.value &&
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
  viewportWidth,
} = useResultWindow(
  () => props.result,
  scroller,
  () => pick.value?.r,
)
const visible = computed(() =>
  batch.value ? indices.value : [...added.value, ...(grid.value?.rows.map((_, i) => i) ?? [])],
)
const readonly = computed(() => (profile.value?.readOnly ? '只读连接' : grid.value?.reason))
const detail = ref<{ raw: string; text: string }>()
const contextMenu = ref<{ x: number; y: number; r: number; c: number; header?: boolean }>()
const menuRef = ref<HTMLElement>()
const selectedColumns = range.columns
const allPinned = computed(() => selectedColumns.value.every((c) => state.value.pins.includes(c)))
function placeMenu(e: MouseEvent, r: number, c: number, header = false) {
  scroller.value?.focus({ preventScroll: true })
  contextMenu.value = { x: e.clientX, y: e.clientY, r, c, header }
  nextTick(() => {
    const menu = menuRef.value,
      position = contextMenu.value
    if (!menu || !position) return
    position.x = Math.max(4, Math.min(window.innerWidth - menu.offsetWidth - 5, position.x))
    position.y = Math.max(4, Math.min(window.innerHeight - menu.offsetHeight - 5, position.y))
  })
}
function headerMenu(e: MouseEvent, c: number) {
  if (selection.value?.mode !== 'columns' || !selectedColumns.value.includes(c)) selectColumn(c, e)
  placeMenu(e, 0, c, true)
}
function menuSort(descending: boolean) {
  const c = contextMenu.value!.c
  reload(() => {
    sort.value = cols.value[c].name
    desc.value = descending
    page.value = 1
  })
}
function copyNames(metadata = false) {
  const text = selectedColumns.value
    .map((c) => {
      const col = cols.value[c]
      return metadata ? [col.name, col.ty, col.comment ?? ''].join('\t') : col.name
    })
    .join(metadata ? '\n' : ', ')
  void copy(text)
}
function fit(columns: number[]) {
  for (const c of columns) delete state.value.widths[c]
  layout.save()
}
function closeMenu(e: KeyboardEvent) {
  if (e.key === 'Escape' && contextMenu.value) {
    e.preventDefault()
    hideMenu()
    scroller.value?.focus()
  }
}
function showMenu(e: MouseEvent, r: number, c: number) {
  if (c === rowHeader ? !rowSelected(position(r)) : !contains(position(r), c)) range.single(position(r), c)
  placeMenu(e, r, c)
}
const comparison = shallowRef<{ source: Source; same: Set<number> }>()
const comparing = ref(false)
const canCompare = computed(
  () => rowCount.value >= 2 && (selection.value?.mode === 'rows' || selection.value?.mode === 'cells'),
)
function comparisonLabel(index: number) {
  const id = rowId(index)
  return id < 0 ? '新增行 ' + -id : '第 ' + rowNum(id) + ' 行'
}
async function compare(hideSame = false) {
  if (comparing.value || rowCount.value < 2) return
  comparing.value = true
  const snapshot = source.value
  const data = { ...snapshot, columns: order.value }
  const cancelled = () => source.value !== snapshot
  try {
    const same = await compareRows(data, cancelled)
    if (cancelled()) return
    if (hideSame) {
      if (same.size === 0) notify('没有相同值列')
      else if (same.size === data.columns.length) notify('所选行的可见字段全部相同')
      else layout.hide([...same])
    } else comparison.value = { source: data, same }
  } catch (e) {
    if (!cancelled()) notify(message(e), true)
  } finally {
    comparing.value = false
  }
}
watch(source, () => (comparison.value = undefined))
function hideMenu(event?: MouseEvent) {
  if (event && menuRef.value && event.composedPath().includes(menuRef.value))
    scroller.value?.focus({ preventScroll: true })
  contextMenu.value = undefined
}
onMounted(() => {
  window.addEventListener('keydown', closeMenu, true)
  window.addEventListener('click', hideMenu)
  window.addEventListener('contextmenu', hideMenu, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', closeMenu, true)
  window.removeEventListener('click', hideMenu)
  window.removeEventListener('contextmenu', hideMenu, true)
})
function cellDetail(r: number, c: number) {
  range.single(position(r), c)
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
  const v = contextMenu.value
  if (!v) return
  const data = value(v.r, v.c)
  setFilter({
    logic: 'AND',
    conditions: [{ column: cols.value[v.c].name, op: data === null ? 'null' : 'eq', value: data ?? '' }],
  })
}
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
  range.clear()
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
  range.clear()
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
    editable.value &&
    (r < 0 ? drafts.has(r) : r < loaded.value!.rows.length) &&
    !!col &&
    !col.generated &&
    !(r >= 0 && col.pk) &&
    drafts.get(r)?.kind !== 'delete'
  )
}
async function edit(r: number, c: number) {
  if (!canEdit(r, c)) {
    if (editable.value) notify('此字段由数据库生成或用于定位记录，不可修改')
    else if (grid.value?.reason) notify(grid.value.reason)
    return
  }
  range.single(position(r), c)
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
  const c = order.value.find((c) => !cols.value[c].generated) ?? order.value[0]
  range.single(0, Math.max(c, 0))
  await nextTick()
  scroller.value?.focus({ preventScroll: true })
  if (scroller.value) scroller.value.scrollTop = 0
}
async function remove(r: number) {
  if (!editable.value) return
  if (r < 0) {
    added.value = added.value.filter((i) => i !== r)
    record(r)
    range.clear()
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
  if (state.value.widths[c]) return state.value.widths[c]
  const len = (s: string) => s.replace(/[^\x00-\xff]/g, 'xx').length
  const cellLengths = grid.value?.rows.slice(0, 30).map((r) => len(cellPreview(r[c]))) ?? []
  const header = len(i.name) * 8 + (table ? 62 : 46) + (i.pk ? 15 : 0)
  return Math.min(290, Math.max(94, header, Math.max(...cellLengths) * 7.6 + 30))
}
function drag(e: PointerEvent, c: number, col: Column) {
  const start = width(c, col)
  resize(e, (dx) => (state.value.widths[c] = Math.min(1600, Math.max(64, start + dx))), layout.save)
}
function copyCell(s = pick.value) {
  if (!s || s.c === rowHeader) return
  if (batch.value && !resultRow(s.r)) return notify('数据加载中，请稍后再复制')
  void copy(value(s.r, s.c) ?? 'NULL')
}
async function copySelection(headers = false) {
  if (!pick.value || !grid.value) return
  if (!cellCount.value && selection.value?.mode === 'columns') return copyNames()
  if (!headers && selection.value?.mode === 'rows' && rowCount.value === 1) return copyRow()
  if (!headers && selection.value?.mode === 'cells' && cellCount.value === 1) return copyCell()
  const data = source.value
  try {
    const text = selectionText(data, headers)
    if (data.grid.batch && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      // WebKit needs the write request during the user's gesture. Filling the
      // item can wait for later batches to arrive from the local result cache.
      copiedRow.value = undefined
      const blob = text.then((value) => {
        if (grid.value !== data.grid) throw Error('查询结果已更新，请重新选择')
        return new Blob([value], { type: 'text/plain' })
      })
      const item = new ClipboardItem({ 'text/plain': blob })
      await Promise.all([blob, navigator.clipboard.write([item])])
      notify('已复制')
    } else {
      const ready = await text
      if (grid.value === data.grid) await copy(ready)
    }
  } catch (e) {
    notify(message(e), true)
  }
}
function copyRow(r = pick.value?.r) {
  if (r === undefined) return
  if (batch.value && !resultRow(r)) return notify('数据加载中，请稍后再复制')
  const cells = order.value.map((c) => value(r, c))
  const text = cells.map((v) => (v === undefined ? 'DEFAULT' : (v ?? 'NULL'))).join('\t')
  const row = editable.value
    ? { tabKey: t.key, fields: new Map(order.value.map((c, i) => [cols.value[c].name, cells[i]] as const)) }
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
  if (
    e.defaultPrevented ||
    editing.value ||
    (e.target instanceof HTMLElement && e.target.closest('button, input'))
  )
    return
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    selectAll()
    return
  }
  if (!pick.value || !selection.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    range.clear()
    return
  }
  const { r, c } = pick.value
  if (e.key === 'Enter' && editable.value && selection.value.mode === 'cells' && cellCount.value === 1) {
    e.preventDefault()
    void edit(r, c)
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c') {
    e.preventDefault()
    void copySelection(e.shiftKey)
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
    const i = position(r) + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0)
    const j = order.value.indexOf(c) + (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0)
    if (i < 0 || i >= length.value || j < rowHeader || j >= order.value.length) return
    const column = order.value[j] ?? rowHeader
    const mode = column === rowHeader ? 'rows' : 'cells'
    if (e.shiftKey && selection.value.mode === mode)
      range.change(mode, selection.value.anchor, { r: i, c: column })
    else range.single(i, column)
    if (batch.value) reveal(i)
    nextTick(() =>
      scroller.value?.querySelector('td.cursor')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    )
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
watch(
  () => state.value.hidden,
  () => range.clear(),
)
onMounted(load)
onBeforeUnmount(() => {
  range.clear()
  if (copiedRow.value?.tabKey === t.key) copiedRow.value = undefined
})
watch(
  () => t.refresh,
  () => reload(),
)
watch(
  () => props.result,
  () => {
    range.clear()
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
            :aria-label="multipleRows ? '复制所选行' : '复制整行'"
            :title="multipleRows ? '复制所选行 (⌘C)' : '复制整行 (选中行号后按 ⌘C)'"
            :disabled="(!singleRow && !multipleRows) || !editable"
            @click="multipleRows ? copySelection() : copyRow()"
          >
            <Copy />
            <span class="row-label">{{ multipleRows ? '复制所选行' : '复制整行' }}</span>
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
            :disabled="!singleRow || !editable"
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
            <col v-for="{ c, width: w } in displayed" :key="c" :style="{ width: w + 'px' }" />
          </colgroup>
          <thead>
            <tr>
              <th title="全选当前数据" @click="selectAll">#</th>
              <th
                v-for="{ col, c, style, pinned } in displayed"
                :style="style"
                :key="c"
                class="sortable"
                :class="{
                  pinned,
                  moving: ghost?.from === c,
                  target: ghost?.to === c && ghost.from !== c,
                  after: ghost && order.indexOf(ghost.from) < order.indexOf(c),
                }"
                :data-col="c"
                :aria-selected="selection?.mode === 'columns' && range.columns.value.includes(c)"
                :title="[col.name, col.ty, col.comment].filter(Boolean).join(' · ')"
                @pointerdown="begin(c, $event)"
                @contextmenu.prevent="headerMenu($event, c)"
              >
                <div class="line">
                  <KeyRound v-if="col.pk" class="amber" />
                  <b class="name">{{ col.name }}</b>
                  <i class="grow" />
                  <Pin v-if="pinned" class="grid-pin blue" />
                  <button
                    v-if="table"
                    class="grid-sort"
                    @pointerdown.stop
                    :title="'排序 · ' + col.name"
                    @click.stop="sortBy(col.name)"
                  >
                    <ArrowUpDown v-if="sort !== col.name" class="muted" />
                    <ArrowDown v-else-if="desc" class="blue" />
                    <ArrowUp v-else class="blue" />
                  </button>
                  <button
                    class="grid-col-menu"
                    :title="'列菜单 · ' + col.name"
                    @pointerdown.stop
                    @click.stop="headerMenu($event, c)"
                  >
                    <ChevronDown />
                  </button>
                </div>
                <small
                  v-if="col.ty"
                  class="name"
                  :class="/int|num|float|double|decimal|real/i.test(col.ty) ? 'blue' : 'green'"
                >
                  {{ col.ty }}
                </small>
                <i
                  class="handle x"
                  title="拖动调宽，双击自适应"
                  @pointerdown.stop="drag($event, c, col)"
                  @dblclick.stop="fit([c])"
                  @click.stop
                />
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="batch && spaceAbove" aria-hidden="true" class="row-spacer">
              <td :colspan="order.length + 1" :style="{ height: spaceAbove + 'px' }" />
            </tr>
            <tr
              v-for="r in visible"
              :key="r"
              :class="[drafts.get(r)?.kind, { focus: pick?.r === r, stripe: batch && r % 2 === 1 }]"
              :aria-selected="rowSelected(position(r))"
            >
              <td
                class="row-index"
                :class="{ sel: rowSelected(position(r)), cursor: pick?.r === r && pick.c === rowHeader }"
                title="选中整行 (⌘C 复制)"
                :data-row="position(r)"
                @pointerdown="range.start($event, { r: position(r), c: rowHeader })"
                @contextmenu.prevent="showMenu($event, r, rowHeader)"
              >
                {{ rowNum(r) }}
              </td>
              <td v-if="batch && !resultRow(r)" :colspan="order.length" class="muted">…</td>
              <td
                v-else
                v-for="{ col, c, style, pinned } in displayed"
                :style="style"
                :key="c"
                @contextmenu.prevent="showMenu($event, r, c)"
                :class="{
                  pinned,
                  sel: contains(position(r), c),
                  cursor: pick?.r === r && pick.c === c,
                  modified: changed(r, col),
                  muted: value(r, c) == null,
                }"
                :title="display(value(r, c))"
                :data-row="position(r)"
                :data-col="c"
                @pointerdown="range.start($event, { r: position(r), c })"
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
              <td :colspan="order.length + 1" :style="{ height: spaceBelow + 'px' }" />
            </tr>
          </tbody>
        </table>
        <div v-if="!visible.length" class="tree-empty">暂无数据</div>
      </div>
      <div class="grid-foot line" :class="{ 'result-foot': batch }">
        <button
          v-if="cols.length"
          class="manage-columns"
          aria-label="管理列"
          title="管理列"
          :class="{ blue: state.hidden.length || state.pins.length }"
          @click="managing = true"
        >
          <Columns3 />
          <span v-if="state.hidden.length">{{ order.length }}/{{ cols.length }}</span>
        </button>
        <SelectionStats
          v-if="cellCount > 0"
          :source="source"
          :count="cellCount"
          :rows="rowCount"
          :dragging="range.dragging.value"
          :scope="table ? (pending.length ? '当前页 · 包含待提交值' : '当前页') : '已加载结果'"
        />
        <ResultControls v-if="batch" :batch="batch" :ms="queryMs" />
        <template v-else>
          <span class="grid-page-range">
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
          <span class="grid-ms">{{ table ? ms : queryMs }} ms</span>
          <span class="grow" />
        </template>
        <button
          v-if="canCompare"
          class="compare-button"
          :disabled="comparing"
          aria-label="对比所选行"
          title="对比所选行"
          @click="compare()"
        >
          <Columns3 />
          <span>对比</span>
        </button>
        <button v-if="cellCount > 1" title="复制选区" class="icon" @click="copySelection()">
          <Copy />
        </button>
        <template v-else-if="pick && pick.c !== rowHeader && cellCount && selection?.mode === 'cells'">
          <button class="icon" title="复制单元格" @click="copyCell()"><Copy /></button>
          <template v-if="canEdit(pick.r, pick.c)">
            <button class="icon" title="编辑单元格" @click="edit(pick.r, pick.c)"><SquarePen /></button>
            <button v-if="cols[pick.c].nullable" @click="write(pick.r, pick.c, null)">设为 NULL</button>
            <button v-if="changed(pick.r, cols[pick.c])" @click="write(pick.r, pick.c, undefined)">
              还原
            </button>
          </template>
        </template>
        <span v-else-if="table && !selection" class="name" :title="readonly || grid.sql">
          {{ readonly || grid.sql }}
        </span>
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
      <div v-if="ghost" class="grid-ghost" :style="{ left: ghost.left + 'px', top: ghost.top + 'px' }">
        {{ cols[ghost.from]?.name }}
      </div>
      <div
        v-if="contextMenu"
        ref="menuRef"
        class="menu cell-menu"
        :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
      >
        <template v-if="contextMenu.header">
          <div class="menu-note name">
            {{ cols[contextMenu.c]?.name }} · {{ selectedColumns.length }} 列
          </div>
          <button @click="copyNames()">
            <Copy />
            {{ selectedColumns.length > 1 ? '复制选中列名' : '复制列名' }}
          </button>
          <button @click="copyNames(true)">
            <Columns3 />
            复制列元数据
          </button>
          <button :disabled="!cellCount" @click="copySelection(true)">
            <Copy />
            带列名复制选区
          </button>
          <hr />
        </template>
        <template v-if="canCompare">
          <button :disabled="comparing" @click="compare()">
            <Columns3 />
            对比所选行
          </button>
          <button :disabled="comparing" @click="compare(true)">
            <EyeOff />
            隐藏相同值列
          </button>
          <hr />
        </template>
        <template v-if="table && contextMenu.c >= 0">
          <button @click="menuSort(false)">
            <ArrowUp />
            升序排序
          </button>
          <button @click="menuSort(true)">
            <ArrowDown />
            降序排序
          </button>
          <button v-if="!contextMenu.header" @click="filterSelection">
            <FilterIcon />
            按此值筛选
          </button>
          <hr />
        </template>
        <template v-if="contextMenu.header">
          <button v-if="allPinned" @click="layout.pin(selectedColumns, false)">
            <PinOff />
            取消冻结选中列
          </button>
          <button v-else @click="layout.pin(selectedColumns, true)">
            <Pin />
            冻结选中列
          </button>
          <button @click="layout.pin(order.slice(0, order.indexOf(contextMenu.c) + 1), true)">
            <Pin />
            冻结到此列
          </button>
          <button v-if="state.pins.length" @click="layout.pin(state.pins, false)">
            <PinOff />
            取消全部冻结
          </button>
          <button :disabled="order.length <= 1" @click="layout.hide([contextMenu.c])">
            <EyeOff />
            隐藏此列
          </button>
          <button
            v-if="selectedColumns.length > 1"
            :disabled="order.length <= selectedColumns.length"
            @click="layout.hide(selectedColumns)"
          >
            <EyeOff />
            隐藏选中列
          </button>
          <button v-if="state.hidden.length" @click="layout.show()">
            <Eye />
            显示全部列
          </button>
          <button @click="fit(selectedColumns)">
            <MoveHorizontal />
            自适应列宽
          </button>
          <button @click="managing = true">
            <Columns3 />
            管理列
          </button>
          <button @click="layout.reset()">
            <RotateCcw />
            重置布局
          </button>
        </template>
        <template v-else>
          <button v-if="cellCount > 1" @click="copySelection()">
            <Copy />
            复制选区
          </button>
          <button @click="copySelection(true)">
            <Copy />
            带列名复制选区
          </button>
          <template v-if="contextMenu.c >= 0">
            <button @click="cellDetail(contextMenu.r, contextMenu.c)">
              <Info />
              单元格详情
            </button>
            <button @click="copyCell(contextMenu)">
              <Copy />
              复制单元格
            </button>
          </template>
          <button @click="copyRow(contextMenu.r)">
            <ClipboardPaste />
            复制整行
          </button>
          <button v-if="editable" @click="remove(contextMenu.r)" class="danger">
            <Trash2 />
            删除该行
          </button>
        </template>
      </div>
    </Teleport>
    <GridComparison
      v-if="comparison"
      :source="comparison.source"
      :rows="rowCount"
      :same="comparison.same"
      :label="comparisonLabel"
      @close="comparison = undefined"
    />
    <GridColumns v-if="managing" :columns="cols" :layout="layout" @close="managing = false" />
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
