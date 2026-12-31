<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, LoaderCircle, LockKeyhole, Table2, UserRoundPlus } from '@lucide/vue'
import { run } from '../api'
import { actions, principal, permissionPlan, type AccessChange, type Action } from '../permissions'
import { locked } from '../grants'
import type { Account, Tab } from '../types'
import { profileFor } from '../work'

const props = defineProps<{
  tab: Tab
  account?: Account
  mode: 'create' | 'login' | 'manual'
  disabled: boolean
}>()
const emit = defineEmits<{ cancel: []; apply: [change: AccessChange] }>()
const t = props.tab
const kind = profileFor(t.id)!.kind
const pg = kind === 'postgres'
const schema = ref(t.schema || 'public')
const table = ref('')
const privilege = ref<Action>('SELECT')
const revoke = ref(false)
const enable = ref(props.account ? locked(props.account) : false)
const name = ref('')
const host = ref('localhost')
const createSql = computed(() => {
  if (!name.value.trim() || (!pg && !host.value.trim())) return ''
  const target = principal(kind, name.value, host.value)
  return pg ? 'CREATE ROLE ' + target + ' NOLOGIN;' : 'CREATE USER ' + target + ' ACCOUNT LOCK;'
})
const tableReady = computed(() => t.db && table.value.trim() && (!pg || schema.value.trim()))
watch([() => t.db, () => t.schema], () => {
  schema.value = t.schema || 'public'
  table.value = ''
})

// Suggestions use the same first page as the object tree. Other names can be entered directly.
const schemas = ref<string[]>([])
const tables = ref<string[]>([])
async function suggest(field: 'schema' | 'table') {
  const db = t.db
  const scope = pg ? schema.value : db
  const options = field === 'schema' ? schemas : tables
  options.value = []
  if (!db || (field === 'table' && !scope.trim())) return
  try {
    const rows = await run<string[][]>(
      t.id,
      db,
      field === 'schema'
        ? { action: 'schemas' }
        : { action: 'objects', group: 'tables', schema: scope, offset: 0 },
    )
    if (t.db === db && (field === 'schema' || !pg || schema.value === scope))
      options.value = rows.map(([value]) => value)
  } catch {
    // The target can also be entered without catalog access.
  }
}

const sql = computed(() => {
  if (props.mode === 'create') return createSql.value
  if (!props.account) return ''
  if (props.mode === 'login') {
    const target = principal(kind, props.account[0], props.account[1])
    return pg
      ? 'ALTER ROLE ' + target + (enable.value ? ' LOGIN;' : ' NOLOGIN;')
      : 'ALTER USER ' + target + (enable.value ? ' ACCOUNT UNLOCK;' : ' ACCOUNT LOCK;')
  }
  if (!tableReady.value) return ''
  const change = {
    user: props.account,
    object: table.value,
    changes: new Map([[privilege.value, !revoke.value]]),
  }
  return permissionPlan([change], kind, pg ? schema.value : t.db).sql
})
function apply() {
  if (props.disabled || !sql.value) return
  emit('apply', {
    sql: sql.value,
    schema: pg && props.mode === 'manual' ? schema.value : undefined,
    created: props.mode === 'create' ? [name.value, pg ? '' : host.value, ''] : undefined,
  })
}
</script>

<template>
  <section class="access-editor" aria-label="权限变更">
    <template v-if="mode === 'create'">
      <strong class="line">
        <UserRoundPlus class="blue" />
        {{ pg ? '新建角色' : '新建用户' }}
      </strong>
      <div class="fields">
        <label>
          {{ pg ? '角色名称' : '用户名' }}
          <input v-model="name" aria-label="新账号名称" placeholder="输入名称" />
        </label>
        <label v-if="!pg">
          主机
          <input v-model="host" placeholder="主机" aria-label="账号主机" />
        </label>
      </div>
      <span class="line sub">
        <LockKeyhole />
        新账号初始禁止登录。请在配置好认证后再启用。
      </span>
    </template>
    <template v-else-if="mode === 'manual'">
      <div class="line">
        <strong class="line">
          <Table2 class="blue" />
          手动指定表
        </strong>
        <div class="segments">
          <button :class="{ on: !revoke }" @click="revoke = false">授权</button>
          <button :class="{ on: revoke }" @click="revoke = true">撤销</button>
        </div>
      </div>
      <div class="fields">
        <label v-if="pg">
          模式
          <input
            v-model="schema"
            aria-label="目标模式"
            :list="'schemas-' + t.key"
            @focus="suggest('schema')"
            placeholder="模式"
          />
          <datalist :id="'schemas-' + t.key"><option v-for="s of schemas" :key="s" :value="s" /></datalist>
        </label>
        <label class="table-field">
          目标表
          <input
            v-model="table"
            aria-label="目标表"
            :list="'tables-' + t.key"
            @focus="suggest('table')"
            placeholder="输入或选择表名"
          />
          <datalist :id="'tables-' + t.key"><option v-for="s of tables" :key="s" :value="s" /></datalist>
        </label>
        <label>
          权限
          <select aria-label="权限" v-model="privilege">
            <option
              v-for="(description, op) in actions"
              :disabled="!pg && op === 'TRUNCATE'"
              :key="op"
              :value="op"
            >
              {{ op }} · {{ description }}
            </option>
          </select>
        </label>
      </div>
    </template>
    <template v-else>
      <strong class="line">
        <LockKeyhole class="blue" />
        登录状态
      </strong>
      <label>
        变更为
        <select aria-label="登录状态" v-model="enable">
          <option :value="false">禁止登录</option>
          <option :value="true">允许登录</option>
        </select>
      </label>
    </template>
    <pre class="preview" :aria-label="mode === 'create' ? '新账号 SQL' : 'SQL 预览'">{{
      sql || '填写信息后预览 SQL'
    }}</pre>
    <div class="line actions">
      <span class="sub">仅应用上方预览的变更</span>
      <button class="btn" :disabled="t.busy" @click="emit('cancel')">取消</button>
      <button class="btn primary" :disabled="disabled || !sql" @click="apply">
        <LoaderCircle v-if="t.busy" class="spin" />
        <Check v-else />
        {{ t.busy ? '应用中…' : '应用变更' }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.access-editor {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 680px;
  font-size: 12px;
  container-type: inline-size;
}
.access-editor .preview {
  margin: 0;
}
.access-editor strong {
  font-size: 13px;
}
.access-editor svg {
  width: 14px;
  height: 14px;
}

.segments button {
  padding-inline: 10px;
  height: 24px;
}
.fields {
  display: flex;
  gap: 10px;
}
label {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 5px;
  color: var(--sub);
}
.table-field {
  flex: 1.6;
}
input,
select {
  height: 30px;
  color: var(--fg);
}
select {
  appearance: auto;
}
.actions {
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.actions .sub {
  margin-right: auto;
}
.btn {
  font-size: inherit;
  padding: 5px 11px;
  min-height: 29px;
}
@container (max-width: 450px) {
  .actions {
    gap: 6px;
  }
  .actions .sub {
    font-size: 11px;
  }
  .actions .btn {
    padding-inline: 8px;
  }
  .fields {
    gap: 6px;
  }
  .table-field {
    flex: 1.2;
  }
  input,
  select {
    padding: 0 5px;
  }
}
</style>
