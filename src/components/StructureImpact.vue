<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Download, RefreshCw, ScanSearch, ArrowUpRight } from '@lucide/vue'
import { saveText, message } from '../api'
import { newQuery, notify, w, type DdlTarget } from '../work'
import type { StructureDraft } from '../structure'
import { workspaceQueries } from '../lineage/local'
import { changedColumns, preflight, type Finding, type Report } from '../lineage/preflight'
import { impactCsv } from '../lineage/impact'
import Modal from './Modal.vue'
const props = defineProps<{ target: DdlTarget; draft: StructureDraft }>()
const { profile, db, table } = props.target
const project = { kind: profile.kind, id: profile.id, db, schema: table.schema }
const changes = computed(() => changedColumns(table, props.draft.name, props.draft.fields))
const input = computed(() => (changes.value.length ? workspaceQueries(project) : []))
const open = ref(false),
  revision = ref(0),
  filter = ref(''),
  search = ref('')
const result = shallowRef<Report>(),
  detail = shallowRef<Finding>()
const mark = ref<HTMLElement>()
const excerpt = computed(() => {
  const sql = detail.value?.query?.sql ?? ''
  const line = detail.value?.line
  if (!line) return { before: sql }
  const lines = sql.split('\n')
  return {
    before: lines.slice(0, line - 1).join('\n') + (line > 1 ? '\n' : ''),
    current: lines[line - 1],
    after: line < lines.length ? '\n' + lines.slice(line).join('\n') : '',
  }
})
watch(detail, () => mark.value?.scrollIntoView({ block: 'nearest' }), { flush: 'post' })
const rows = computed(() => result.value?.rows ?? [])
const types = computed(() => [...new Set(rows.value.map((r) => r.type))])
const count = (type: string) => rows.value.filter((r) => r.type === type).length
const summary = computed(
  () =>
    ['视图', '写入', '读取', '条件', '待核实']
      .filter((t) => count(t))
      .map((t) => t + ' ' + count(t))
      .join(' · ') || (rows.value.length ? rows.value.length + ' 项' : '当前范围未命中'),
)
const filtered = computed(() =>
  rows.value.filter(
    (r) =>
      (!filter.value || r.type === filter.value) &&
      [r.name, r.reason, r.via, r.origin]
        .join(' ')
        .toLowerCase()
        .includes(search.value.trim().toLowerCase()),
  ),
)
const scope = computed(() => [profile.name, db, table.schema, table.name].join(' / '))
const coverage = computed(
  () =>
    '目录 ' +
    (result.value?.catalog ?? 0) +
    ' 个对象 · 本地解析 ' +
    (result.value?.checked ?? 0) +
    ' 份 SQL · 待核实 ' +
    count('待核实') +
    ' 项',
)
watch(
  [() => JSON.stringify(changes.value), input, revision, () => w.revision],
  (_, __, cleanup) => {
    result.value = detail.value = undefined
    search.value = filter.value = ''
    if (!changes.value.length) {
      open.value = false
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const report = await preflight(project, table, changes.value, input.value, controller.signal)
      if (!controller.signal.aborted) result.value = report
    }, 280)
    cleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  },
  { immediate: true },
)
async function download() {
  try {
    const text = impactCsv(
      filtered.value,
      scope.value,
      'down',
      coverage.value + ' · ' + changes.value.map((c) => c.label).join('、'),
    )
    if (await saveText('Helios-preflight.csv', text)) notify('已导出变更影响报告')
  } catch (e) {
    notify(message(e), true)
  }
}
function inspect(r: Finding) {
  if (!r.query) return
  open.value = false
  newQuery(r.query.sql, profile.id, db, r.query.schema, r.query.title)
}
</script>
<template>
  <button
    v-if="changes.length"
    class="check"
    :class="count('待核实') ? 'amber' : 'blue'"
    aria-label="变更影响预检"
    :title="summary"
    @click="open = true"
  >
    <ScanSearch />
    <b>变更影响</b>
    <span class="name">{{ result ? summary : '正在检查…' }}</span>
  </button>
  <Teleport to="body">
    <Modal v-if="open" title="变更影响预检" :width="820" @close="open = false">
      <section class="report">
        <strong>{{ scope }}</strong>
        <div class="line changes">
          <span v-for="c of changes" :key="c.name">{{ c.label }}</span>
        </div>
        <div class="line filters">
          <select v-model="filter" aria-label="筛选影响类型">
            <option value="">全部 · {{ rows.length }}</option>
            <option v-for="t in types" :key="t" :value="t">{{ t }} · {{ count(t) }}</option>
          </select>
          <input
            type="search"
            class="grow"
            v-model="search"
            placeholder="查找字段、SQL 或依据"
            aria-label="搜索预检结果"
          />
          <button class="btn" :disabled="!result" @click="revision++">
            <RefreshCw :class="{ spin: !result }" />
            重新检查
          </button>
          <button class="btn" :disabled="!filtered.length" @click="download">
            <Download />
            导出 CSV
          </button>
        </div>
        <p role="status">{{ result ? coverage : '正在检查当前库的可见视图和本地 SQL 引用…' }}</p>
        <div class="results">
          <table v-if="filtered.length" aria-label="预检清单">
            <thead>
              <tr>
                <th>类型</th>
                <th>原对象或字段</th>
                <th>受影响的引用</th>
                <th>原因与依据</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r of filtered" :key="r.id" :class="{ picked: r === detail }">
                <td :class="r.type === '待核实' ? 'amber' : 'sub'">{{ r.type }}</td>
                <td>{{ r.via }}</td>
                <td>
                  <button class="link" @click="detail = r">{{ r.name }}</button>
                </td>
                <td>
                  {{ r.reason }}
                  <small>{{ r.origin }}</small>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else-if="result">当前范围或筛选条件下没有匹配项。</p>
        </div>
        <div v-if="detail && filtered.includes(detail)" class="detail">
          <div class="line">
            <strong class="grow name">{{ detail.name }} · {{ detail.reason }}</strong>
            <button v-if="detail.query" class="link" @click="inspect(detail)">
              在查询页打开
              <ArrowUpRight />
            </button>
          </div>
          <pre
            v-if="
              detail.query
            ">{{excerpt.before}}<mark v-if="excerpt.current" ref="mark">{{excerpt.current}}</mark>{{excerpt.after}}</pre>
          <p v-else>
            {{ detail.via }} → {{ detail.name }} · {{ detail.origin }} · 第 {{ detail.depth }} 层
          </p>
        </div>
        <small>只读系统目录和本地记录。未采集的作业、动态 SQL 及不可见依赖仍需单独核对。</small>
      </section>
    </Modal>
  </Teleport>
