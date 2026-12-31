<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  Info,
  KeyRound,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Table2,
  UserRound,
  X,
} from '@lucide/vue'
import type { Account } from '../types'
import {
  actions,
  editKey,
  relationType,
  supported,
  tableActions,
  type Action,
  type Edits,
  type PermissionIndex,
  type Relation,
} from '../permissions'

const props = defineProps<{
  pg: boolean
  readonly: boolean
  disabled: boolean
  index: PermissionIndex
  edits: Edits
  accounts: Account[]
  user?: Account
  object?: Relation
}>()
const emit = defineEmits<{
  toggle: [user: Account, object: Relation, action: Action]
  restore: [key: string]
  jump: [user: Account, object: Relation]
  manual: []
}>()

const term = ref('')
const onlyGranted = ref(false)
const limit = ref(100)
const folded = ref(new Set<string>())
const columns = computed(() => tableActions.filter((op) => props.pg || op !== 'TRUNCATE'))
const byObject = computed(() => !!props.object)
function clearFilters() {
  term.value = ''
  onlyGranted.value = false
}
watch(byObject, clearFilters)
const noun = computed(() => (byObject.value ? (props.pg ? '角色' : '用户') : '对象'))
const rows = computed(() => {
  const result: {
    user: Account
    object: Relation
    label: string
    key: string
    group: string
    rights?: Map<string, boolean>
    extra: string[]
  }[] = []
  const needle = term.value.trim().toLowerCase()
  function append(user: Account, object: Relation) {
    const label = byObject.value ? (user[0] || '匿名') + (props.pg ? '' : '@' + user[1]) : object.name
    if (needle && !label.toLowerCase().includes(needle)) return
    const key = editKey(user, object.name)
    const rights = props.index.rights(user, object.name)
    if (onlyGranted.value && !rights?.size && !props.edits.has(key)) return
    const group = byObject.value ? noun.value : relationType(object.type)
    const extra = rights ? [...rights.keys()].filter((op) => !columns.value.includes(op as Action)) : []
    result.push({ user, object, label, key, group, rights, extra })
  }
  if (props.object) for (const user of props.accounts) append(user, props.object)
  else if (props.user) for (const object of props.index.objects) append(props.user, object)
  return result
})
const groups = computed(() => {
  const items = byObject.value ? [noun.value] : ['表', '视图', '物化视图']
  return items
    .map((group) => {
      const all = rows.value.filter((r) => r.group === group)
      return { group, count: all.length, data: all.slice(0, limit.value) }
    })
    .filter((g) => g.count > 0)
})
const scroll = ref<HTMLElement>()
watch([term, onlyGranted, () => props.user, () => props.object], () => {
  limit.value = 100
  folded.value.clear()
  if (scroll.value) scroll.value.scrollTop = 0
})
function describe(
  label: string,
  op: Action,
  state: boolean | undefined,
  granted: boolean,
  grantable: boolean,
) {
  const status =
    state === true ? '待新增' : state === false ? '待撤销' : granted ? '已直接授权' : '未见直接授权'
  return [label, op, actions[op], status, grantable && '可转授权'].filter(Boolean).join(' · ')
}
</script>

