<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowRight,
  ChevronDown,
  KeyRound,
  TriangleAlert,
  LoaderCircle,
  RefreshCw,
  Table2,
} from '@lucide/vue'
import { message, run } from '../api'
import { modes, type Item, type Endpoint } from '../transfer/model'
import type { Grid } from '../types'
const props = defineProps<{ items: Item[]; from: Endpoint; loading: boolean }>()
const emit = defineEmits<{ update: [item: Item]; reset: [item: Item] }>()
const current = ref(props.items[0])
const section = ref('列映射')
const table = ref<Grid>()
const error = ref('')
const sampleBusy = ref(false)
const plan = computed(() => current.value.plan)
const choices = computed(
  () => plan.value?.targets.filter((t) => !t.generated && !t.default?.includes('nextval(')) ?? [],
)
const sql = computed(() =>
  [plan.value?.ddl, plan.value?.readSql, plan.value?.writeSql]
    .filter(Boolean)
    .map((s) => s + ';')
    .join('\n\n'),
)
const issue = (item: Item) => item.error || item.plan?.errors[0]
const count = computed(() => plan.value?.fields.filter((f) => f.target !== null).length ?? 0)
function change(i: number, target: string | null) {
  const item = current.value
  if (!item.columns) return
  item.columns[i].target = target
  emit('update', item)
}
watch(current, () => {
  section.value = '列映射'
  table.value = undefined
  error.value = ''
})
watch([current, section], async ([item, pane], _, cleanup) => {
  let stale = false
  cleanup(() => (stale = true))
  if (pane !== '源数据预览' || table.value) return
  sampleBusy.value = true
  error.value = ''
  const { id, database, schema } = props.from
  try {
    const grid = await run<Grid>(id, database, {
      action: 'page',
      table: { name: item.source, schema },
      page: 1,
      size: 5,
      sort: '',
      desc: false,
      filter: null,
    })
    if (!stale) table.value = grid
  } catch (e) {
    if (!stale) error.value = message(e)
  } finally {
    if (!stale) sampleBusy.value = false
  }
})
</script>
<template>
  <div class="review">
    <div class="items">
      <div class="bar">
        <strong>传输清单</strong>
        <span class="sub">{{ items.length }}</span>
      </div>
      <div class="scroll">
        <button
          v-for="item in items"
          :key="item.source"
          :class="{ chosen: item === current }"
          @click="current = item"
        >
          <span class="line">
            <Table2 />
            <span class="name" :title="item.source">{{ item.source }}</span>
            <TriangleAlert v-if="issue(item)" class="danger" />
            <LoaderCircle v-else-if="!item.plan || item.pending" class="spin sub" />
          </span>
          <span class="line sub">
            <ArrowRight />
            <span class="name" :title="item.target">{{ item.target }}</span>
            <small>{{ modes[item.mode] }}</small>
          </span>
        </button>
      </div>
    </div>
    <div class="config">
      <div class="bar">
        <div class="segments">
          <button
            v-for="name in ['列映射', '源数据预览', 'SQL 预览']"
            :key="name"
            :aria-pressed="name === section"
            :class="{ on: section === name }"
            @click="section = name"
          >
            {{ name }}
          </button>
        </div>
        <div class="grow" />
        <small v-if="plan">{{ count }} / {{ plan.fields.length }} 列</small>
        <button class="sub" :disabled="loading" @click="emit('reset', current)">
          <RefreshCw />
          重新匹配
        </button>
      </div>
      <template v-if="section === '源数据预览'">
        <div v-if="sampleBusy" class="center sub">
          <LoaderCircle class="spin" />
          读取样例…
        </div>
        <div v-else-if="error" class="center danger">{{ error }}</div>
        <div v-else-if="!table?.rows.length" class="center sub">源表没有数据</div>
        <div class="scroll" v-else>
          <table class="sample">
            <thead>
              <tr>
                <th v-for="c in table.columns" :key="c.name">{{ c.name }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in table.rows" :key="i">
                <td v-for="(cell, j) in row" :key="j" :class="{ muted: cell === null }">
                  {{ cell === null ? 'NULL' : cell }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="note sub">最多显示 5 行源数据。传输读取整表，不含未提交的编辑。</div>
      </template>
      <div v-else-if="!plan" class="center sub">
        <LoaderCircle v-if="!current.error" class="spin" />
        {{ current.error ? '无法生成预览' : '正在检查字段…' }}
      </div>
      <template v-else-if="section === 'SQL 预览'">
        <pre class="sql">{{ sql || '请先解决列映射问题' }}</pre>
        <div v-if="plan.writeSql" class="note sub">
          写入语句显示单行参数模板，实际批次会按行数和数据大小调整。
        </div>
      </template>
      <div class="scroll" v-else>
        <div class="field titles">
          <span>源字段</span>
          <span>源类型</span>
          <span>目标字段</span>
          <span>目标类型</span>
        </div>
        <div class="field" v-for="(f, i) in plan.fields" :key="f.name">
          <label class="remember" :title="f.name">
            <input
              type="checkbox"
              :aria-label="'传输字段 ' + f.name"
              :checked="current.columns?.[i].target !== null"
              @change="
                change(
                  i,
                  ($event.target as HTMLInputElement).checked
                    ? current.mode === 'append'
                      ? ''
                      : f.name
                    : null,
                )
              "
            />
            <KeyRound v-if="f.pk" class="amber" />
            <span class="name">{{ f.name }}</span>
          </label>
          <span class="name sub" :title="f.ty">{{ f.ty }}</span>
          <span class="sub" v-if="current.columns?.[i].target === null">跳过</span>
          <span class="select" v-else-if="current.mode === 'append'">
            <select
              :value="current.columns?.[i]?.target"
              :aria-label="f.name + ' 目标字段'"
              @change="change(i, ($event.target as HTMLSelectElement).value)"
            >
              <option disabled value="">选择目标字段</option>
              <option v-for="c in choices" :key="c.name" :value="c.name">{{ c.name }}</option>
            </select>
            <ChevronDown />
          </span>
          <input
            v-else
            :value="current.columns?.[i]?.target"
            :aria-label="f.name + ' 目标字段'"
            spellcheck="false"
            @input="change(i, ($event.target as HTMLInputElement).value)"
          />
          <span class="name" :class="f.ty !== f.targetType ? 'blue' : 'sub'" :title="f.targetType">
            {{ f.target === null ? '—' : f.targetType || '待确认' }}
          </span>
        </div>
      </div>
      <div v-if="issue(current) || plan?.warnings.length" class="note messages">
        <div class="danger" role="alert" v-if="current.error">{{ current.error }}</div>
        <div v-for="problem in plan?.errors" :key="problem" class="danger">{{ problem }}</div>
        <div v-for="warning in plan?.warnings" :key="warning" class="sub">{{ warning }}</div>
      </div>
    </div>
  </div>
</template>
<style scoped>
.review {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 25% minmax(0, 1fr);
}
.items,
.config {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.items {
  border-right: 1px solid var(--line);
}
.items button {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  text-align: left;
  padding: 10px 12px;
  border-radius: 0;
  border-bottom: 1px solid var(--line);
}
.items .sub .name {
  flex: 1;
}
.items .chosen {
  background: var(--select);
  color: var(--blue);
}
.bar {
  height: 46px;
  padding: 0 12px;
  gap: 7px;
}
.bar svg,
.items svg,
.select svg {
  width: 14px;
}
.segments button {
  height: 26px;
  padding: 0 10px;
}
.scroll,
.sql {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.field {
  display: grid;
  grid-template-columns: 1.15fr 1fr 1.35fr 1fr;
  gap: 9px;
  align-items: center;
  padding: 6px 12px;
  font-size: 12px;
  border-bottom: 1px solid var(--line);
  min-height: 40px;
}
.field label {
  min-width: 0;
  color: var(--fg);
}
.field .select {
  min-width: 0;
}
.field select,
.field > input {
  height: 28px;
  text-overflow: ellipsis;
  padding-left: 7px;
}
.field select {
  padding-right: 24px;
}
.remember input {
  flex: none;
  accent-color: var(--blue);
}
.titles,
.sample th {
  min-height: 32px;
  position: sticky;
  top: 0;
  background: var(--strip);
  z-index: 1;
  color: var(--sub);
  font-weight: 500;
}
.note {
  font-size: 12px;
  line-height: 1.55;
  padding: 8px 12px;
  border-top: 1px solid var(--line);
  background: var(--chrome);
  overflow-wrap: anywhere;
}
.messages {
  max-height: 27%;
  overflow: auto;
  user-select: text;
  -webkit-user-select: text;
}
.sample,
.sql {
  user-select: text;
  -webkit-user-select: text;
  font: 12px/1.65 var(--mono);
}
.sql {
  margin: 0;
  padding: 12px 15px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sample {
  min-width: 100%;
  text-align: left;
  white-space: nowrap;
}
.sample th,
.sample td {
  border-bottom: 1px solid var(--line);
  border-right: 1px solid var(--line);
  max-width: 230px;
  text-overflow: ellipsis;
  overflow: hidden;
  padding: 5px 10px;
}
.center {
  padding: 0 10px;
  overflow-wrap: anywhere;
}
</style>