</template>
<style scoped>
.check {
  gap: 5px;
  min-width: 0;
  max-width: 55%;
  font-size: 12px;
}
.check b {
  flex: none;
}
.report {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 72vh;
  padding-top: 12px;
}
.filters,
.changes {
  gap: 8px;
  flex-wrap: wrap;
}
.filters input,
.filters select {
  width: auto;
  min-width: 100px;
  background: var(--surface);
  padding: 6px 10px;
  font-size: 12px;
  border: 1px solid var(--strong);
  border-radius: 6px;
}
mark {
  color: var(--blue);
  background: var(--select);
}
.changes span {
  color: var(--blue);
  background: var(--select);
  padding: 4px 7px;
  border-radius: 5px;
  font-size: 12px;
}
.results {
  overflow: auto;
  min-height: 55px;
  border: 1px solid var(--line);
  border-radius: 7px;
}
table {
  width: 100%;
  font-size: 12px;
  border-collapse: collapse;
  text-align: left;
}
th,
td {
  padding: 8px;
  vertical-align: top;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
  max-width: 255px;
}
th,
td:first-child {
  white-space: nowrap;
}
thead {
  position: sticky;
  top: 0;
  background: var(--strip);
}
.picked {
  background: var(--select);
}
button.link {
  font-size: 12px;
  text-align: left;
  overflow-wrap: anywhere;
}
p,
small {
  display: block;
  color: var(--sub);
  font-size: 12px;
  margin: 0;
}
.results > p {
  padding: 14px;
}
.detail {
  padding: 10px;
  background: var(--strip);
  border-radius: 6px;
  min-height: 40px;
  overflow: auto;
  font-size: 12px;
}
pre {
  user-select: text;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 17vh;
  overflow: auto;
  margin: 8px 0 0;
}
</style>
