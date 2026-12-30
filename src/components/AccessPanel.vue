<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RefreshCw, UserRound, LoaderCircle, Copy } from '@lucide/vue'
import Modal from './Modal.vue'
import type { Profile } from '../types'
import { defaultDatabase, w, copy, newQuery } from '../work'
import { quoted } from '../connections'
import { message, run } from '../api'
const props = defineProps<{ profile: Profile }>()
const emit = defineEmits<{ close: [] }>()
const p = props.profile
const pg = p.kind === 'postgres'
const q = (s: string) => quoted(p.kind, s)
const principal = (name: string, host: string) => (pg ? q(name) : q(name) + '@' + q(host))
type Account = [string, string, string]
const db = ref(w.chosen === p.id && w.db ? w.db : defaultDatabase(p))
const schema = ref((w.chosen === p.id && w.schema) || p.schema || 'public'),
  table = ref(''),
  privilege = ref('SELECT')
const users = ref<Account[]>([]),
  selected = ref<Account>()
const filter = ref(''),
  partial = ref(false),
  error = ref(''),
  loading = ref(false)
const grants = ref(''),
  issue = ref(''),
  reading = ref(false)
const visible = computed(() =>
  users.value.filter(([name, host]) =>
    (name + '@' + host).toLowerCase().includes(filter.value.toLowerCase()),
  ),
)
const mode = ref<'grants' | 'create' | 'access'>('grants')
const name = ref(''),
  host = ref('localhost'),
  enable = ref(false)
