<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowRight,
  ChevronsRight,
  Copy,
  FileCode2,
  KeyRound,
  Link2,
  LocateFixed,
  Plus,
  SquarePen,
  Table2,
  Trash2,
} from '@lucide/vue'
import { copy } from '../work'
import { joinSql, qualified, type Entity, type Relation } from '../er/model'
import type { Kind } from '../types'
const props = defineProps<{
  kind: Kind
  table: Entity
  field: string
  relation?: Relation
  note?: string
}>()
const emit = defineEmits<{
  close: []
  focus: [t: Entity]
  pick: [t: Entity, column?: string]
  inspect: [r: Relation]
  query: [sql: string]
  open: [t: Entity, action: 'table' | 'structure' | 'ddl']
  add: []
  remove: [r: Relation]
  annotate: [t: Entity, note: string]
}>()
const column = computed(() => props.table.fields.get(props.field))
const sql = computed(() => (props.relation ? joinSql(props.kind, props.relation) : ''))
const editing = ref(false)
const draft = ref('')
function editNote() {
  draft.value = props.note ?? ''
  editing.value = true
}
function saveNote() {
  emit('annotate', props.table, draft.value)
  editing.value = false
}
watch([() => props.table.id, () => props.relation], () => {
  editing.value = false
})
const references = computed(() =>
  props.table.relations.filter(
    (r) =>
      !props.field ||
      r.pairs.some(
        ([a, b]) =>
          (r.from === props.table && a === props.field) || (r.to === props.table && b === props.field),
      ),
  ),
)
</script>
<template>
  <aside aria-label="ER 详情" class="details">
    <div class="bar">
      <strong>{{ relation ? '关系详情' : column ? '字段详情' : '表详情' }}</strong>
      <span class="grow" />
      <button class="icon" title="收起详情" @click="emit('close')"><ChevronsRight /></button>
    </div>
    <div class="scroll" v-if="relation">
      <section>
        <small :class="relation.virtual ? 'violet' : 'blue'">
          {{ relation.virtual ? '虚拟关系 · 仅本机' : '数据库外键' }}
        </small>
        <h3>{{ relation.name }}</h3>
        <div class="endpoint" v-for="(t, i) of [relation.from, relation.to]" :key="i">
          <div class="line">
            <span class="sub">{{ i ? '被引用表' : '引用表' }}</span>
            <span class="grow" />
            <b v-if="!relation.virtual">{{ i ? relation.target : relation.source }}</b>
          </div>
          <button class="link" @click="emit('pick', t)">
            <Table2 />
            {{ qualified(t) }}
          </button>
        </div>
        <small v-if="relation.virtual">手动标记的列对应关系，基数未知。</small>
        <small v-else-if="relation.target === '?'">未找到可核对的被引用端唯一键，基数待确认。</small>
        <small v-else>0 表示可无匹配，1 表示一条，N 表示多条。</small>
      </section>
      <section>
        <strong>关联字段 · {{ relation.pairs.length }} 对</strong>
        <div class="mapping" v-for="([a, b], i) of relation.pairs" :key="i">
          <button @click="emit('pick', relation.from, a)">{{ a }}</button>
          <ArrowRight />
          <button @click="emit('pick', relation.to, b)">{{ b }}</button>
        </div>
        <div class="line rule" v-if="relation.update">
          ON UPDATE
          <span class="grow" />
          {{ relation.update }}
        </div>
        <div class="line rule" v-if="relation.remove">
          ON DELETE
          <span class="grow" />
          {{ relation.remove }}
        </div>
      </section>
      <section>
        <div class="line">
          <strong>JOIN 语句</strong>
          <span class="grow" />
          <button class="link" @click="copy(sql)">
            <Copy />
            复制 JOIN
          </button>
        </div>
        <pre>{{ sql }}</pre>
        <button class="btn" @click="emit('query', sql)">
          <FileCode2 />
          在查询页打开
        </button>
      </section>
      <button v-if="relation.virtual" class="danger remove" @click="emit('remove', relation)">
        <Trash2 />
        删除虚拟关系
      </button>
    </div>
    <div class="scroll" v-else>
      <section>
        <h3>{{ qualified(table) }}</h3>
        <p v-if="table.comment">{{ table.comment }}</p>
        <div class="line actions">
          <button class="btn" @click="emit('open', table, 'table')">表数据</button>
          <button class="btn" @click="emit('open', table, 'structure')">表结构</button>
          <button class="btn" @click="emit('open', table, 'ddl')">DDL</button>
        </div>
        <button class="link" @click="emit('focus', table)">
          <LocateFixed />
          聚焦关联表
        </button>
      </section>
      <section v-if="column">
        <strong>{{ column.name }}</strong>
        <p>
          {{ column.type }} · {{ column.nullable ? '允许空值' : '非空' }}{{ column.pk ? ' · 主键' : ''
          }}{{ column.fk ? ' · 外键' : '' }}
        </p>
        <p v-if="column.comment">{{ column.comment }}</p>
        <button class="link" @click="emit('pick', table)">查看整表关系</button>
      </section>
      <section v-else-if="table.keys.length">
        <div v-for="k of table.keys" :key="k.name" class="key-row">
          <KeyRound :class="k.primary ? 'amber' : 'green'" />
          <div>
            <small>{{ k.primary ? '主键' : '唯一索引' }} · {{ k.name }}</small>
            <div>{{ k.columns.join(', ') }}</div>
          </div>
        </div>
      </section>
      <section>
        <div class="line">
          <strong>关系 · {{ references.length }}</strong>
          <span class="grow" />
          <button class="link" @click="emit('add')">
            <Plus />
            虚拟关系
          </button>
        </div>
        <p v-if="!references.length">没有可见的关联。</p>
        <button
          v-for="r in references"
          :key="r.id"
          class="reference"
          :aria-label="'查看关系 ' + r.name"
          @click="emit('inspect', r)"
        >
          <Link2 v-if="r.virtual" class="violet" />
          <ArrowUpRight v-else-if="r.from === table" class="blue" />
          <ArrowDownLeft v-else class="green" />
          <span>
            <span>
              {{ r.from === table ? '引用 ' : '被引用于 '
              }}{{ qualified(r.from === table ? r.to : r.from) }}
            </span>
            <small>{{ r.name }}</small>
          </span>
        </button>
      </section>
      <section>
        <div class="line">
          <strong>本机注释</strong>
          <span class="grow" />
          <button v-if="!editing" class="icon" title="编辑本机注释" @click="editNote">
            <SquarePen />
          </button>
        </div>
        <template v-if="editing">
          <textarea aria-label="本机注释" rows="3" maxlength="500" v-model="draft" />
          <div class="line">
            <span class="grow" />
            <button @click="editing = false">取消</button>
            <button class="btn primary" @click="saveNote">保存注释</button>
          </div>
        </template>
        <p v-else-if="note">{{ note }}</p>
      </section>
    </div>
  </aside>
