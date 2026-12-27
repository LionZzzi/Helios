<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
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
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, foldGutter, syntaxHighlighting } from '@codemirror/language'
import {
  closeBrackets,
  closeBracketsKeymap,
  autocompletion,
  completionKeymap,
} from '@codemirror/autocomplete'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { sqlTheme } from '../sqlTheme'
import { sql, MySQL, PostgreSQL, SQLite } from '@codemirror/lang-sql'
import {
  Play,
  Save,
  AlignLeft,
  ChevronDown,
  ChevronUp,
  Database,
  LoaderCircle,
  Copy,
  BookMarked,
  CircleAlert,
  Network,
  SquareTerminal,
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
  uid,
  notify,
  resize,
  copy,
  inspectLineage,
} from '../work'
import { message, run } from '../api'
import { demoId, type Grid, type Tab } from '../types'
import DataGrid from './DataGrid.vue'
import Engine from './Engine.vue'
import Modal from './Modal.vue'

const props = defineProps<{ tab: Tab }>()
const t = props.tab
const editor = ref<HTMLDivElement>(),
  wrap = ref<HTMLElement>(),
  height = ref(49),
  resultOpen = ref(true)
const result = ref<Grid>(),
  ms = ref(0),
  error = ref(''),
  saving = ref(false),
  fileName = ref('')
const profile = computed(() => profileFor(t.id)),
  online = computed(() => profiles.value.filter((p) => w.online.has(p.id)))