const current = computed(() => (selected.value ? principal(selected.value[0], selected.value[1]) : ''))
function selectAccount(account: Account) {
  selected.value = account
  mode.value = 'grants'
}
async function refresh() {
  loading.value = true
  error.value = ''
  try {
    const result = await run<{ accounts: Account[]; partial?: boolean }>(p.id, '', { action: 'accounts' })
    users.value = result.accounts
    partial.value = !!result.partial
    selected.value =
      users.value.find((u) => u[0] === selected.value?.[0] && u[1] === selected.value?.[1]) ||
      users.value[0]
  } catch (e) {
    error.value = message(e)
  } finally {
    loading.value = false
  }
}
onMounted(refresh)
watch([selected, db], async ([u, d], _, cleanup) => {
  grants.value = issue.value = ''
  if (!u) return
  let stale = false
  cleanup(() => (stale = true))
  reading.value = true
  try {
    const rows = await run<string[][]>(p.id, d, { action: 'grants', name: u[0], host: u[1] })
    if (!stale) grants.value = rows.map((r) => r[0]).join('\n')
  } catch (e) {
    if (!stale) issue.value = message(e)
  } finally {
    if (!stale) reading.value = false
  }
})
function draft(revoke = false) {
  if (p.readOnly || !w.online.has(p.id)) return
  let sql = ''
  if (mode.value === 'create') {
    if (!name.value.trim() || (!pg && !host.value.trim())) return
    const account = principal(name.value, host.value)
    sql = pg ? 'CREATE ROLE ' + account + ' NOLOGIN;' : 'CREATE USER ' + account + ' ACCOUNT LOCK;'
  } else if (mode.value === 'access') {
    if (!current.value) return
    sql = pg
      ? 'ALTER ROLE ' + current.value + (enable.value ? ' LOGIN;' : ' NOLOGIN;')
      : 'ALTER USER ' + current.value + (enable.value ? ' ACCOUNT UNLOCK;' : ' ACCOUNT LOCK;')
  } else {
    if (!current.value || !db.value || !table.value.trim() || (pg && !schema.value.trim())) return
    const path = (pg ? 'TABLE ' : '') + q(pg ? schema.value : db.value) + '.' + q(table.value)
    sql =
      (revoke ? 'REVOKE ' : 'GRANT ') +
      privilege.value +
      ' ON ' +
      path +
      (revoke ? ' FROM ' : ' TO ') +
      current.value +
      ';'
  }
  newQuery(sql, p.id, db.value, pg && mode.value === 'grants' ? schema.value : '', '权限变更')
  emit('close')
}
</script>
<template>
  <Modal title="用户与权限" :width="780" @close="emit('close')">
    <div class="object-panel">
      <div class="line">
        <strong class="name">{{ p.name }}</strong>
        <span class="grow" />
        <span v-if="p.readOnly" class="sub">只读连接</span>
        <select aria-label="查看授权的数据库" v-model="db" style="max-width: 220px">
          <option v-for="v in w.databases[p.id]" :key="v">{{ v }}</option>
        </select>
        <button class="icon" @click="refresh" title="刷新用户" :disabled="loading">
          <RefreshCw :class="{ spin: loading }" />
        </button>
      </div>
      <p v-if="error" class="danger">{{ error }}</p>
      <p v-if="partial" class="sub">无法读取完整账号列表，当前仅展示登录账号。</p>
      <div class="account-grid">
        <div class="members">
          <input v-model="filter" aria-label="搜索用户" placeholder="搜索用户或角色…" />
          <div class="member-list">
            <button
              v-for="u of visible"
              :key="JSON.stringify(u)"
              :class="{ on: selected === u }"
              @click="selectAccount(u)"
            >
              <UserRound />
              <span class="name">{{ u[0] || '匿名' }}{{ pg ? '' : '@' + u[1] }}</span>
            </button>
          </div>
        </div>
        <div class="access-details">
          <template v-if="selected">
            <strong>{{ current }}</strong>
            <div class="sub">{{ selected[2] }}</div>
            <div class="line">
              <b>直接授权</b>
              <LoaderCircle v-if="reading" class="spin" />
              <span class="grow" />
              <button class="icon" title="复制授权" @click="copy(grants)" :disabled="!grants">
                <Copy />
              </button>
            </div>
            <pre class="preview" :class="{ danger: issue }">{{
              issue || grants || (reading ? '正在读取…' : '没有可见的直接授权')
            }}</pre>
            <small class="sub">
              {{
                pg
                  ? '显示角色成员关系和当前库的直接授权，不含继承权限。'
                  : '显示服务器返回的授权，范围可能跨库。'
              }}
            </small>
          </template>
          <template v-if="!p.readOnly">
            <div class="line tabs-line">
              <button :class="{ on: mode === 'grants' }" @click="mode = 'grants'">表权限</button>
              <button :class="{ on: mode === 'access' }" @click="mode = 'access'">登录状态</button>
              <button :class="{ on: mode === 'create' }" @click="mode = 'create'">
                {{ pg ? '新建角色' : '新建用户' }}
              </button>
            </div>
            <div v-if="mode === 'grants'" class="line">
              <input v-if="pg" aria-label="目标模式" v-model="schema" placeholder="模式" />
              <input v-model="table" aria-label="目标表" placeholder="表名" />
              <select aria-label="权限" v-model="privilege">
                <option
                  v-for="op in ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REFERENCES', 'TRIGGER']"
                  :key="op"
                >
                  {{ op }}
                </option>
              </select>
            </div>
            <select v-else-if="mode === 'access'" aria-label="登录状态" v-model="enable">
              <option :value="false">禁止登录</option>
              <option :value="true">允许登录</option>
            </select>
            <template v-else>
              <div class="line">
                <input v-model="name" placeholder="名称" aria-label="新账号名称" />
                <input v-if="!pg" v-model="host" placeholder="主机" aria-label="账号主机" />
              </div>
              <small class="sub">新账号初始禁止登录。请在配置好认证后再启用。</small>
            </template>
          </template>
        </div>
      </div>
      <footer>
        <small class="sub" v-if="!p.readOnly">在新查询页核对 SQL 后手动执行</small>
        <span class="grow" />
        <button v-if="p.readOnly" class="btn" @click="emit('close')">关闭</button>
        <template v-else-if="mode === 'grants'">
          <button
            class="btn"
            v-for="rev in [true, false]"
            :key="String(rev)"
            :class="{ primary: !rev }"
            :disabled="!current || !db || !table.trim() || (pg && !schema.trim())"
            @click="draft(rev)"
          >
            生成{{ rev ? '撤销' : '授权' }} SQL
          </button>
        </template>
        <button
          v-else
          class="btn primary"
          :disabled="mode === 'create' ? !name.trim() || (!pg && !host.trim()) : !current"
          @click="draft()"
        >
          生成 SQL
        </button>
      </footer>
    </div>
  </Modal>
</template>
<style scoped>
.account-grid {
  display: grid;
  grid-template-columns: minmax(145px, 30%) 1fr;
  margin-top: 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  min-height: 300px;
}
.members,
.access-details {
  padding: 12px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.members {
  border-right: 1px solid var(--line);
  background: var(--chrome);
  border-radius: 8px 0 0 8px;
}
.member-list {
  max-height: 39vh;
  overflow: auto;
  margin-top: 8px;
}
.member-list button {
  justify-content: flex-start;
  width: 100%;
  height: 29px;
}
.access-details .preview {
  margin: 4px 0;
  min-height: 90px;
  max-height: 20vh;
}
.access-details .line {
  margin-top: 9px;
}
.tabs-line {
  border-top: 1px solid var(--line);
  padding-top: 10px;
  margin-bottom: 8px;
}
select {
  appearance: auto;
}
</style>
