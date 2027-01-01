<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  CircleCheck,
  CircleAlert,
  LoaderCircle,
  Square,
  ChevronDown,
  DatabaseZap,
  Database,
  ChevronRight,
} from '@lucide/vue'
import { active, ask, defaultDatabase, label, notify, profileFor, refreshObjectTabs, uid, w } from '../work'
import { cancelTransfer, lastActivity, message, previewTransfer, runTransfer } from '../api'
import { hasProduction } from '../connections'
import { useEndpoint, type TransferEndpoint as End } from '../transfer/endpoint'
import {
  availableName,
  checkNames,
  modes,
  nameKey,
  specFor,
  stages,
  type Item,
  type Mode,
  type Progress,
} from '../transfer/model'
import Modal from './Modal.vue'
import TransferEndpoint from './TransferEndpoint.vue'
import TransferTables from './TransferTables.vue'
import TransferReview from './TransferReview.vue'

const emit = defineEmits<{ close: []; running: [value: boolean] }>()
const hidden = defineModel<boolean>('hidden', { required: true })
const connected = w.profiles.filter((p) => w.online.has(p.id))
const first = profileFor(w.chosen) ?? connected[0] ?? w.profiles[0]
const other = connected.find((p) => p.id !== first?.id && !p.readOnly && !hasProduction(p))
const dest = other ?? (first?.readOnly ? w.profiles.find((p) => !p.readOnly) : first)
const from = useEndpoint({
  id: first?.id ?? '',
  database: w.db || defaultDatabase(first),
  schema: w.schema || first?.schema || '',
})
const to = useEndpoint({
  id: dest?.id ?? '',
  database: dest?.id === first?.id ? from.database : defaultDatabase(dest),
  schema: dest?.id === first?.id ? from.schema : (dest?.schema ?? ''),
})
const route = computed(() => ({ from: from.address, to: to.address }))
const items = ref<Item[]>([])
const phase = ref<'tables' | 'mapping' | 'running' | 'result'>('tables')
const configuring = computed(() => phase.value === 'tables' || phase.value === 'mapping')
const running = computed(() => phase.value === 'running')
const error = ref('')
const checking = ref(false)
const task = ref('')
const stopping = ref(false)
const results = ref<(Progress | undefined)[]>([])
const batchSize = ref(500)
const kind = computed(() => to.profile?.kind ?? 'mysql')
const existing = computed(() => new Set(to.tables.map((s) => nameKey(kind.value, s))))
const sameSchema = computed(
  () => from.id === to.id && from.database === to.database && from.schema === to.schema,
)
const production = computed(() => hasProduction(to.profile))
const committed = computed(() => results.value.reduce((sum, p) => sum + (p?.committed ?? 0), 0))
const completed = computed(() => results.value.filter((p) => p?.stage === 'done').length)
const failed = computed(() => results.value.find((p) => p?.stage === 'failed' || p?.stage === 'cancelled'))
const hasData = computed(() => items.value.some((t) => t.mode !== 'structure'))
const direction = (e: End) =>
  [e.profile?.name, e.database, e.profile?.kind === 'postgres' ? e.schema : ''].filter(Boolean).join(' / ')
