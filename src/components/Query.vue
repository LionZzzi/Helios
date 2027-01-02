<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
} from '@codemirror/view'
import { EditorState, Compartment, Prec } from '@codemirror/state'
import { history, historyKeymap, defaultKeymap, indentWithTab, isolateHistory } from '@codemirror/commands'
import { bracketMatching, foldGutter, indentUnit, syntaxHighlighting } from '@codemirror/language'
import {
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  acceptCompletion,
} from '@codemirror/autocomplete'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { sqlTheme } from '../sqlTheme'
import { sql, MySQL, PostgreSQL } from '@codemirror/lang-sql'
import {
  Play,
  Square,
  FolderOpen,
  FileDown,
  Workflow,
  Timer,
  ListChecks,
  PlayCircle,
  Check,
  Undo2,
  GitBranch,
  Save,
  AlignLeft,
  ChevronDown,
  Database,
  LoaderCircle,
  Copy,
  BookMarked,
  CircleAlert,
  Network,
  SquareTerminal,
  Braces,
  Layers,
} from '@lucide/vue'
import {
  w,
  profiles,
  profileFor,
  active,
  choose,
  ask,
  label,
  recordQuery,
  uid,
  notify,
  resize,
  inspectLineage,
  defaultDatabase,
  setDefaultTarget,
  refreshObjectTabs,
  openScript,
  recover,
} from '../work'
import { message, run, cancelQuery, saveText } from '../api'
import { hasProduction, isProduction } from '../connections'
import { completionCatalog } from '../catalog'
import { editorCompletion } from '../sql/editor'
import { inspectionEditor } from '../sql/inspectionEditor'
import ExecutionPlan from './ExecutionPlan.vue'
import AnalyzePlan from './AnalyzePlan.vue'
import ExportGrid from './ExportGrid.vue'
import type { QueryGrid, QueryParameter, Tab } from '../types'
import { parameterPatterns, queryParameters, type ParameterRule } from '../sql/parameters'
import { prefs, queryRules, shortcutTitle } from '../preferences'
import QueryParameters from './QueryParameters.vue'
import ParameterRules from './ParameterRules.vue'
import { queryResult, copyResult, rowCount, type Result } from '../queryResults'
import Engine from './Engine.vue'
import Modal from './Modal.vue'

const DataGrid = defineAsyncComponent(() => import('./DataGrid.vue'))
const props = defineProps<{ tab: Tab }>()
type PlanRequest = { source: string; sql: string; analyze: boolean; parameters?: QueryParameter[] }
const t = props.tab
const editor = ref<HTMLDivElement>(),
  wrap = ref<HTMLElement>(),
  height = ref(49),
  planHeight = ref(30),
  resultOpen = ref(true)
const results = ref<Result[]>([]),
  selected = ref(0),
  plan = ref<PlanRequest>(),
  pendingAnalysis = ref(''),
  showPlan = ref(false),
  planExpanded = ref(false),
  task = ref(''),
  stopping = ref(false)
const omitted = ref(0)
const rules = ref(queryRules())
const settingRules = ref(false)
function applyRules(updated: ParameterRule) {
  rules.value = updated
  settingRules.value = false
}
const prompt = ref<{
  text: string
  inputs: ReturnType<typeof queryParameters>
  previous?: QueryParameter[]
  next: boolean
  resolve: (values?: QueryParameter[]) => void
}>()
function finishParameters(values?: QueryParameter[]) {
  prompt.value?.resolve(values)
  prompt.value = undefined
}
watch(
  () => [t.id, t.db, t.schema, t.transaction, w.online.has(t.id)],
  () => finishParameters(),
)
const result = computed(() => results.value[selected.value])
const fullPlan = computed(() => showPlan.value && resultOpen.value && planExpanded.value && !t.busy)
const runningTx = computed(() => !!t.transaction)
const locked = computed(() => runningTx.value || t.busy)
const ms = ref(0),
  error = ref(''),
  saving = ref(false),
  fileName = ref('')
const profile = computed(() => profileFor(t.id)),
  online = computed(() => profiles.value.filter((p) => w.online.has(p.id)))
