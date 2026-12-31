<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import {
  ChevronDown,
  Database,
  Eye,
  Folder,
  Info,
  LoaderCircle,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  Table2,
  UserRound,
  Users,
  X,
} from '@lucide/vue'
import type { Account, Tab } from '../types'
import {
  activate,
  closeTabs,
  notify,
  profileFor,
  recordQuery,
  recover,
  refreshObjectTabs,
  uid,
  w,
} from '../work'
import { hasProduction, isProduction } from '../connections'
import { locked } from '../grants'
import {
  pendingEdits,
  permissionIndex,
  permissionPlan,
  relationType,
  supported,
  toggleRight,
  type AccessChange,
  type AccessRow,
  type AccessSources,
  type Action,
  type Edits,
  type Relation,
} from '../permissions'
import { message, run } from '../api'
import Engine from './Engine.vue'
import GrantList from './GrantList.vue'
import AccessEditor from './AccessEditor.vue'
import PermissionMatrix from './PermissionMatrix.vue'
import PermissionPreview from './PermissionPreview.vue'

const props = defineProps<{ tab: Tab }>()
const t = props.tab
const profile = computed(() => profileFor(t.id))
const online = computed(() => w.online.has(t.id))
const pg = computed(() => profile.value?.kind === 'postgres')
const noun = computed(() => (pg.value ? '角色' : '用户'))
const scope = computed(() => (pg.value ? t.schema || 'public' : t.db))
const users = shallowRef<Account[]>([])
const selected = shallowRef<Account>()
const schemas = shallowRef<string[]>([])
const snapshot = shallowRef<{ rows: AccessRow[]; sources?: AccessSources }>({ rows: [] })
const directOnly = ref(false)
const index = computed(() =>
  permissionIndex(snapshot.value.rows, pg.value, directOnly.value ? undefined : snapshot.value.sources),
)
const objectName = ref('')
const object = computed(() => index.value.objects.find((item) => item.name === objectName.value))
const partial = ref(false)
const loading = ref(false)
const error = ref('')
const reading = ref(false)
const issue = ref('')
const byObject = ref(false)
const page = ref<'matrix' | 'grants' | 'manual' | 'create' | 'login'>('matrix')
const filter = ref('')
const limit = ref(100)
const list = ref<HTMLElement>()
const edits = ref<Edits>(new Map())
const confirmation = shallowRef<AccessChange>()
const applyError = ref('')
const plan = computed(() =>
  permissionPlan(edits.value.values(), pg.value ? 'postgres' : 'mysql', scope.value),
)
const editable = computed(() => online.value && !!profile.value && !profile.value.readOnly)
const frozen = computed(() => t.busy || !!confirmation.value)
const busy = computed(() => loading.value || reading.value || frozen.value || w.busy.has(t.id))
const entryType = computed(() => (byObject.value ? '对象' : noun.value))
function label([name, host]: Account) {
  return (name || '匿名') + (pg.value ? '' : '@' + host)
}
type Entry = { label: string; user?: Account; relation?: Relation; count: number; current: boolean }
const entries = computed<Entry[]>(() =>
  byObject.value
    ? index.value.objects.map((r) => ({
        label: r.name,
        relation: r,
        count: index.value.objectCount(r.name),
        current: object.value === r,
      }))
    : users.value.map((user) => ({
        user,
        label: label(user),
        count: index.value.accountCount(user),
        current: selected.value === user,
      })),
)
const visible = computed(() => {
  const term = filter.value.trim().toLowerCase()
  return term ? entries.value.filter((e) => e.label.toLowerCase().includes(term)) : entries.value
})
const shown = computed(() => {
  const items = visible.value.slice(0, limit.value)
  const current = visible.value.find((e) => e.current)
  if (current && !items.includes(current)) items.unshift(current)
  return items
})
const selection = computed({
  get: () => (page.value === 'create' ? -1 : shown.value.findIndex((e) => e.current)),
  set: (i: number) => pick(shown.value[i]),
})
function pick(e: Entry) {
  if (e.user) selected.value = e.user
  if (e.relation) objectName.value = e.relation.name
  if (page.value !== 'grants') page.value = 'matrix'
}
function createAccount() {
  byObject.value = false
  filter.value = ''
  page.value = 'create'
}
async function changeView(objects: boolean) {
  byObject.value = objects
  page.value = 'matrix'
  filter.value = ''
  limit.value = 100
  await nextTick()
  list.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
}
function jump(user: Account, relation: Relation) {
  selected.value = user
  objectName.value = relation.name
  void changeView(!byObject.value)
}
function switchScope(e: Event, schema = false) {
  if (t.dirty || frozen.value) return
  reset()
  const next = (e.target as HTMLSelectElement).value
  if (schema) t.schema = next
  else {
    t.db = next
    if (pg.value) t.schema = (t.db === profile.value?.database && profile.value.schema) || 'public'
  }
  activate(t)
}
function toggle(user: Account, relation: Relation, op: Action) {
  if (!editable.value || busy.value || issue.value || !supported(relation.type, op)) return
  const right = index.value.rights(user, relation.name)?.get(op)
  if (right?.via.length) return
  objectName.value = relation.name
  selected.value = user
  toggleRight(edits.value, user, relation.name, op, !!right?.direct)
}
function reset() {
  confirmation.value = undefined
  edits.value.clear()
  applyError.value = ''
  t.confirmClose = false
}