const invalid = computed(() => {
  if (to.profile?.readOnly) return '目标连接为只读，请更换目标连接'
  if (!from.ready || !to.ready || !items.value.length) return ''
  return checkNames(items.value, kind.value, existing.value, sameSchema.value)
})
const ready = computed(
  () =>
    !!items.value.length &&
    from.ready &&
    to.ready &&
    !invalid.value &&
    !w.busy.has(from.id) &&
    !w.busy.has(to.id),
)
const canWrite = computed(
  () =>
    ready.value && !checking.value && items.value.every((t) => t.plan && !t.error && !t.plan.errors.length),
)
let changeId = 0
let timer: number | undefined
let creating: { end: End; previous: Set<string> } | undefined
let initialized = false
function create(end: End) {
  creating = { end, previous: new Set(w.profiles.map((p) => p.id)) }
  w.connection = {}
}
watch(
  () => w.connection,
  (v) => {
    if (!v && creating) {
      if (w.chosen && !creating.previous.has(w.chosen)) {
        const address = { id: w.chosen, database: w.db, schema: w.schema }
        creating.end.set(address)
        if (!to.id) to.set(address)
      }
      creating = undefined
    }
  },
)
function swap() {
  const a = from.address
  from.set(to.address)
  to.set(a)
}
function fillTargets() {
  const names = new Set(existing.value)
  for (const t of items.value) {
    t.mode = t.mode === 'append' ? 'copy' : t.mode
    t.target = availableName(t.source, kind.value, names)
    names.add(nameKey(kind.value, t.target))
    clear(t)
  }
}
function clear(t: Item) {
  t.error = undefined
  t.plan = undefined
  t.columns = undefined
}
function back() {
  changeId++
  clearTimeout(timer)
  checking.value = false
  error.value = ''
  phase.value = 'tables'
}
watch([() => from.address, () => from.tables], () => {
  if (!configuring.value) return
  back()
  items.value = []
  const tab = active.value
  if (!initialized && from.tables.length) {
    initialized = true
    if (
      tab?.id === from.id &&
      tab.db === from.database &&
      tab.table?.schema === from.schema &&
      from.tables.includes(tab.table.name)
    )
      select([tab.table.name], true)
  }
})
watch([() => to.address, () => to.tables], () => {
  if (!configuring.value) return
  back()
  fillTargets()
})
watch(
  () => [from.online, to.online],
  () => {
    if (configuring.value && (!from.online || !to.online)) back()
  },
)
function select(names: string[], checked: boolean) {
  if (!checked) {
    const removed = new Set(names)
    items.value = items.value.filter((t) => !removed.has(t.source))
    return
  }
  const used = new Set([...existing.value, ...items.value.map((t) => nameKey(kind.value, t.target))])
  const selected = new Set(items.value.map((t) => t.source))
  for (const name of names)
    if (!selected.has(name)) {
      const target = availableName(name, kind.value, used)
      items.value.push({ source: name, target, mode: 'copy' })
      used.add(nameKey(kind.value, target))
    }
}
function mode(item: Item, value: Mode) {
  if (item.mode === value) return
  if (value === 'append') {
    item.target = !sameSchema.value && to.tables.includes(item.source) ? item.source : ''
  } else if (item.mode === 'append') {
    item.target = availableName(item.source, kind.value, existing.value)
  }
  item.mode = value
  clear(item)
}
async function preflight() {
  const id = ++changeId
  checking.value = true
  for (const item of items.value) {
    if (item.plan && !item.pending) continue
    try {
      const plan = await previewTransfer(route.value, specFor(item))
      if (id !== changeId) return
      item.plan = plan
      item.columns = plan.fields.map(({ name, target }) => ({ name, target }))
      item.error = ''
      item.pending = false
    } catch (e) {
      if (id !== changeId) return
      item.error = message(e)
      item.pending = false
    }
  }
  if (id === changeId) checking.value = false
}
function review() {
  if (!ready.value) return
  phase.value = 'mapping'
  for (const t of items.value) {
    t.plan = undefined
    t.error = ''
  }
  void preflight()
}
function update(item: Item, reset = false) {
  if (reset) clear(item)
  item.pending = true
  item.error = ''
  changeId++
  checking.value = true
  clearTimeout(timer)
  timer = window.setTimeout(() => void preflight(), 220)
}
async function execute() {
  if (!canWrite.value) return
  const snapshot = changeId
  const source = direction(from)
  const target = label(to.id, to.database, kind.value === 'postgres' ? to.schema : undefined)
  const detail = items.value
    .map((t) => {
      const skipped = t.columns?.filter((c) => c.target === null).map((c) => c.name)
      return (
        t.source +
        ' → ' +
        t.target +
        ' · ' +
        modes[t.mode] +
        (skipped?.length ? '\n  跳过字段 ' + skipped.join('、') : '')
      )
    })
    .join('\n')
  const text = hasData.value
    ? '按批次提交。停止或出错时，已建的表和已提交的行会保留。'
    : '仅创建表结构，不写入数据。'
  const approved = await ask(
    production.value ? '确认向生产环境传输？' : '确认数据传输？',
    '从 ' + source + ' 传输到 ' + target + '。' + text,
    production.value ? '确认生产写入' : '确认传输',
    detail,
    production.value,
  )
  if (!approved || snapshot !== changeId || !canWrite.value) return
  task.value = uid()
  const currentTask = task.value
  results.value = []
  stopping.value = false
  error.value = ''
  const ids = new Set([from.id, to.id])
  for (const id of ids) w.transferIds.add(id)
  phase.value = 'running'
  emit('running', true)
  try {
    const report = await runTransfer(
      {
        id: task.value,
        route: route.value,
        tables: items.value.map(specFor),
        batchSize: batchSize.value,
        production: production.value,
      },
      (p) => {
        if (task.value === currentTask) results.value[p.index] = p
      },
    )
    results.value = []
    for (const p of report) results.value[p.index] = p
  } catch (e) {
    error.value = message(e)
  } finally {
    for (const id of ids) {
      w.transferIds.delete(id)
      lastActivity.set(id, Date.now())
    }
    task.value = ''
    phase.value = 'result'
    if (hidden.value)
      notify(
        error.value || failed.value
          ? '数据传输未完成，请查看结果'
          : '数据传输完成，已提交 ' + committed.value + ' 行',
        !!(error.value || failed.value),
      )
    emit('running', false)
    w.revision++
    refreshObjectTabs(to.id, to.database, 'INSERT')
  }
}
async function stop() {
  stopping.value = true
  try {
    await cancelTransfer(task.value)
  } catch (e) {
    stopping.value = false
    error.value = message(e)
  }
}
function again() {
  items.value = []
  results.value = []
  back()
  from.retry()
  to.retry()
}
onBeforeUnmount(() => {
  changeId++
  clearTimeout(timer)
})
</script>
<template>
  <Modal
    v-if="!hidden"
    title="数据传输"
    :width="w.profiles.length ? 960 : 450"
    class="transfer-dialog"
    :busy="running"
    @close="emit('close')"
  >
    <template v-if="!w.profiles.length">
      <div class="empty center">
        <DatabaseZap class="blue" />
        <strong>还没有数据库连接</strong>
        <span class="sub">先添加一个连接，即可在库或模式之间复制表和数据。</span>
        <button class="btn primary" @click="create(from)">新建连接</button>
      </div>
    </template>
    <template v-else>
      <div class="transfer-body">
        <div class="steps line">
          <template v-for="(name, i) in ['选择表', '映射与预览', '传输结果']" :key="name">
            <ChevronRight v-if="i" class="muted" />
            <span
              class="line"
              :class="{
                step:
                  (i === 0 && phase === 'tables') ||
                  (i === 1 && phase === 'mapping') ||
                  (i === 2 && !configuring),
              }"
            >
              <Check v-if="(i === 0 && phase !== 'tables') || (i === 1 && !configuring)" class="green" />
              <span v-else>{{ i + 1 }}</span>
              {{ name }}
            </span>
          </template>
        </div>
        <div class="endpoints" v-if="phase === 'tables'">
          <TransferEndpoint :end="from" @create="create(from)" />
          <button class="icon switch" title="交换源和目标" @click="swap"><ArrowLeftRight /></button>
          <TransferEndpoint :end="to" target @create="create(to)" />
        </div>
        <div class="direction line" v-else>
          <Database class="sub" />
          <span class="name" :title="direction(from)">{{ direction(from) }}</span>
          <ArrowRight class="blue" />
          <Database class="blue" />
          <strong class="name" :title="direction(to)">{{ direction(to) }}</strong>
          <span class="danger" v-if="production">生产保护</span>
        </div>
        <div class="frame">
          <TransferTables
            v-if="phase === 'tables'"
            :from="from"
            :to="to"
            :items="items"
            @select="select"
            @mode="mode"
          />
          <TransferReview
            v-else-if="phase === 'mapping'"
            :items="items"
            :from="from.address"
            :loading="checking"
            @update="update"
            @reset="update($event, true)"
          />
          <template v-else>
            <div class="transfer-summary">
              <div class="line" role="status">
                <LoaderCircle v-if="running" class="spin blue" />
                <CircleAlert v-else-if="error || failed" class="amber" />
                <CircleCheck v-else class="green" />
                <strong>
                  {{
                    running
                      ? stopping
                        ? '正在停止…'
                        : '正在传输…'
                      : failed?.stage === 'cancelled'
                        ? '传输已停止'
                        : error || failed
                          ? '传输失败'
                          : '传输完成'
                  }}
                </strong>
                <span class="grow" />
                已完成 {{ completed }} / {{ items.length }} 张表 · 已提交
                {{ committed.toLocaleString() }} 行
              </div>
              <progress
                :max="items.length"
                :value="running && !completed ? undefined : completed"
                aria-label="已完成表数"
              />
            </div>
            <div class="scroll">
              <div class="report-row sub report-title">
                <span>源表</span>
                <span>目标表</span>
                <span>传输方式</span>
                <span>状态</span>
                <span>已读取</span>
                <span>已提交</span>
              </div>
              <div class="report-row" v-for="(item, i) in items" :key="item.source">
                <span class="name" :title="item.source">{{ item.source }}</span>
                <span class="name" :title="item.target">{{ item.target }}</span>
                <span>{{ modes[item.mode] }}</span>
                <span
                  :class="{ green: results[i]?.stage === 'done', danger: results[i]?.stage === 'failed' }"
                >
                  {{
                    results[i] && (running || results[i]?.stage !== 'checking')
                      ? stages[results[i]!.stage]
                      : running
                        ? '等待中'
                        : '未执行'
                  }}
                </span>
                <span>
                  {{ item.mode === 'structure' ? '—' : (results[i]?.read ?? 0).toLocaleString() }}
                </span>
                <span>
                  {{ item.mode === 'structure' ? '—' : (results[i]?.committed ?? 0).toLocaleString() }}
                </span>
              </div>
            </div>
            <div v-if="error || failed" role="alert" class="result-error">
              {{ error || failed?.error }}
              {{ failed?.created ? '目标表已创建。' : '' }}请核对目标库，已提交的行不会自动撤销。
            </div>
          </template>
        </div>
      </div>
      <footer>
        <template v-if="phase === 'tables'">
          <span v-if="invalid" class="danger name grow" role="alert" :title="invalid">{{ invalid }}</span>
          <span v-else class="sub grow">复制整表，不清空或覆盖已有表。</span>
          <button class="btn" @click="emit('close')">取消</button>
          <button class="btn primary" :disabled="!ready" @click="review">
            下一步
            <ChevronRight />
          </button>
        </template>
        <template v-else-if="phase === 'mapping'">
          <label class="line sub" v-if="hasData">
            每批最多
            <span class="select">
              <select v-model="batchSize" aria-label="每批行数">
                <option v-for="size in [100, 500, 1000, 5000]" :key="size" :value="size">
                  {{ size }} 行
                </option>
              </select>
              <ChevronDown />
            </span>
          </label>
          <span class="grow" />
          <span v-if="checking" class="line sub">
            <LoaderCircle class="spin" />
            检查中
          </span>
          <span v-else-if="!canWrite" class="danger">请检查表和列映射</span>
          <button class="btn" @click="back">上一步</button>
          <button class="btn primary" :disabled="!canWrite" @click="execute">开始传输</button>
        </template>
        <template v-else-if="running">
          <span class="sub grow">停止时会等待当前写入结束，已提交的批次将保留。</span>
          <button class="btn" :disabled="stopping" @click="stop">
            <Square />
            停止传输
          </button>
          <button class="btn primary" @click="hidden = true">后台运行</button>
        </template>
        <template v-else>
          <button class="btn" @click="again">再次传输</button>
          <button class="btn primary" @click="emit('close')">完成</button>
        </template>
      </footer>
    </template>
  </Modal>