const dialect = computed(() => (profile.value?.kind === 'postgres' ? PostgreSQL : MySQL))
const schemas = ref<string[]>([])
watch(
  () => [t.id, t.db, w.revision, w.online.has(t.id)],
  async (_, __, onCleanup) => {
    let stale = false
    onCleanup(() => {
      stale = true
    })
    schemas.value = []
    if (profile.value?.kind !== 'postgres' || !t.db || !w.online.has(t.id)) return
    try {
      const list = await run<string[][]>(t.id, t.db, { action: 'schemas' })
      if (!stale) schemas.value = list.map((row) => row[0])
    } catch (e) {
      if (!stale) notify(message(e), true)
    }
  },
  { immediate: true },
)
function switchSchema(e: Event) {
  t.schema = (e.target as HTMLSelectElement).value
  choose(t.id, t.db, t.schema)
  resetResult()
  error.value = ''
}
let cm: EditorView
const lang = new Compartment()
function currentSql() {
  const sel = cm.state.selection.main
  if (!sel.empty) return cm.state.sliceDoc(sel.from, sel.to).trim()
  const nodes = dialect.value.language.parser.parse(t.sql).topNode.getChildren('Statement')
  const node = nodes.find((n) => n.to >= sel.head) ?? nodes.at(-1)
  return (node ? t.sql.slice(node.from, node.to) : t.sql).trim()
}
function analyzeSelection() {
  const sel = cm.state.selection.main
  void inspectLineage(t, { mode: 'sql', sql: sel.empty ? t.sql : cm.state.sliceDoc(sel.from, sel.to) })
}
function selectResult(i: number, asPlan = false) {
  selected.value = i
  showPlan.value = asPlan
  resultOpen.value = true
}
function resetResult() {
  for (const grid of results.value) grid.batch?.close()
  omitted.value = 0
  results.value = []
  selected.value = 0
  pendingAnalysis.value = ''
  plan.value = undefined
  showPlan.value = planExpanded.value = false
}
watch(() => t.resultVersion, resetResult)
const production = computed(() => isProduction(profile.value, t.db))
const problemCount = ref(0)
let inspection: ReturnType<typeof inspectionEditor> | undefined
function language() {
  const kind = profile.value?.kind ?? 'mysql'
  function target() {
    const { id, db } = t
    if (!id || !db || !w.online.has(id) || w.module !== 'database') return
    return {
      schema: kind === 'mysql' ? db : (t.schema ?? ''),
      namespaces: kind === 'mysql' ? (w.databases[id] ?? []) : schemas.value,
      ...completionCatalog(id, db),
    }
  }
  problemCount.value = 0
  inspection =
    active.value === t && w.module === 'database'
      ? inspectionEditor({
          kind,
          target,
          diagnostics: prefs.sqlDiagnostics,
          hover: prefs.sqlHover,
          update: (count) => {
            problemCount.value = count
          },
          missing: () => notify('未找到可跳转的定义，请检查名称或刷新目录'),
          open({ table, column }) {
            if (!profile.value || !target()) return
            w.panel = { profile: profile.value, db: kind === 'mysql' ? table.schema : t.db, table, column }
          },
        })
      : undefined
  return [
    sql({ dialect: dialect.value }),
    editorCompletion(kind, target, prefs.autocomplete),
    inspection?.extension ?? [],
  ]
}
watch(
  () => [
    t.id,
    t.db,
    t.schema,
    w.revision,
    w.online.has(t.id),
    prefs.autocomplete,
    prefs.sqlDiagnostics,
    prefs.sqlHover,
    active.value === t,
    w.module,
    schemas.value,
    w.databases[t.id],
  ],
  () => {
    if (cm) {
      closeCompletion(cm)
      cm.dispatch({ effects: lang.reconfigure(language()) })
    }
  },
)
async function saveScript() {
  if (!t.sql.trim()) return notify('请先输入 SQL')
  const content = t.sql
  try {
    const name = t.title.replace(/\.sql$/i, '') + '.sql'
    if (await saveText(name, content)) {
      t.title = name
      t.file = true
      t.dirty = t.sql !== content
      notify('SQL 文件已保存')
    }
  } catch (e) {
    notify(message(e), true)
  }
}
async function transact(op: 'begin' | 'commit' | 'rollback') {
  if (t.busy || !w.online.has(t.id)) return
  const target = label(t.id, t.db, t.schema)
  if (
    op !== 'begin' &&
    !(await ask(
      (op === 'commit' ? '提交' : '回滚') + '当前事务？',
      target + ' · 仅作用于当前查询页。',
      op === 'commit' ? '确认提交' : '确认回滚',
      undefined,
      true,
    ))
  )
    return
  t.busy = true
  const token = t.transaction || uid()
  try {
    await run(t.id, t.db, { action: 'transaction', op, token, schema: t.schema })
    t.transaction = op === 'begin' ? token : undefined
    if (op === 'commit') refreshObjectTabs(t.id, t.db)
    notify(op === 'begin' ? '已开启手动事务' : op === 'commit' ? '事务已提交' : '事务已回滚')
  } catch (e) {
    t.transaction = undefined
    notify(message(e), true)
  } finally {
    t.busy = false
  }
}
async function stopQuery() {
  if (!task.value || stopping.value) return
  stopping.value = true
  try {
    await cancelQuery(t.id, task.value)
  } catch (e) {
    notify(message(e), true)
  } finally {
    stopping.value = false
  }
}
function needsConfirmation(text: string) {
  // Only a single ordinary read can run without a prompt. The backend also
  // executes unconfirmed editor reads in a read-only transaction.
  if (!/^(select|show|describe|desc)\b/i.test(text)) return true
  if (text.replace(/;\s*$/, '').includes(';')) return true
  return /\/\*!|\b(into|update|delete|insert|lock|replace|alter|drop|truncate|create|call|nextval|setval|set_config|copy)\b/i.test(
    text,
  )
}
function requestPlan(analyze: boolean, source = currentSql()) {
  if (t.busy) return
  if (!source) return notify('请先输入 SQL')
  if (!profile.value || !w.online.has(t.id)) return notify('请先连接并选择目标数据库', true)
  const src = source.replace(/;\s*$/, '').trim()
  if (
    !/^(select|with)\b/i.test(src) ||
    src.includes(';') ||
    /\b(insert|update|delete|into|merge|call|create|drop|set_config|nextval|setval)\b|\/\*M?!|\bfor\s+(?:key\s+)?share\b|\block\s+in\s+share\s+mode\b/i.test(
      src,
    )
  )
    return notify('执行计划仅支持单条只读 SELECT 或 WITH 查询', true)
  if (analyze) {
    pendingAnalysis.value = src
    return
  }
  const prefix = profile.value.kind === 'mysql' ? 'EXPLAIN FORMAT=JSON ' : 'EXPLAIN (FORMAT JSON) '
  void execute({ source: src, sql: prefix + src, analyze: false })
}
function confirmAnalysis(sql: string) {
  const source = pendingAnalysis.value
  pendingAnalysis.value = ''
  if (source) void execute({ source, sql, analyze: true })
}
async function execute(mode: 'current' | 'all' | PlanRequest = 'current') {
  if (t.busy || prompt.value) return
  closeCompletion(cm)
  const explanation = typeof mode === 'object' ? mode : undefined
  const text = explanation?.sql ?? (mode === 'all' ? t.sql.trim() : currentSql())
  if (!text) return notify('请先输入 SQL')
  if (!profile.value || !w.online.has(t.id)) return notify('请先连接并选择目标数据库', true)
  const confirmed = explanation ? explanation.analyze : needsConfirmation(text)
  const previewRead = !explanation && !confirmed && prefs.previewReads
  const transaction = explanation?.analyze ? undefined : t.transaction
  const protectedTarget = hasProduction(profile.value)
  if (
    profile.value?.readOnly &&
    /^\s*(insert|update|delete|drop|truncate|alter|create|replace|merge|call|copy|grant|revoke|set)\b/i.test(
      text,
    )
  )
    return notify('只读连接禁止写入', true)
  const { id, db, schema } = t
  let parameters: QueryParameter[] | undefined
  try {
    const inputs = queryParameters(text, profile.value.kind, rules.value)
    if (inputs.length) {
      const previous =
        explanation?.analyze && plan.value?.source === explanation.source
          ? plan.value.parameters
          : undefined
      parameters = await new Promise<QueryParameter[] | undefined>((resolve) => {
        prompt.value = { text, inputs, previous, next: !explanation && (confirmed || previewRead), resolve }
      })
      if (!parameters) return
    }
  } catch (e) {
    return notify(message(e), true)
  }
  // An optional preview must never promote an ordinary read to a confirmed write.
  if (previewRead && !(await ask('执行前预览', '目标为 ' + label(id, db, schema), '继续执行', text))) return
  if (
    !explanation &&
    confirmed &&
    !(await ask(
      protectedTarget ? '确认生产环境操作？' : '确认执行 SQL？',
      '目标为 ' +
        label(t.id, t.db, t.schema) +
        '。' +
        (protectedTarget ? '此连接包含生产数据库，请逐项核对写入目标。' : '此操作可能更改数据或表结构。') +
        (t.transaction ? ' 变更将保留在当前事务中。' : ''),
      protectedTarget ? '确认生产操作' : '确认执行',
      text,
      true,
    ))
  )
    return
  if (t.busy || t.id !== id || t.db !== db || t.schema !== schema || !w.online.has(id)) return
  resetResult()
  t.busy = true
  error.value = ''
  resultOpen.value = true
  task.value = uid()
  const start = performance.now()
  try {
    const data = await run<QueryGrid | { sets: QueryGrid[]; omitted?: number }>(t.id, t.db, {
      action: 'query',
      batchSize: explanation ? undefined : prefs.queryBatchSize,
      sql: text,
      parameters,
      confirmed,
      analyze: explanation?.analyze,
      schema: t.schema,
      task: task.value,
      transaction,
      production: protectedTarget && confirmed,
    })
    omitted.value = 'sets' in data ? (data.omitted ?? 0) : 0
    const sets = 'sets' in data ? data.sets : [data]
    results.value = sets.map((g, i) => queryResult(g, t, text, i))
    plan.value = explanation && { ...explanation, parameters }
    showPlan.value = !!explanation
    planExpanded.value = false
    selected.value = 0
    if (!explanation && confirmed && !transaction) {
      refreshObjectTabs(t.id, t.db, text)
      if (/\b(create|alter|drop|rename)\b/i.test(text)) w.revision++
    }
  } catch (e) {
    error.value = message(e)
    if (transaction) {
      try {
        await run(t.id, t.db, { action: 'transaction', op: 'rollback', token: transaction })
      } catch {
        /* The backend retires failed sessions. */
      }
      t.transaction = undefined
      error.value += '\n已退出手动事务，未提交变更不会自动重试。'
    }
    resetResult()
  } finally {
    t.busy = false
    task.value = ''
    ms.value = Math.round(performance.now() - start)
    // Database diagnostics may quote the offending parameter value.
    recordQuery(t, text, ms.value, parameters && error.value ? '带参数的 SQL 执行失败' : error.value)
  }
}
function save() {
  if (!t.sql.trim()) return notify('请先输入 SQL')
  fileName.value = t.title.replace(/\.sql$/i, '')
  saving.value = true
}
function saveFile() {
  const title = fileName.value.trim().replace(/\.sql$/i, '')
  if (!title) return
  w.library.unshift({ key: uid(), title, id: t.id, db: t.db, schema: t.schema, sql: t.sql })
  t.dirty = false
  t.title = title + '.sql'
  saving.value = false
  w.panel = 'library'
}
async function format() {
  try {
    const { format } = await import('sql-formatter')
    const formatted = format(t.sql, {
      language: profile.value?.kind === 'postgres' ? 'postgresql' : 'mysql',
      keywordCase: prefs.keywordCase,
      tabWidth: prefs.indent,
      paramTypes: { custom: parameterPatterns(rules.value) },
    })
    cm.dispatch({
      changes: { from: 0, to: cm.state.doc.length, insert: formatted },
      annotations: isolateHistory.of('full'),
    })
  } catch (e) {
    notify(message(e), true)
  }
}
function split(e: PointerEvent) {
  const size = showPlan.value ? planHeight : height
  const h = wrap.value!.clientHeight,
    start = size.value
  resize(e, (_, dy) => (size.value = Math.min(82, Math.max(18, start + (dy / h) * 100))))
}
function switchConnection(e: Event) {
  t.id = (e.target as HTMLSelectElement).value
  t.db = defaultDatabase(profile.value)
  t.schema = profile.value?.schema ?? ''
  choose(t.id, t.db)

  resetResult()
  error.value = ''
}
function switchDb(e: Event) {
  t.db = (e.target as HTMLSelectElement).value
  t.schema = ''
  choose(t.id, t.db)
  resetResult()
  error.value = ''
}
defineExpose({ execute, save })
const appearance = new Compartment()
const commands = new Compartment()
function queryKeys() {
  return keymap.of([
    {
      key: prefs.executeKey,
      run: () => {
        void execute()
        return true
      },
    },
    {
      key: prefs.executeAllKey,
      run: () => {
        void execute('all')
        return true
      },
    },
  ])
}
watch(
  () => [prefs.executeKey, prefs.executeAllKey],
  () => {
    cm?.dispatch({ effects: commands.reconfigure(queryKeys()) })
  },
)
function displayOptions() {
  return [
    prefs.lineNumbers ? lineNumbers() : [],
    prefs.wrapLines ? EditorView.lineWrapping : [],
    indentUnit.of(' '.repeat(prefs.indent)),
    EditorState.tabSize.of(prefs.indent),
  ]
}
watch(
  () => [prefs.lineNumbers, prefs.wrapLines, prefs.indent, prefs.editorSize, prefs.editorFont],
  () => {
    cm?.dispatch({ effects: appearance.reconfigure(displayOptions()) })
    cm?.requestMeasure()
  },
  { flush: 'post' },
)
onMounted(() => {
  cm = new EditorView({
    parent: editor.value!,
    state: EditorState.create({
      doc: t.sql,
      extensions: [
        EditorView.contentAttributes.of({ 'aria-label': 'SQL 编辑器', spellcheck: 'false' }),
        appearance.of(displayOptions()),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        lang.of(language()),
        syntaxHighlighting(sqlTheme),
        Prec.highest(commands.of(queryKeys())),
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-Shift-s',
              run: () => {
                void saveScript()
                return true
              },
            },
            {
              key: 'Mod-s',
              run: () => {
                if (t.file) void saveScript()
                else save()
                return true
              },
            },
          ]),
        ),
        keymap.of([
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
          { key: 'Tab', run: acceptCompletion },
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            t.sql = update.state.doc.toString()
            t.dirty = true
          }
        }),
      ],
    }),
  })
  if (active.value === t) cm.focus()
})
watch(
  () => active.value?.key,
  () => {
    if (active.value === t) cm.requestMeasure()
  },
  { flush: 'post' },
)
onBeforeUnmount(() => {
  finishParameters()
  resetResult()
  cm?.destroy()
})
</script>
<template>
  <section
    ref="wrap"
    class="query"
    :class="{ production }"
    :data-env="production ? '生产环境 · ' + profile?.name : ''"
  >
    <div class="bar editor-tools">
      <button v-if="task" class="icon stop" title="停止执行" :disabled="stopping" @click="stopQuery">
        <Square />
      </button>
      <button
        v-else
        :title="shortcutTitle('executeKey')"
        class="icon play"
        :disabled="t.busy"
        @click="execute()"
      >
        <Play />
      </button>
      <button title="执行全部 SQL" class="icon green" :disabled="t.busy" @click="execute('all')">
        <PlayCircle />
      </button>
      <button title="SQL 参数设置" class="icon blue" :disabled="t.busy" @click="settingRules = true">
        <Braces />
      </button>
      <button title="查看执行计划" class="icon violet" :disabled="t.busy" @click="requestPlan(false)">
        <Workflow />
      </button>
      <button
        title="实测执行计划 (ANALYZE)"
        class="icon cyan"
        :disabled="t.busy"
        @click="requestPlan(true)"
      >
        <Timer />
      </button>
      <button title="格式化 SQL" class="icon amber" @click="format"><AlignLeft /></button>
      <button title="收藏到 SQL 库 (⌘S)" class="icon blue" @click="save"><Save /></button>
      <button class="icon blue" title="打开 SQL 文件" @click="openScript"><FolderOpen /></button>
      <button class="icon cyan" title="另存为 SQL 文件" @click="saveScript"><FileDown /></button>
      <button title="打开 SQL 库" class="icon cyan" @click="w.panel = 'library'"><BookMarked /></button>
      <button
        class="icon violet"
        title="分析血缘（选区或全部 SQL）"
        aria-label="分析血缘"
        @click="analyzeSelection"
      >
        <Network />
      </button>
      <button
        v-if="!t.transaction"
        title="开启手动事务"
        class="icon"
        :disabled="!w.online.has(t.id) || t.busy"
        @click="transact('begin')"
      >
        <GitBranch />
      </button>
      <template v-else>
        <button title="提交事务" class="icon green" :disabled="t.busy" @click="transact('commit')">
          <Check />
        </button>
        <button title="回滚事务" class="icon amber" :disabled="t.busy" @click="transact('rollback')">
          <Undo2 />
        </button>
      </template>
      <span class="grow" />
      <span class="env-tag" v-if="production">生产</span>
      <span class="tag sub" v-if="profile?.readOnly">只读</span>
      <button v-if="profile && !w.online.has(t.id)" class="link" @click="recover(profile)">连接</button>
      <div class="picker">
        <Engine v-if="profile" :kind="profile.kind" />
        <span class="name">{{ profile?.name || '选择连接' }}</span>
        <ChevronDown />
        <select
          v-if="online.length"
          aria-label="选择连接"
          :value="t.id"
          :disabled="locked"
          @change="switchConnection"
        >
          <option disabled value="">选择连接</option>
          <option v-if="profile && !w.online.has(t.id)" :value="t.id">{{ profile.name }}</option>
          <option v-for="p in online" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button v-else-if="!profile" class="overlay" aria-label="新建连接" @click="w.connection = {}" />
      </div>
      <div class="picker sub" v-if="t.id">
        <Database />
        <span class="name">{{ t.db || '选择数据库' }}</span>
        <ChevronDown />
        <select aria-label="选择数据库" :value="t.db" :disabled="locked" @change="switchDb">
          <option v-if="!t.db" value="">选择数据库</option>
          <option v-for="db in w.databases[t.id]" :key="db">{{ db }}</option>
        </select>
      </div>
      <button
        v-if="
          profile &&
          w.online.has(t.id) &&
          t.db &&
          (t.db !== profile.database || (t.schema ?? '') !== (profile.schema ?? ''))
        "
        :disabled="locked"
        class="sub set-default"
        title="设为默认数据库和模式"
        @click="setDefaultTarget(profile, t.db, t.schema)"
      >
        设为默认
      </button>
      <div class="picker sub" v-if="profile?.kind === 'postgres'">
        <Layers />
        <span class="name">{{ t.schema || '默认模式' }}</span>
        <ChevronDown />
        <select aria-label="选择模式" :value="t.schema || ''" :disabled="locked" @change="switchSchema">
          <option value="">默认模式</option>
          <option v-for="item in schemas" :key="item">{{ item }}</option>
        </select>
      </div>
    </div>
    <div
      v-show="!fullPlan"
      ref="editor"
      class="editor"
      :style="{ height: (showPlan ? planHeight : height) + '%' }"
    />
    <div class="bar result-bar">
      <i class="handle y" v-if="resultOpen && !fullPlan" @pointerdown="split" />
      <span class="sub">{{ t.transaction ? '手动事务' : '数据表' }}</span>
      <i class="divider" />
      <span v-if="omitted" class="amber" title="仅保留前 512 组执行结果">另有 {{ omitted }} 组未显示</span>
      <div class="result-tabs">
        <strong v-if="!results.length">执行结果</strong>
        <button
          v-for="(g, i) of results"
          :key="i"
          :class="{ current: selected === i && !showPlan }"
          :title="g.columns.length || g.batch ? rowCount(g) + ' 行' : g.affected + ' 行受影响'"
          @click="selectResult(i)"
        >
          结果 {{ i + 1 }}
          <small v-if="results.length > 1">
            {{ g.columns.length || g.batch ? rowCount(g) : g.affected }}
          </small>
        </button>
      </div>
      <button v-if="plan" :class="{ current: showPlan }" @click="selectResult(0, true)">
        <Workflow />
        执行计划
      </button>
      <button
        v-if="plan && showPlan"
        class="blue"
        title="实测此计划的 SQL"
        :disabled="t.busy"
        @click="requestPlan(true, plan.source)"
      >
        <Timer />
        ANALYZE
      </button>
      <button v-if="results.length > 1" title="执行摘要" @click="selectResult(-1)">
        <ListChecks />
        摘要
      </button>
      <span class="grow" />
      <button
        v-if="problemCount"
        class="sql-issues"
        title="定位下一个 SQL 问题 (F2)"
        @click="inspection?.next(cm)"
      >
        <CircleAlert />
        {{ problemCount }} 个问题
      </button>
      <ExportGrid v-if="result?.columns.length" :grid="result" :name="t.title" />
      <button v-if="result?.rows.length" title="复制结果" @click="copyResult(result)">
        <Copy />
        复制结果
      </button>
      <button :aria-expanded="resultOpen" @click="resultOpen = !resultOpen">
        <ChevronDown />
        {{ resultOpen ? '收起结果' : '展开结果' }}
      </button>
    </div>
    <Transition name="results">
      <div v-if="resultOpen" class="result-content" :style="{ minHeight: showPlan ? '160px' : undefined }">
        <div v-if="t.busy" class="center sub">
          <LoaderCircle class="spin" />
          执行中…
        </div>
        <div v-else-if="error" class="query-error">
          <p>
            <CircleAlert />
            执行失败
          </p>
          <pre>{{ error }}</pre>
        </div>
        <div v-else-if="selected === -1" class="summary">
          <table class="info">
            <thead>
              <tr>
                <th>语句</th>
                <th>类型</th>
                <th>返回行</th>
                <th>影响行</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(g, i) of results" :key="i" @click="selected = i">
                <td>#{{ i + 1 }}</td>
                <td>{{ g.columns.length ? '查询结果' : '执行完成' }}</td>
                <td>{{ rowCount(g) }}{{ (g.batch ? !g.batch.complete : g.truncated) ? '+' : '' }}</td>
                <td>{{ g.affected }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <template v-else-if="result">
          <ExecutionPlan
            v-if="plan"
            v-show="showPlan"
            v-model:expanded="planExpanded"
            :grid="result"
            :analyzed="plan.analyze"
            :request-ms="ms"
          />
          <DataGrid v-if="!showPlan" :key="selected" :tab="t" :result="result" :query-ms="ms" />
        </template>
        <div v-else class="center sub">
          <SquareTerminal />
          按 ⌘↵ 执行选中内容或当前语句
        </div>
      </div>
    </Transition>
    <ParameterRules
      v-if="settingRules"
      :kind="profile?.kind ?? 'mysql'"
      :rules="rules"
      @close="settingRules = false"
      @apply="applyRules"
    />
    <QueryParameters
      v-if="prompt && profile"
      :sql="prompt.text"
      :kind="profile.kind"
      :target="label(t.id, t.db, t.schema)"
      :production="hasProduction(profile)"
      :inputs="prompt.inputs"
      :previous="prompt.previous"
      :next="prompt.next"
      @close="finishParameters()"
      @confirm="finishParameters"
    />
    <AnalyzePlan
      v-if="pendingAnalysis && profile"
      :source="pendingAnalysis"
      :kind="profile.kind"
      :target="label(t.id, t.db, t.schema)"
      :production="hasProduction(profile)"
      :manual="runningTx"
      :version="w.servers[t.id]?.version"
      @close="pendingAnalysis = ''"
      @confirm="confirmAnalysis"
    />
    <Modal v-if="saving" title="收藏到 SQL 库" @close="saving = false">
      <form @submit.prevent="saveFile">
        <input v-model="fileName" aria-label="名称" placeholder="名称" autofocus />
        <footer>
          <button type="button" class="btn" @click="saving = false">取消</button>
          <button class="btn primary" :disabled="!fileName.trim()">收藏</button>
        </footer>
      </form>
    </Modal>
  </section>
</template>
