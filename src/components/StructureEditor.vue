<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { MySQL, PostgreSQL } from '@codemirror/lang-sql'
import { classHighlighter, highlightCode } from '@lezer/highlight'
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Copy,
  Database,
  FileCode2,
  LoaderCircle,
  LockKeyhole,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows3,
  Search,
  SlidersHorizontal,
  X,
} from '@lucide/vue'
import { run, message } from '../api'
import { isProduction } from '../connections'
import { labels, tableGroups, type TableDetail } from '../objectTree'
import { structureDraft, structurePlan, type Structure } from '../structure'
import type { Column, Tab } from '../types'
import { closeTabs, copy, newQuery, openTable, profileFor, recover, w } from '../work'
import DdlPanel from './DdlPanel.vue'
import StructureFields from './StructureFields.vue'
import StructureDetails from './StructureDetails.vue'
import StructureImpact from './StructureImpact.vue'

const props = defineProps<{ tab: Tab }>()
const t = props.tab
const table = t.table!
const profile = computed(() => profileFor(t.id))
const target = computed(() => ({ profile: profile.value!, db: t.db, table }))
const online = computed(() => w.online.has(t.id))
const pg = computed(() => profile.value?.kind === 'postgres')
const location = computed(() =>
  [profile.value?.name, t.db, pg.value && table.schema, table.name].filter(Boolean).join(' / '),
)
const source = shallowRef<Structure>({ columns: [], view: false })
const draft = ref(structureDraft(table, source.value))
const editable = computed(() => !!profile.value && !profile.value.readOnly && !source.value.view)
const loading = ref(false)
const error = ref('')
const ready = ref(false)
const confirmReset = ref(false)
const section = ref<'columns' | 'ddl' | TableDetail>('columns')
const density = ref('standard')
const term = ref('')
const search = computed(() => term.value.trim().toLowerCase())
const collapsed = ref(false)
const fields = ref<InstanceType<typeof StructureFields>>()
const details = ref<InstanceType<typeof StructureDetails>>()
const indexNames = ref<string[]>([])
const generated = ref('')
const plan = computed(() =>
  structurePlan(profile.value?.kind ?? 'mysql', table, source.value, draft.value, indexNames.value),
)
const sql = computed(() => plan.value.statements.join('\n'))
const changed = computed(() => !!(plan.value.error || sql.value))
const tokens = computed(() => {
  const result: { content: string; style: string }[] = []
  const tree = (pg.value ? PostgreSQL : MySQL).language.parser.parse(sql.value)
  const append = (content: string, style: string) => result.push({ content, style })
  highlightCode(sql.value, tree, classHighlighter, append, () => append('\n', ''))
  return result
})

watch([changed, sql, generated], () => {
  t.confirmClose = false
  t.dirty = changed.value && (!sql.value || sql.value !== generated.value)
})
watch(section, () => {
  term.value = ''
  confirmReset.value = false
})
function reset() {
  draft.value = structureDraft(table, source.value)
  generated.value = ''
  term.value = ''
  confirmReset.value = false
}

watch(
  [online, () => t.refresh],
  async ([connected], _, cleanup) => {
    if (!connected || t.dirty) return
    let stale = false
    cleanup(() => {
      stale = true
    })
    ready.value = false
    loading.value = true
    error.value = ''
    try {
      const data = await run<Structure | Column[]>(t.id, t.db, {
        action: 'columns',
        table,
        structure: true,
      })
      if (stale) return
      source.value = Array.isArray(data) ? { columns: data, view: false } : data
      indexNames.value = []
      if (source.value.view && section.value !== 'ddl') section.value = 'columns'
      reset()
      ready.value = true
    } catch (e) {
      if (!stale) error.value = message(e)
    } finally {
      if (!stale) loading.value = false
    }
  },
  { immediate: true },
)

function refresh() {
  if (!loading.value && online.value && !t.dirty) t.refresh++
}
function discardAndClose() {
  t.dirty = false
  void closeTabs([t])
}
function add() {
  term.value = ''
  if (section.value === 'columns') void fields.value?.add()
  if (section.value === 'indexes') void details.value?.add()
}
function submit() {
  if (!editable.value || !online.value || !ready.value || !sql.value) return
  generated.value = sql.value
  newQuery(sql.value, t.id, t.db, table.schema, '变更 SQL · ' + table.name)
}
</script>

