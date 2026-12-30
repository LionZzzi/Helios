<script setup lang="ts">
import { ref } from 'vue'
import { groupPath } from '../connections'
import { FileJson } from '@lucide/vue'
import { w, uid, notify } from '../work'
import { displayName, subtitle } from '../profileDisplay'
import type { Profile } from '../types'
import Modal from './Modal.vue'
import Engine from './Engine.vue'

const emit = defineEmits<{ close: [] }>()
const chooser = ref<HTMLInputElement>()
const candidates = ref<Profile[]>([])
const selected = ref<string[]>([])
const skipped = ref(0)
const error = ref('')
const loading = ref(false)
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const names = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : [])
function readProfile(value: unknown): Profile | undefined {
  if (!value || typeof value !== 'object') return
  const src = value as Record<string, unknown>
  const type = text(src.db_type ?? src.kind).toLowerCase()
  const kind = type === 'postgresql' ? 'postgres' : type
  if (kind !== 'postgres' && kind !== 'mysql') return
  // A tunnel target must not silently turn into a direct TCP endpoint.
  if (
    src.ssh_enabled ||
    src.ssh ||
    src.ssh_tunnel ||
    src.proxy_enabled ||
    (Array.isArray(src.transport_layers) && src.transport_layers.length)
  )
    return
  const host = text(src.host),
    user = text(src.username ?? src.user)
  const port = Number(src.port ?? (kind === 'postgres' ? 5432 : 3306))
  if (!host || /[\s/@?#\\]/.test(host) || !user || !Number.isInteger(port) || port < 1 || port > 65535)
    return
  const color = text(src.color)
  // Never copy the input object, credentials, IDs, or initialization SQL.
  return {
    id: uid(),
    kind,
    host,
    user,
    port,
    database: text(src.database),
    name: text(src.name) || host + ':' + port,
    color: /^#[a-f\d]{6}$/i.test(color) ? color : '',
    tls: true,
    remember: false,
    readOnly: src.read_only === true || src.readOnly === true,
    production: src.is_production === true || src.production === true,
    productionDatabases: names(src.production_databases ?? src.productionDatabases),
    hideUsers: src.show_user_admin === false,
    visibleDatabases: names(src.visible_databases ?? src.visibleDatabases),
    schema: kind === 'postgres' ? text(src.default_schema ?? src.schema) : '',
    note: text(src.note),
    group: groupPath(text(src.group)),
  }
}
function identity(p: Profile) {
  return JSON.stringify([p.kind, p.host.toLowerCase(), p.port, p.user, p.database])
}
async function readFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  input.value = ''
  error.value = ''
  candidates.value = []
  selected.value = []
  skipped.value = 0
  if (file.size > 5 * 1024 * 1024) {
    error.value = '请选择小于 5 MB 的 JSON 文件。'
    return
  }
  loading.value = true
  try {
    const json = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
    const items: unknown[] = Array.isArray(json) ? json : json?.connections
    if (!Array.isArray(items)) throw Error()
    const seen = new Set(w.profiles.map(identity))
    for (const item of items) {
      const p = readProfile(item)
      if (!p || seen.has(identity(p))) {
        skipped.value++
        continue
      }
      seen.add(identity(p))
      candidates.value.push(p)
    }
    selected.value = candidates.value.map((p) => p.id)
    if (!selected.value.length) error.value = '未找到新的 MySQL 或 PostgreSQL 直连配置。'
  } catch {
    error.value = '无法读取配置。请选择 DBX 导出的明文 JSON 文件。'
  } finally {
    loading.value = false
  }
}
function apply() {
  const ids = new Set(selected.value)
  const profiles = candidates.value.filter((p) => ids.has(p.id))
  if (!profiles.length) return
  w.profiles.push(...profiles)
  w.sidebar = true
  notify('已导入 ' + profiles.length + ' 个连接配置')
  emit('close')
}
</script>
<template>
  <Modal title="导入连接" :width="480" @close="emit('close')">
    <p class="detail">
      从 DBX 导出的明文 JSON 中选择 MySQL 或 PostgreSQL
      直连配置。保留只读、生产保护和默认模式，跳过隧道，强制开启 TLS 校验。不导入密码、证书路径和脚本。
    </p>
    <input type="file" hidden accept=".json,application/json" ref="chooser" @change="readFile" />
    <button class="btn" :disabled="loading" @click="chooser?.click()">
      <FileJson />
      选择 JSON 文件
    </button>
    <p class="sub" v-if="skipped">已跳过 {{ skipped }} 个重复或不支持的配置。</p>
    <div v-if="error" class="failure" role="alert">{{ error }}</div>
    <div v-if="candidates.length" class="dialog-scroll">
      <label v-for="p in candidates" :key="p.id">
        <input type="checkbox" v-model="selected" :value="p.id" />
        <Engine :kind="p.kind" />
        <span class="name">{{ displayName(p) }}</span>
        <small v-if="p.readOnly" class="blue">只读</small>
        <small v-if="p.production || p.productionDatabases?.length" class="danger">生产保护</small>
        <small>{{ subtitle(p) }}</small>
      </label>
    </div>
    <footer>
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn primary" :disabled="!selected.length || loading" @click="apply">
        导入所选{{ selected.length ? ' (' + selected.length + ')' : '' }}
      </button>
    </footer>
  </Modal>
</template>
<style scoped>
.detail {
  color: var(--sub);
  font-size: 13px;
}
.dialog-scroll {
  margin-top: 14px;
  max-height: 34vh;
}
label {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  border-top: 1px solid var(--line);
  padding: 10px 2px;
  cursor: pointer;
}
input[type='checkbox'] {
  appearance: auto;
  width: 15px;
  height: 15px;
  flex: none;
}
small {
  margin-left: auto;
  white-space: nowrap;
}
</style>
