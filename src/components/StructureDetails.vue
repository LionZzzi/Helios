<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { LoaderCircle, Plus, Trash2, Undo2, X } from '@lucide/vue'
import { message } from '../api'
import { labels, listGroup, pageSize, type Node, type TableDetail } from '../objectTree'
import type { StructureDraft } from '../structure'
import type { DdlTarget } from '../work'

const props = defineProps<{
  target: DdlTarget
  group: TableDetail
  draft: StructureDraft
  editable: boolean
  search: string
}>()
const emit = defineEmits<{ indexes: [names: string[]] }>()
const { profile, db, table } = props.target
const group = props.group
const indexes = group === 'indexes'
const headings = {
  indexes: ['索引名', '类型', profile.kind === 'postgres' ? '索引定义' : '索引字段'],
  foreignKeys: ['外键名', '引用表', '关联字段'],
  constraints: ['约束名', '类型', '约束定义'],
  triggers: ['触发器名', profile.kind === 'postgres' ? '状态' : '所属表', '触发器定义'],
  partitions: ['分区名', profile.kind === 'postgres' ? '模式' : '分区方式', '分区定义'],
}[group]
const rows = ref<Node[]>([])
const visible = computed(() =>
  rows.value.filter((r) => [r.label, r.ty, r.detail].join(' ').toLowerCase().includes(props.search)),
)
const fields = computed(() => props.draft.fields.filter((f) => !f.dropped && f.name.trim()))
const loading = ref(false)
const error = ref('')
const more = ref(false)
const grid = ref<HTMLElement>()
async function load() {
  loading.value = true
  error.value = ''
  try {
    const result = await listGroup(
      profile,
      {
        db,
        schema: table.schema,
        parent: table.name,
        kind: 'group',
        label: labels[group],
        group,
      },
      rows.value.length,
    )
    more.value = result.length > pageSize
    rows.value.push(...result.slice(0, pageSize))
    if (indexes)
      emit(
        'indexes',
        rows.value.map((r) => r.label),
      )
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
}
onMounted(load)

function primary(r: Node) {
  return profile.kind === 'mysql' ? r.label === 'PRIMARY' : r.ty === 'PRIMARY'
}
function toggle(name: string) {
  const removed = props.draft.removedIndexes
  if (removed.has(name)) removed.delete(name)
  else removed.add(name)
}
async function add() {
  props.draft.indexes.push({ name: '', fields: [fields.value[0]?.id ?? -1], unique: false })
  await nextTick()
  const input = grid.value?.querySelector<HTMLInputElement>('tr.added:last-child input')
  input?.scrollIntoView({ block: 'nearest', inline: 'center' })
  input?.focus({ preventScroll: true })
}
defineExpose({ add })
</script>

<template>
  <div ref="grid" class="structure-scroll">
    <table class="details" :aria-label="labels[group] + '列表'">
      <colgroup>
        <col v-if="indexes && editable" style="width: 56px" />
        <col style="width: 26%" />
        <col style="width: 20%" />
        <col />
      </colgroup>
      <thead>
        <tr>
          <th v-if="indexes && editable" class="action">操作</th>
          <th v-for="name in headings" :key="name">{{ name }}</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="r in visible"
          :key="r.label"
          :class="{ removed: indexes && draft.removedIndexes.has(r.label) }"
        >
          <td v-if="indexes && editable" class="action">
            <button
              v-if="draft.removedIndexes.has(r.label)"
              class="icon"
              :title="'恢复索引 ' + r.label"
              @click="toggle(r.label)"
            >
              <Undo2 />
            </button>
            <button
              v-else
              class="icon danger"
              :disabled="primary(r)"
              :title="primary(r) ? '主键索引' : '删除索引 ' + r.label"
              @click="toggle(r.label)"
            >
              <Trash2 />
            </button>
          </td>
          <td>{{ r.label }}</td>
          <td>{{ r.ty || '—' }}</td>
          <td>
            <code>{{ r.detail || r.comment || '—' }}</code>
          </td>
        </tr>
        <template v-if="indexes && editable">
          <tr v-for="(idx, i) in draft.indexes" :key="i" class="added">
            <td class="action">
              <button class="icon danger" title="移除新增索引" @click="draft.indexes.splice(i, 1)">
                <Trash2 />
              </button>
            </td>
            <td><input aria-label="索引名" placeholder="索引名" v-model="idx.name" /></td>
            <td>
              <label class="remember">
                <input type="checkbox" v-model="idx.unique" />
                唯一
              </label>
            </td>
            <td>
              <div class="line columns">
                <div v-for="(id, j) in idx.fields" class="line" :key="j">
                  <select v-model="idx.fields[j]" :aria-label="'索引字段 ' + (j + 1)">
                    <option v-if="!fields.some((f) => f.id === id)" :value="id" disabled>请选择字段</option>
                    <option
                      v-for="f in fields"
                      :key="f.id"
                      :value="f.id"
                      :disabled="id !== f.id && idx.fields.includes(f.id)"
                    >
                      {{ f.name }}
                    </option>
                  </select>
                  <button
                    v-if="idx.fields.length > 1"
                    class="icon"
                    title="移除索引字段"
                    @click="idx.fields.splice(j, 1)"
                  >
                    <X />
                  </button>
                </div>
                <button
                  class="icon"
                  title="添加索引字段"
                  :disabled="idx.fields.length >= fields.length"
                  @click="idx.fields.push(-1)"
                >
                  <Plus />
                </button>
              </div>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
    <div v-if="loading" class="tree-empty" role="status">
      <LoaderCircle class="spin" />
      正在读取{{ labels[group] }}…
    </div>
    <div v-else-if="error" class="tree-empty" role="alert">
      <span class="danger">{{ error }}</span>
      <button class="link" @click="load">重试</button>
    </div>
    <div v-else-if="!visible.length && !(indexes && draft.indexes.length)" class="tree-empty">
      {{ search ? '没有匹配的' : '暂无' }}{{ labels[group] }}
    </div>
    <button v-if="more && !loading && !error" class="link more" @click="load">加载更多…</button>
  </div>
</template>

<style scoped>
.details {
  min-width: 576px;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.details .action {
  text-align: center;
}
.action button,
.more {
  margin: auto;
}
.details td {
  height: calc(var(--control) + 10px);
  white-space: pre-wrap;
}
.columns {
  flex-wrap: wrap;
}
.columns .line {
  gap: 2px;
  width: 154px;
}
.columns select {
  appearance: auto;
}
</style>