<template>
  <section class="structure-editor" aria-label="表结构" :data-density="density">
    <div class="line structure-target">
      <Database class="sub" />
      <strong class="name grow" :title="location">{{ location }}</strong>
      <span class="env-tag" v-if="isProduction(profile, t.db)">生产</span>
      <span class="line sub" v-if="!editable">
        <LockKeyhole />
        只读
      </span>
      <span class="tag">{{ pg ? 'PostgreSQL' : 'MySQL' }}</span>
      <button
        :title="t.dirty ? '请先生成 SQL 或重置变更' : '刷新结构 (F5)'"
        :disabled="!online || loading || t.dirty"
        @click="refresh"
      >
        <RefreshCw :class="{ spin: loading }" />
        刷新
      </button>
    </div>
    <div v-if="t.confirmClose" class="line structure-footer" role="alert">
      <span class="grow">尚未生成 SQL，放弃变更并关闭？</span>
      <button class="btn" @click="t.confirmClose = false">取消</button>
      <button class="btn destructive" @click="discardAndClose">丢弃并关闭</button>
    </div>
    <div v-if="!online" class="center sub">
      连接已断开
      <button v-if="profile" class="link" @click="recover(profile)">重新连接</button>
    </div>
    <div v-else-if="loading" role="status" class="center sub">
      <LoaderCircle class="spin" />
      正在读取表结构…
    </div>
    <div v-else-if="error" role="alert" class="center danger">
      {{ error }}
      <button class="link" @click="refresh">重试</button>
    </div>
    <template v-else-if="ready">
      <div class="line structure-properties">
        <label class="line">
          表名
          <input v-model="draft.name" aria-label="表名" :disabled="!editable" :title="draft.name" />
        </label>
        <label class="line">
          注释
          <input
            v-model="draft.comment"
            aria-label="表注释"
            placeholder="表注释"
            :disabled="!editable"
            :title="draft.comment"
          />
        </label>
        <span class="sub">{{ draft.fields.filter((f) => !f.dropped).length }} 字段</span>
      </div>
      <div class="structure-body">
        <div class="line structure-tools">
          <nav class="segments" aria-label="结构分类">
            <button
              :class="{ on: section === 'ddl' }"
              :aria-pressed="section === 'ddl'"
              @click="section = 'ddl'"
            >
              DDL
            </button>
            <button
              v-for="key of tableGroups(!source.view)"
              :key="key"
              :class="{ on: section === key }"
              :aria-pressed="section === key"
              @click="section = key"
            >
              {{ labels[key] }}
            </button>
          </nav>
          <div class="line structure-actions">
            <button
              class="btn"
              title="查看数据"
              aria-label="查看数据"
              @click="openTable(t.id, t.db, table)"
            >
              <Rows3 />
              <span>查看数据</span>
            </button>
            <template v-if="section !== 'ddl'">
              <label class="line density" title="显示密度">
                <SlidersHorizontal />
                <select v-model="density" aria-label="显示密度">
                  <option value="compact">紧凑</option>
                  <option value="standard">标准</option>
                  <option value="comfortable">宽松</option>
                </select>
              </label>
              <label class="search">
                <Search />
                <input
                  v-model="term"
                  :aria-label="'搜索' + labels[section]"
                  :placeholder="'搜索' + labels[section]"
                  @keydown.esc.prevent="term = ''"
                />
                <button v-if="term" class="icon" title="清空搜索" @click="term = ''"><X /></button>
              </label>
              <button
                v-if="editable && (section === 'columns' || section === 'indexes')"
                class="btn primary"
                :disabled="section === 'indexes' && !draft.fields.some((f) => !f.dropped)"
                @click="add"
              >
                <Plus />
                新增{{ labels[section] }}
              </button>
            </template>
          </div>
        </div>
        <KeepAlive>
          <StructureFields
            v-if="section === 'columns'"
            ref="fields"
            :draft="draft"
            :pg="pg"
            :editable="editable"
            :search="search"
            @clear-search="term = ''"
          />
          <DdlPanel v-else-if="section === 'ddl'" :target="target" :source="source.mysqlDdl" embedded />
          <StructureDetails
            v-else
            ref="details"
            :key="section"
            :target="target"
            :group="section"
            :draft="draft"
            :editable="editable"
            :search="search"
            @indexes="indexNames = $event"
          />
        </KeepAlive>
      </div>
      <template v-if="editable">
        <div class="structure-preview" :class="{ collapsed }">
          <div class="line preview-tools">
            <strong>SQL 预览</strong>
            <span class="tag">{{ plan.statements.length }}</span>
            <StructureImpact v-if="w.current === t.key && w.module === 'database'" :target :draft />
            <span class="grow" />
            <button
              :title="collapsed ? '展开 SQL 预览' : '收起 SQL 预览'"
              :aria-expanded="!collapsed"
              class="icon"
              @click="collapsed = !collapsed"
            >
              <ChevronUp v-if="collapsed" />
              <ChevronDown v-else />
            </button>
            <button :disabled="!sql" @click="copy(sql)">
              <Copy />
              复制 SQL
            </button>
          </div>
          <div v-if="!collapsed" class="preview-content">
            <pre
              v-if="sql"
              aria-label="变更 SQL"
            ><span v-for="(token,i) in tokens" :key="i" :class="token.style">{{ token.content }}</span></pre>
            <div v-else class="center sub">{{ plan.error ? '请补全变更信息' : '暂无变更' }}</div>
          </div>
        </div>
        <div class="line structure-footer">
          <template v-if="confirmReset">
            <span class="grow">放弃当前结构变更？</span>
            <button class="btn" @click="confirmReset = false">取消</button>
            <button class="btn destructive" @click="reset">重置变更</button>
          </template>
          <template v-else>
            <span v-if="plan.error" class="line grow amber" role="alert">
              <CircleAlert />
              {{ plan.error }}
            </span>
            <span v-else class="grow sub">
              {{
                generated && generated === sql ? '已生成查询，请核对后手动执行' : '在查询页核对后手动执行'
              }}
            </span>
            <button v-if="changed" @click="confirmReset = true">
              <RotateCcw />
              重置
            </button>
            <button class="btn primary" :disabled="!sql" @click="submit">
              <FileCode2 />
              生成变更 SQL
            </button>
          </template>
        </div>
      </template>
    </template>
  </section>
</template>

<style src="../structure.css"></style>