<template>
  <section class="rights" aria-label="权限矩阵">
    <div class="line matrix-tools">
      <div class="search">
        <Search />
        <input
          v-model="term"
          :aria-label="'筛选' + noun"
          :placeholder="byObject ? '搜索' + noun : '搜索表或视图'"
          @keydown.esc.prevent="term = ''"
        />
        <button v-if="term" class="icon" title="清空筛选" @click="term = ''"><X /></button>
      </div>
      <label class="line sub">
        <input type="checkbox" v-model="onlyGranted" />
        仅看已授权
      </label>
      <span class="grow" />
      <button v-if="!readonly && !byObject" @click="emit('manual')" title="为目录外的表手动生成 SQL">
        <Plus />
        手动指定表
      </button>
    </div>
    <div ref="scroll" class="matrix-scroll">
      <table aria-label="表和视图的直接授权">
        <thead>
          <tr>
            <th scope="col">
              {{ byObject ? noun + '名称' : '对象名称' }}
              <span class="count">{{ rows.length }}</span>
            </th>
            <th v-for="op in columns" :key="op" scope="col" :title="op + ' · ' + actions[op]">
              {{ actions[op] }}
              <small>{{ op }}</small>
            </th>
            <th v-if="!readonly" class="undo" aria-label="还原该行" />
          </tr>
        </thead>
        <tbody v-for="{ group, count, data } of groups" :key="group">
          <tr v-if="!byObject" class="group">
            <th>
              <button
                :aria-expanded="!folded.has(group)"
                @click="folded.has(group) ? folded.delete(group) : folded.add(group)"
              >
                <ChevronRight v-if="folded.has(group)" />
                <ChevronDown v-else />
                {{ group }}
                <span class="count">{{ count }}</span>
              </button>
            </th>
            <td :colspan="columns.length + (readonly ? 0 : 1)" />
          </tr>
          <template v-if="!folded.has(group)">
            <tr v-for="r of data" :key="r.key" class="object" :class="{ changed: edits.has(r.key) }">
              <th scope="row">
                <button
                  :class="{ granted: r.rights?.size }"
                  :title="r.label + (byObject ? ' · 查看该账号的权限' : ' · 查看该对象的授权用户')"
                  @click="emit('jump', r.user, r.object)"
                >
                  <UserRound v-if="byObject" class="sub" />
                  <Table2 v-else-if="group === '表'" class="green" />
                  <Eye v-else class="violet" />
                  <span class="name">{{ r.label }}</span>
                  <small
                    v-if="r.extra.length"
                    :title="'其他直接授权 · ' + r.extra.join(', ')"
                    class="extra"
                  >
                    +{{ r.extra.length }}
                  </small>
                </button>
              </th>
              <td v-for="op of columns" :key="op">
                <label
                  v-if="supported(r.object.type, op) || r.rights?.has(op)"
                  class="right-cell"
                  :class="{
                    add: edits.get(r.key)?.changes.get(op) === true,
                    remove: edits.get(r.key)?.changes.get(op) === false,
                  }"
                  :title="
                    describe(
                      r.label,
                      op,
                      edits.get(r.key)?.changes.get(op),
                      !!r.rights?.has(op),
                      !!r.rights?.get(op),
                    )
                  "
                >
                  <input
                    type="checkbox"
                    :disabled="readonly || disabled || !supported(r.object.type, op)"
                    :aria-label="r.label + ' ' + op"
                    :checked="edits.get(r.key)?.changes.get(op) ?? !!r.rights?.has(op)"
                    @change="emit('toggle', r.user, r.object, op)"
                  />
                  <span class="mark">
                    <Plus v-if="edits.get(r.key)?.changes.get(op) === true" />
                    <Minus v-else-if="edits.get(r.key)?.changes.get(op) === false" />
                    <Check v-else-if="r.rights?.has(op)" />
                  </span>
                  <KeyRound v-if="r.rights?.get(op)" class="can-grant amber" aria-label="可转授权" />
                </label>
                <span v-else class="muted" title="此类型不提供该项编辑">—</span>
              </td>
              <td v-if="!readonly" class="undo">
                <button
                  v-if="edits.has(r.key)"
                  class="icon"
                  :title="'还原 ' + r.label"
                  @click="emit('restore', r.key)"
                >
                  <RotateCcw />
                </button>
              </td>
            </tr>
            <tr v-if="data.length < count">
              <td :colspan="columns.length + (readonly ? 1 : 2)">
                <button class="link" @click="limit += 100">加载更多{{ group }}…</button>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <div v-if="!rows.length" class="center sub">
        {{ term ? '没有匹配的' + noun : onlyGranted ? '没有可见的直接授权' : '没有可见的' + noun }}
        <button v-if="term || onlyGranted" class="link" @click="clearFilters">清空筛选</button>
      </div>
    </div>
    <div class="line matrix-note sub">
      <Info />
      <span>
        {{
          pg
            ? '仅显示表级直接授权。实际权限还可能来自角色继承、PUBLIC 或所有权。'
            : '仅显示表级直接授权。实际权限还可能来自全局、数据库或角色。'
        }}
      </span>
      <span class="grow" />
      <span class="line">
        <KeyRound class="amber" />
        可转授权
      </span>
    </div>
  </section>
</template>