</template>
<style scoped>
.details {
  font-size: 12px;
}
.bar {
  height: 42px;
  padding-inline: 14px 9px;
}
.bar strong {
  font-size: 13px;
}
.scroll {
  overflow-wrap: anywhere;
}
section {
  padding: 14px;
  border-bottom: 1px solid var(--line);
}
section:last-child {
  border-bottom: 0;
}
h3 {
  font: 600 14px/1.5 var(--mono);
  margin: 3px 0 7px;
}
button {
  font-size: 12px;
  padding: 4px;
  gap: 4px;
}
button svg,
.key-row svg,
.mapping svg {
  width: 14px;
  height: 14px;
}
.actions {
  flex-wrap: wrap;
  margin: 12px 0 6px;
}
.btn {
  padding: 4px 9px;
  min-height: 27px;
}
p {
  color: var(--sub);
  margin: 5px 0;
  white-space: pre-wrap;
}
small {
  line-height: 1.6;
}
.key-row {
  display: flex;
  gap: 6px;
  align-items: baseline;
}
.key-row + .key-row {
  margin-top: 10px;
}
.reference,
.endpoint button,
.mapping button {
  font-family: var(--mono);
  white-space: normal;
  text-align: left;
  justify-content: flex-start;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.reference {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 4px;
}
.reference small {
  display: block;
}
.reference svg {
  margin-top: 2px;
}
.endpoint {
  margin: 12px 0 4px;
}
.endpoint button {
  padding-left: 0;
}
.mapping {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr);
  align-items: center;
  margin: 6px 0;
  gap: 5px;
}
.mapping button {
  color: var(--blue);
  background: var(--select);
  padding-inline: 3px;
}
.rule {
  margin-top: 8px;
  font: 11px var(--mono);
  color: var(--sub);
}
textarea,
pre {
  width: 100%;
  background: var(--strip);
  font: 12px/1.6 var(--mono);
  border-radius: 6px;
  padding: 8px;
  white-space: pre-wrap;
  user-select: text;
  -webkit-user-select: text;
}
textarea {
  margin: 8px 0;
  border: 1px solid var(--strong);
  resize: vertical;
}
.remove {
  margin: 12px;
}
</style>