async function apply(change?: AccessChange) {
  const matrix = page.value === 'matrix'
  if (!editable.value || busy.value || error.value || (matrix && issue.value)) return
  const command = change ?? { sql: plan.value.sql, schema: pg.value ? scope.value : undefined }
  if (!command.sql) return
  applyError.value = ''
  t.confirmClose = false
  if (hasProduction(profile.value)) {
    confirmation.value = command
    return
  }
  await execute(command)
}

async function execute(command: AccessChange) {
  const production = hasProduction(profile.value)
  if (production && command !== confirmation.value) return
  confirmation.value = undefined
  if (!editable.value || busy.value) return
  const { id, db } = t
  const { sql, schema, created } = command
  const mode = page.value
  const total = plan.value.added + plan.value.removed
  const start = performance.now()
  t.busy = true
  let failure = ''
  try {
    // Send the exact preview as one script, independent of any query tab's transaction.
    await run(id, db, { action: 'query', task: uid(), sql, schema, confirmed: true, production })
  } catch (e) {
    failure = message(e) || '数据库未返回错误详情'
    applyError.value = failure
  } finally {
    t.busy = false
    recordQuery({ id, db, schema }, sql, Math.round(performance.now() - start), failure)
  }
  if (failure) {
    // Some statements may have committed. Reload before offering a retry.
    if (mode === 'matrix') t.refresh++
    return
  }
  if (mode === 'matrix') reset()
  if (created) {
    selected.value = created
    filter.value = ''
  }
  if (mode === 'manual' && schema && !t.dirty && schema !== t.schema) {
    t.schema = schema
    if (w.current === t.key) activate(t)
  }
  page.value = 'matrix'
  refreshObjectTabs(id, db, sql)
  // Other pending matrix edits suppress the normal refresh after a form action.
  if (t.dirty) t.refresh++
  notify(
    created
      ? '已创建' + noun.value + ' ' + label(created)
      : mode === 'login'
        ? '已更新登录状态'
        : '已应用 ' + (mode === 'matrix' ? total : 1) + ' 项权限变更',
  )
}
function discard() {
  reset()
  t.dirty = false
  void closeTabs([t])
}
watch(
  plan,
  () => {
    t.dirty = !!plan.value.sql
    t.confirmClose = false
  },
  { flush: 'sync' },
)
watch([page, scope, online, profile], () => {
  confirmation.value = undefined
  applyError.value = ''
})
watch(
  [() => t.refresh, () => t.confirmClose],
  () => {
    confirmation.value = undefined
  },
  { flush: 'sync' },
)
watch(filter, () => (limit.value = 100))
watch(profile, (p) => {
  if (!p || p.hideUsers) void closeTabs([t])
})
watch(
  [online, () => t.refresh],
  async ([connected], _, cleanup) => {
    if (!connected) {
      users.value = []
      return
    }
    let stale = false
    cleanup(() => (stale = true))
    loading.value = true
    error.value = ''
    try {
      const result = await run<{ accounts: Account[]; partial?: boolean }>(t.id, '', { action: 'accounts' })
      if (stale) return
      users.value = result.accounts
      partial.value = !!result.partial
      selected.value =
        users.value.find(([name, host]) => name === selected.value?.[0] && host === selected.value?.[1]) ||
        users.value[0]
    } catch (e) {
      if (!stale) error.value = message(e)
    } finally {
      if (!stale) loading.value = false
    }
  },
  { immediate: true },
)