</template>
<style scoped>
.transfer-dialog {
  max-width: 96vw;
  max-height: 96vh;
}
.transfer-body {
  height: min(555px, calc(96vh - 134px));
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.steps {
  position: absolute;
  left: 50%;
  top: 20px;
  transform: translateX(-50%);
  font-size: 12px;
  white-space: nowrap;
  gap: 10px;
  color: var(--sub);
}
.steps svg {
  width: 14px;
}
.steps .step {
  color: var(--blue);
  font-weight: 600;
}
.steps .line > span {
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--strip);
  width: 18px;
  height: 18px;
  font-size: 11px;
}
.steps .step > span {
  background: var(--select);
}
.endpoints {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28px minmax(0, 1fr);
  align-items: start;
  gap: 14px;
}
.switch {
  align-self: start;
  margin-top: 34px;
  color: var(--blue);
  background: var(--select);
  border-radius: 50%;
}
.direction {
  justify-content: center;
  gap: 10px;
  font-size: 13px;
  min-height: 32px;
}
.frame {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
  overflow: hidden;
}
.empty {
  flex-direction: column;
  gap: 12px;
  margin: 18px auto;
  text-align: center;
}
.empty > svg {
  width: 32px;
  height: 32px;
}
.empty .btn {
  margin-top: 6px;
}
footer {
  font-size: 12px;
  margin-top: 15px;
}
footer select {
  font-size: 12px;
  width: 98px;
}
footer .select svg {
  width: 14px;
}
.transfer-summary {
  padding: 16px;
  border-bottom: 1px solid var(--line);
}
.transfer-summary strong {
  font-size: 14px;
}
progress {
  width: 100%;
  height: 6px;
  accent-color: var(--blue);
  margin-top: 12px;
}
.report-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 90px 80px 96px 96px;
  gap: 10px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.report-row span:nth-last-child(-n + 2) {
  text-align: right;
}
.report-title {
  background: var(--chrome);
  position: sticky;
  top: 0;
}
.result-error {
  padding: 12px 16px;
  overflow: auto;
  max-height: 30%;
  color: var(--red);
  border-top: 1px solid var(--line);
  user-select: text;
  -webkit-user-select: text;
  overflow-wrap: anywhere;
}
</style>