const dialect = computed(() =>
  t.id === demoId ? SQLite : profile.value?.kind === 'postgres' ? PostgreSQL : MySQL,
)
const schemas = ref<string[]>([])
watch(
  () => [t.id, t.db, w.revision],
  async (_, __, onCleanup) => {
    let stale = false
    onCleanup(() => {
      stale = true
    })
    schemas.value = []
    if (profile.value?.kind !== 'postgres' || !t.db) return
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
  result.value = undefined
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
  void inspectLineage(t, sel.empty ? t.sql : cm.state.sliceDoc(sel.from, sel.to))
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
async function execute() {
  if (t.busy) return
  const text = currentSql()
  if (!text) return notify('请先输入 SQL')
  if (!w.online.has(t.id)) return notify('请先连接并选择目标数据库', true)
  const confirmed = needsConfirmation(text)
  if (
    confirmed &&
    !(await ask(
      '确认执行 SQL？',
      '目标为 ' + label(t.id, t.db, t.schema) + '。此操作可能更改数据或表结构。',
      '确认执行',
      text,
      true,
    ))
  )
    return
  t.busy = true
  error.value = ''
  resultOpen.value = true
  const start = performance.now()
  try {
    result.value = await run<Grid>(t.id, t.db, { action: 'query', sql: text, confirmed, schema: t.schema })
    if (confirmed) {
      for (const other of w.tabs)
        if (other.table && other.id === t.id && other.db === t.db && !other.dirty) other.refresh++
      if (/\b(create|alter|drop|rename)\b/i.test(text)) w.revision++
    }
  } catch (e) {
    error.value = message(e)
    result.value = undefined
  } finally {
    t.busy = false
    ms.value = Math.round(performance.now() - start)
    w.history.unshift({
      key: uid(),
      title: label(t.id, t.db, t.schema),
      id: t.id,
      db: t.db,
      schema: t.schema,
      sql: text,
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      ms: ms.value,
      error: error.value,
    })
    if (w.history.length > 100) w.history.pop()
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
      language: t.id === demoId ? 'sqlite' : profile.value?.kind === 'postgres' ? 'postgresql' : 'mysql',
      keywordCase: 'upper',
    })
    cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: formatted } })
  } catch (e) {
    notify(message(e), true)
  }
}
function split(e: PointerEvent) {
  const h = wrap.value!.clientHeight,
    start = height.value
  resize(e, (_, dy) => (height.value = Math.min(82, Math.max(18, start + (dy / h) * 100))))
}
function switchConnection(e: Event) {
  t.id = (e.target as HTMLSelectElement).value
  t.db =
    profile.value?.database ||
    (profile.value?.kind === 'postgres' ? 'postgres' : (w.databases[t.id]?.[0] ?? ''))
  t.schema = ''
  choose(t.id, t.db)
  cm.dispatch({ effects: lang.reconfigure(sql({ dialect: dialect.value, upperCaseKeywords: true })) })
  result.value = undefined
  error.value = ''
}
function switchDb(e: Event) {
  t.db = (e.target as HTMLSelectElement).value
  t.schema = ''
  choose(t.id, t.db)
  result.value = undefined
  error.value = ''
}
defineExpose({ execute, save })
onMounted(() => {
  cm = new EditorView({
    parent: editor.value!,
    state: EditorState.create({
      doc: t.sql,
      extensions: [
        EditorView.contentAttributes.of({ 'aria-label': 'SQL 编辑器', spellcheck: 'false' }),
        lineNumbers(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        autocompletion(),
        lang.of(sql({ dialect: dialect.value, upperCaseKeywords: true })),
        syntaxHighlighting(sqlTheme),
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                void execute()
                return true
              },
            },
            {
              key: 'Mod-s',
              run: () => {
                save()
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
          ...completionKeymap,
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
  if (t.initialRun) {
    t.initialRun = false
    void execute()
  }
})
watch(
  () => active.value?.key,
  () => {
    if (active.value === t) cm.requestMeasure()
  },
  { flush: 'post' },
)
onBeforeUnmount(() => cm?.destroy())
</script>
<template>
  <section ref="wrap" class="query">
    <div class="bar editor-tools">
      <button title="运行选中内容或当前语句 (⌘↵)" class="icon play" :disabled="t.busy" @click="execute">
        <LoaderCircle v-if="t.busy" class="spin" />
        <Play v-else />
      </button>
      <button title="格式化 SQL" class="icon amber" @click="format"><AlignLeft /></button>
      <button title="收藏到 SQL 库 (⌘S)" class="icon blue" @click="save"><Save /></button>
      <button title="打开 SQL 库" class="icon cyan" @click="w.panel = 'library'"><BookMarked /></button>
      <button
        class="icon violet"
        title="分析血缘（选区或全部 SQL）"
        aria-label="分析血缘"
        @click="analyzeSelection"
      >
        <Network />
      </button>
      <span class="grow" />
      <div class="picker">
        <Engine v-if="profile" :kind="t.id === demoId ? demoId : profile.kind" />
        <span class="name">{{ profile?.name || '选择连接' }}</span>
        <ChevronDown />
        <select
          v-if="online.length"
          aria-label="选择连接"
          :value="t.id"
          :disabled="t.busy"
          @change="switchConnection"
        >
          <option disabled value="">选择连接</option>
          <option v-for="p in online" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button v-else class="overlay" aria-label="新建连接" @click="w.connection = {}" />
      </div>
      <div class="picker sub" v-if="t.id">
        <Database />
        <span class="name">{{ t.db || '选择数据库' }}</span>
        <ChevronDown />
        <select aria-label="选择数据库" :value="t.db" :disabled="t.busy" @change="switchDb">
          <option v-if="!t.db" value="">选择数据库</option>
          <option v-for="db in w.databases[t.id]" :key="db">{{ db }}</option>
        </select>
      </div>
      <div class="picker sub" v-if="profile?.kind === 'postgres'">
        <Layers />
        <span class="name">{{ t.schema || '默认模式' }}</span>
        <ChevronDown />
        <select aria-label="选择模式" :value="t.schema || ''" :disabled="t.busy" @change="switchSchema">
          <option value="">默认模式</option>
          <option v-for="item in schemas" :key="item">{{ item }}</option>
        </select>
      </div>
    </div>
    <div ref="editor" class="editor" :style="resultOpen ? { height: height + '%' } : { flex: '1' }" />
    <div class="bar result-bar">
      <i class="handle y" v-if="resultOpen" @pointerdown="split" />
      <span class="sub">数据表</span>
      <i class="divider" />
      <strong>执行结果</strong>
      <span class="grow" />
      <button
        v-if="result?.rows.length"
        title="复制结果"
        @click="
          copy(
            [result.columns.map((c) => c.name), ...result.rows]
              .map((row) => row.map((v) => v ?? 'NULL').join('\t'))
              .join('\n'),
          )
        "
      >
        <Copy />
        复制结果
      </button>
      <button @click="resultOpen = !resultOpen">
        <ChevronDown v-if="resultOpen" />
        <ChevronUp v-else />
        {{ resultOpen ? '收起结果' : '展开结果' }}
      </button>
    </div>
    <template v-if="resultOpen">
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
      <DataGrid v-else-if="result" :tab="t" :result="result" :query-ms="ms" />
      <div v-else class="center sub">
        <SquareTerminal />
        按 ⌘↵ 执行选中内容或当前语句
      </div>
    </template>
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