watch(
  [online, () => t.db, () => t.refresh],
  async ([connected, db], _, cleanup) => {
    schemas.value = []
    if (!connected || !db || !pg.value) return
    let stale = false
    cleanup(() => (stale = true))
    try {
      const rows = await run<string[][]>(t.id, db, { action: 'schemas' })
      if (stale) return
      schemas.value = rows.map(([name]) => name)
      if (!t.dirty && schemas.value.length && !schemas.value.includes(scope.value)) {
        reset()
        t.schema = schemas.value[0]
        if (w.current === t.key) activate(t)
      }
    } catch {
      // A user can still inspect the current schema without a list of other schemas.
    }
  },
  { immediate: true },
)
watch(
  [online, () => t.db, scope, () => t.refresh],
  async ([connected, db, schema], prior, cleanup) => {
    if (!t.dirty) reset()
    const changedScope = db !== prior[1] || schema !== prior[2]
    if (changedScope) objectName.value = ''
    if (changedScope || !connected) snapshot.value = { rows: [] }
    issue.value = ''
    reading.value = false
    if (!connected || !db || !schema) return
    let stale = false
    cleanup(() => (stale = true))
    reading.value = true
    try {
      const [rows, sources] = await Promise.all([
        run<AccessRow[]>(t.id, db, { action: 'accessMatrix', schema }),
        pg.value
          ? undefined
          : run<AccessSources>(t.id, db, { action: 'accessSources', schema }).catch(() => ({
              warning: '无法读取全局、数据库或角色授权，当前仅显示表级直接授权。',
            })),
      ])
      if (stale) return
      snapshot.value = { rows, sources }
      if (edits.value.size) {
        const before = plan.value.added + plan.value.removed
        edits.value = pendingEdits(edits.value, index.value)
        const left = plan.value.added + plan.value.removed
        if (applyError.value && before > left) {
          applyError.value += '。重新核对后，' + (before - left) + ' 项已生效，剩余 ' + left + ' 项。'
        }
      }
      if (!object.value) objectName.value = index.value.objects[0]?.name || ''
    } catch (e) {
      if (!stale) issue.value = message(e)
    } finally {
      if (!stale) reading.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <section class="access" aria-label="用户与权限">
    <div v-if="profile" class="bar access-bar" :inert="frozen">
      <Engine :kind="profile.kind" />
      <strong class="name" :title="profile.name">{{ profile.name }}</strong>
      <span class="muted">/</span>
      <div class="picker" :title="t.dirty ? '请先应用或重置变更' : t.db">
        <Database class="sub" />
        <span class="name">{{ t.db || '选择数据库' }}</span>
        <ChevronDown class="sub" />
        <select
          aria-label="查看授权的数据库"
          :value="t.db"
          :disabled="!online || t.dirty || frozen"
          @change="switchScope($event)"
        >
          <option v-if="!w.databases[t.id]?.includes(t.db)" :value="t.db">
            {{ t.db || '选择数据库' }}
          </option>
          <option v-for="db in w.databases[t.id]" :key="db">{{ db }}</option>
        </select>
      </div>
      <div v-if="pg" class="picker" :title="t.dirty ? '请先应用或重置变更' : scope">
        <Folder class="sub" />
        <span class="name">{{ scope }}</span>
        <ChevronDown class="sub" />
        <select
          aria-label="选择授权模式"
          :value="scope"
          :disabled="!online || t.dirty || frozen"
          @change="switchScope($event, true)"
        >
          <option v-if="!schemas.includes(scope)">{{ scope }}</option>
          <option v-for="s in schemas" :key="s">{{ s }}</option>
        </select>
      </div>
      <span v-if="isProduction(profile, t.db)" class="env-tag">生产</span>
      <span v-if="profile.readOnly" class="line sub">
        <LockKeyhole />
        只读连接
      </span>
      <span class="grow" />
      <button
        :title="t.dirty ? '请先应用或重置变更' : '刷新用户与权限 (F5)'"
        aria-label="刷新用户与权限"
        :disabled="t.dirty || busy || !online"
        @click="t.refresh++"
      >
        <RefreshCw :class="{ spin: busy }" />
        <span>刷新</span>
      </button>
      <button
        v-if="!profile.readOnly"
        class="btn"
        :disabled="!online || loading || frozen || !!error || page === 'create'"
        @click="createAccount"
      >
        <Plus />
        新建{{ noun }}
      </button>
    </div>
    <div v-if="t.confirmClose" class="line closing" role="alert">
      <span class="grow">放弃尚未应用的权限变更？</span>
      <button class="btn" @click="t.confirmClose = false">取消</button>
      <button class="btn destructive" @click="discard">丢弃并关闭</button>
    </div>
    <div v-if="!online" class="center sub">
      连接已断开
      <button v-if="profile" class="link" :disabled="w.busy.has(t.id)" @click="recover(profile)">
        重新连接
      </button>
    </div>
    <div v-else-if="loading && !users.length" class="center sub" role="status">
      <LoaderCircle class="spin" />
      正在读取{{ noun }}…
    </div>
    <div v-else-if="error" class="center danger" role="alert">
      {{ error }}
      <button class="link" @click="t.refresh++">重试</button>
    </div>
    <template v-else-if="profile">
      <div v-if="partial" class="line partial sub">
        <Info />
        无法读取完整账号列表，当前仅展示登录账号。
      </div>
      <div class="account-grid" :inert="frozen">
        <div class="members">
          <nav class="segments" aria-label="权限视角">
            <button :aria-pressed="!byObject" :class="{ on: !byObject }" @click="changeView(false)">
              <Users />
              按用户
            </button>
            <button :aria-pressed="byObject" :class="{ on: byObject }" @click="changeView(true)">
              <Table2 />
              按对象
            </button>
          </nav>
          <div class="search">
            <Search />
            <input
              v-model="filter"
              :aria-label="byObject ? '搜索对象' : '搜索用户'"
              :placeholder="byObject ? '搜索表或视图' : pg ? '搜索角色' : '搜索用户或主机'"
              @keydown.esc.prevent="filter = ''"
            />
            <button v-if="filter" class="icon" title="清空搜索" @click="filter = ''"><X /></button>
          </div>
          <div class="line list-title sub">
            {{ entryType }}列表
            <span>{{ filter ? visible.length + ' / ' : '' }}{{ entries.length }}</span>
            <span class="grow" />
            <small>已授权{{ byObject ? noun : '对象' }}</small>
          </div>
          <div v-if="!visible.length" class="empty sub">
            {{
              reading && byObject ? '正在读取…' : (entries.length ? '没有匹配的' : '没有可见的') + entryType
            }}
          </div>
          <template v-else>
            <div class="member-list" :key="filter + byObject" ref="list">
              <button
                v-for="e of shown"
                :key="e.user ? JSON.stringify(e.user) : e.label"
                :aria-pressed="page !== 'create' && e.current"
                :title="[e.label, e.user ? e.user[2] : relationType(e.relation!.type)].join(' · ')"
                @click="pick(e)"
              >
                <template v-if="e.user">
                  <LockKeyhole v-if="locked(e.user)" class="sub" />
                  <UserRound v-else />
                </template>
                <Table2 v-else-if="e.relation?.type === 'BASE TABLE'" class="green" />
                <Eye v-else class="violet" />
                <span class="name" :class="{ has: e.count }">{{ e.label }}</span>
                <small :class="{ muted: !e.count }">{{ issue || reading ? '—' : e.count }}</small>
              </button>
            </div>
            <select
              :aria-label="byObject ? '选择对象' : '选择账号'"
              class="compact-list"
              v-model="selection"
            >
              <option disabled :value="-1">选择{{ entryType }}</option>
              <option v-for="(e, i) in shown" :key="i" :value="i">{{ e.label }}</option>
            </select>
            <button v-if="visible.length > shown.length" class="link" @click="limit += 100">
              加载更多{{ entryType }}…
            </button>
          </template>
        </div>
        <div v-if="byObject && (issue || (reading && !object))" class="center sub">
          <template v-if="reading">
            <LoaderCircle class="spin" />
            正在读取对象…
          </template>
          <template v-else>
            {{ issue }}
            <button class="link" @click="t.refresh++">重试</button>
          </template>
        </div>
        <div v-else-if="page !== 'create' && selection < 0" class="center sub">
          {{ !entries.length ? '没有可见的' : visible.length ? '请选择' : '没有匹配的' }}{{ entryType }}
        </div>
        <div v-else class="access-details">
          <div v-if="page !== 'create'" class="line identity">
            <template v-if="byObject && object">
              <Table2 v-if="object.type === 'BASE TABLE'" class="green" />
              <Eye v-else class="violet" />
              <strong class="name" :title="object.name">{{ object.name }}</strong>
              <span class="tag">{{ relationType(object.type) }}</span>
              <span class="sub">{{ index.objectCount(object.name) }} 个已授权{{ noun }}</span>
            </template>
            <template v-else-if="selected">
              <UserRound class="blue" />
              <strong class="name" :title="label(selected)">{{ label(selected) }}</strong>
              <span
                v-for="attr in selected[2].split(' · ')"
                :key="attr"
                class="tag"
                :class="{
                  green: ['可登录', '正常'].includes(attr),
                  amber: ['不可登录', '已锁定'].includes(attr),
                }"
              >
                {{ attr }}
              </span>
              <span class="grow" />
              <button
                v-if="editable"
                class="sub"
                :class="{ on: page === 'login' }"
                @click="page = page === 'login' ? 'matrix' : 'login'"
              >
                <LockKeyhole />
                登录状态
              </button>
            </template>
          </div>
          <nav v-if="!byObject && page !== 'create'" class="line sections" aria-label="账号权限分类">
            <button :aria-pressed="page === 'matrix'" @click="page = 'matrix'">对象权限</button>
            <button :aria-pressed="page === 'grants'" @click="page = 'grants'">授权明细</button>
          </nav>
          <template v-if="page === 'matrix'">
            <div v-if="reading && !index.objects.length" class="center sub" role="status">
              <LoaderCircle class="spin" />
              正在读取权限…
            </div>
            <div v-else-if="issue" role="alert" class="center danger">
              {{ issue }}
              <button class="link" @click="t.refresh++">重试</button>
              <button v-if="editable" class="link" @click="page = 'manual'">手动指定表</button>
            </div>
            <div v-else-if="!t.db" class="center sub">请先选择数据库</div>
            <PermissionMatrix
              v-else
              v-model:direct-only="directOnly"
              :warning="snapshot.sources?.warning"
              :pg
              :readonly="!!profile.readOnly"
              :disabled="busy"
              :index
              :accounts="users"
              :user="byObject ? undefined : selected"
              :object="byObject ? object : undefined"
              :edits
              @toggle="toggle"
              @restore="edits.delete($event)"
              @jump="jump"
              @manual="page = 'manual'"
            />
          </template>
          <GrantList
            v-else-if="page === 'grants' && selected"
            :id="t.id"
            :db="t.db"
            :pg
            :account="selected"
          />
          <AccessEditor
            v-else-if="editable && page !== 'grants'"
            :tab="t"
            :mode="page"
            :key="page + JSON.stringify(selected)"
            :account="selected"
            :disabled="busy"
            @apply="apply($event)"
            @cancel="page = 'matrix'"
          />
        </div>
      </div>
      <div v-if="applyError" class="line closing danger apply-error" role="alert">
        <span class="grow">应用变更出错。{{ applyError }}</span>
        <button class="icon" title="关闭错误提示" @click="applyError = ''"><X /></button>
      </div>
      <div v-if="confirmation" class="line closing" role="alert">
        <span class="grow">
          此连接包含生产库，确认在 {{ profile.name }}{{ t.db ? ' / ' + t.db : '' }} 上应用预览中的变更？
        </span>
        <button class="btn" @click="confirmation = undefined">取消</button>
        <button class="btn destructive" @click="execute(confirmation)">确认生产操作</button>
      </div>
      <PermissionPreview
        v-if="editable && page === 'matrix'"
        :pg
        :plan
        :disabled="busy || !!issue"
        :applying="t.busy"
        @reset="reset"
        @apply="apply()"
      />
    </template>
  </section>
</template>
<style scoped>
.access,
.members,
.access-details {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.access {
  container-type: inline-size;
  flex: 1;
  overflow-wrap: anywhere;
}
.access-bar {
  height: 42px;
  gap: 7px;
}
.access-bar .btn,
.closing .btn {
  min-height: 27px;
  padding: 4px 9px;
  font-size: 12px;
}
.access svg {
  width: 15px;
  height: 15px;
}
.closing,
.partial {
  border-bottom: 1px solid var(--line);
  padding: 7px 12px;
  font-size: 12px;
}
.closing {
  background: color-mix(in srgb, var(--amber) 8%, var(--surface));
}
.apply-error {
  background: color-mix(in srgb, var(--red) 6%, var(--surface));
  max-height: 100px;
  overflow: auto;
  user-select: text;
  -webkit-user-select: text;
}
.account-grid {
  display: grid;
  flex: 1;
  min-height: 0;
  grid-template-columns: clamp(195px, 22%, 250px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
}
.members {
  background: var(--chrome);
  border-right: 1px solid var(--line);
  padding: 12px 8px 0;
  gap: 9px;
}
.segments {
  margin: 0 2px;
}
.segments button {
  height: 26px;
  font-weight: 500;
  color: var(--sub);
}
.segments .on {
  color: var(--fg);
}
.list-title {
  margin: 3px 7px 0;
  font-size: 11px;
}
.search {
  margin: 0 2px;
  background: var(--surface);
}
.search .icon {
  width: 16px;
}
.empty {
  padding: 6px;
  font-size: 12px;
}
.member-list {
  overflow: auto;
  padding-bottom: 8px;
}
.members > .link {
  grid-column: 1/-1;
  margin-bottom: 6px;
}
.member-list button {
  justify-content: flex-start;
  width: 100%;
  padding: 8px;
  gap: 7px;
  color: var(--sub);
}
.member-list .name {
  margin-right: auto;
}
.member-list .has {
  color: var(--fg);
  font-weight: 550;
}
.member-list small {
  font-variant-numeric: tabular-nums;
}
.member-list button[aria-pressed='true'] {
  background: var(--select);
}
.member-list button[aria-pressed='true'],
.member-list button[aria-pressed='true'] :is(.name, small, svg) {
  color: var(--blue);
  font-weight: 600;
}
.compact-list {
  display: none;
}
.access-details {
  padding: 14px 16px 10px;
  overflow: auto;
  gap: 11px;
}
.identity {
  gap: 8px;
  flex-wrap: wrap;
  flex: none;
  font-size: 12px;
}
.identity > svg {
  width: 18px;
  height: 18px;
}
.identity strong {
  font-size: 16px;
  user-select: text;
  -webkit-user-select: text;
  max-width: 85%;
}
.identity .tag {
  font-size: 11px;
  font-weight: 500;
}
.sections {
  border-bottom: 1px solid var(--line);
  gap: 19px;
  font-size: 12px;
}
.sections button {
  color: var(--sub);
  border-radius: 0;
  padding: 4px 0 8px;
  font-weight: 500;
  border-bottom: 2px solid transparent;
}
.sections button[aria-pressed='true'] {
  border-color: var(--blue);
  color: var(--blue);
  font-weight: 600;
}
.sections button:hover {
  background: transparent;
  color: var(--blue);
}
@container (max-width:835px) {
  .access-details {
    padding: 10px;
    gap: 8px;
  }
  .access-bar {
    gap: 4px;
  }
}
@container (max-width:740px) {
  .access-details {
    padding: 8px 10px;
    gap: 5px;
  }
  .sections button {
    padding-block: 2px 5px;
  }
  .account-grid {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .members {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr);
    align-items: center;
    padding: 7px;
    gap: 5px;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
  .member-list,
  .list-title {
    display: none;
  }
  .compact-list {
    display: block;
    appearance: auto;
    height: 28px;
    font-size: 12px;
  }
  .segments {
    padding: 2px;
  }
  .segments button {
    height: 24px;
  }
  .identity strong {
    font-size: 14px;
  }
  .access-bar .picker {
    max-width: 25%;
  }
}
@container (max-width:525px) {
  .access-bar {
    gap: 2px;
    padding: 0 5px;
  }
  .access-bar .picker {
    min-width: 62px;
    padding-inline: 2px;
    gap: 2px;
    max-width: 22%;
  }
  .access-bar button span,
  .access-bar .picker > svg:first-child,
  .segments svg {
    display: none;
  }
  .access-bar .btn {
    padding-inline: 5px;
  }
  .access-details {
    padding: 8px;
    gap: 6px;
  }
  .identity {
    gap: 4px;
  }
  .sections button {
    padding-block: 2px 5px;
  }
  .segments button {
    padding-inline: 5px;
  }
  .members {
    grid-template-columns: auto minmax(0, 0.86fr) minmax(0, 1.14fr);
  }
  .search {
    gap: 3px;
  }
}
</style>