<style scoped>
.rights {
  display: flex;
  min-height: 175px;
  flex: 1;
  flex-direction: column;
  gap: 9px;
  container-type: inline-size;
}
.matrix-tools {
  gap: 14px;
  font-size: 12px;
}
.search {
  margin: 0;
  flex: 0 1 215px;
  min-width: 82px;
}
.search .icon {
  width: 16px;
}
.matrix-tools label {
  white-space: nowrap;
  cursor: pointer;
}
.matrix-tools input[type='checkbox'] {
  appearance: auto;
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--blue);
  cursor: pointer;
}
.rights svg {
  width: 14px;
  height: 14px;
}
.matrix-scroll {
  overflow: auto;
  min-height: 0;
  flex: 1;
  border: 1px solid var(--line);
  border-radius: 7px;
  isolation: isolate;
  scroll-padding: 46px 0 0 155px;
}
table {
  width: 100%;
  table-layout: fixed;
  min-width: 610px;
  font-size: 12px;
}
th,
td {
  padding: 0;
  border-bottom: 1px solid var(--line);
  text-align: center;
  font-weight: 400;
  height: 34px;
}
th:first-child {
  text-align: left;
  width: 29%;
  border-right: 1px solid var(--line);
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--surface);
}
thead th,
thead th:first-child {
  background: var(--chrome);
  position: sticky;
  top: 0;
  z-index: 2;
  height: 46px;
  font-weight: 550;
  line-height: 1.35;
}
thead th:first-child {
  padding: 0 12px;
  z-index: 3;
}
thead small {
  display: block;
  font: 10px/1.5 var(--mono);
  margin-top: 1px;
}
.count {
  margin-left: 7px;
  color: var(--sub);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.group td,
.group th:first-child {
  height: 28px;
  background: var(--strip);
}
.group button {
  height: 28px;
  width: 100%;
  justify-content: flex-start;
  font-weight: 550;
  padding-left: 10px;
}
.group .count {
  margin-left: 2px;
}
.object th button {
  width: 100%;
  justify-content: flex-start;
  gap: 7px;
  height: 33px;
  padding-inline: 13px;
  color: var(--sub);
}
.object th .granted {
  font-weight: 550;
  color: var(--fg);
}
.extra {
  margin-left: auto;
  color: var(--blue);
  cursor: help;
}
.object th button:hover {
  color: var(--blue);
}
.object:hover td,
.object:hover th:first-child {
  background: var(--stripe);
}
.object.changed th:first-child {
  box-shadow: inset 3px 0 var(--blue);
}
.undo {
  width: 28px;
}
.undo button {
  color: var(--sub);
}
.right-cell {
  display: grid;
  place-items: center;
  position: relative;
  height: 100%;
  cursor: pointer;
}
.right-cell input {
  position: absolute;
  inset: 0;
  margin: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
}
.right-cell input:enabled {
  cursor: pointer;
}
.right-cell:hover:has(input:enabled) {
  background: var(--hover);
}
.mark {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border: 1px solid var(--strong);
  border-radius: 4px;
  pointer-events: none;
}
.right-cell svg {
  pointer-events: none;
}
.mark svg {
  width: 12px;
  height: 12px;
  stroke-width: 3;
}
input:checked + .mark {
  color: var(--surface);
  background: var(--blue);
  border-color: var(--blue);
}
input:focus-visible + .mark {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}
.right-cell.add {
  --tone: var(--green);
}
.right-cell.remove {
  --tone: var(--red);
}
.right-cell:is(.add, .remove) {
  background: color-mix(in srgb, var(--tone) 8%, transparent);
}
.right-cell:is(.add, .remove) .mark {
  color: var(--surface);
  background: var(--tone);
  border-color: var(--tone);
}
.right-cell .can-grant {
  position: absolute;
  left: calc(50% + 11px);
  width: 11px;
  height: 11px;
}
.matrix-note {
  font-size: 11px;
}
.matrix-note .line {
  white-space: nowrap;
}
.center {
  padding: 25px 4px;
  font-size: 12px;
}
@container (max-width:660px) {
  table {
    min-width: 478px;
  }
  thead small {
    display: none;
  }
  thead th,
  thead th:first-child {
    height: 32px;
  }
  th:first-child {
    width: 138px;
  }
  .matrix-tools {
    gap: 6px;
  }
  .matrix-tools .icon {
    width: 16px;
  }
  .object th button {
    padding-inline: 7px;
  }
  .right-cell .can-grant {
    left: calc(50% + 7px);
    top: 2px;
  }
}
@container (max-width:478px) {
  .matrix-note .line {
    display: none;
  }
  .group button {
    padding-left: 4px;
  }
  .object th button {
    gap: 4px;
  }
}
</style>
