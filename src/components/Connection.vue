<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  Eye,
  EyeOff,
  LoaderCircle,
  Check,
  CircleAlert,
  LockKeyhole,
  FolderOpen,
  Link2,
  SlidersHorizontal,
  ShieldCheck,
  Server,
  ArrowRightLeft,
  Search,
} from '@lucide/vue'
import Modal from './Modal.vue'
import Engine from './Engine.vue'
import { connect, saveSecret, message, pickPath } from '../api'
import { prefs, timeouts, valid } from '../preferences'
import {
  w,
  uid,
  start,
  stop,
  notify,
  choose,
  newQuery,
  allGroups,
  defaultDatabase,
  updatePreferences,
} from '../work'
import { blankProfile, groupPath, normalize, parseUrl, runtimeKey, targetKey } from '../connections'
import type { Profile, Kind, Jump } from '../types'

const { profile: source, login, openQuery, copy, group } = w.connection!
const old = copy ? undefined : source
const form = reactive<Profile>(
  source ? structuredClone(JSON.parse(JSON.stringify(normalize(source)))) : blankProfile(uid()),
)
if (copy) Object.assign(form, { id: uid(), name: form.name + ' 副本', remember: false, pinned: false })
if (group) form.group = group
const ssh = reactive<Jump>(form.ssh ?? { host: '', port: 22, user: '', key: '' })
const tab = ref('常规')
type TimeoutDefaults = Pick<Profile, (typeof timeouts)[number][0]>
const globalDraft = ref<TimeoutDefaults>()
function editDefaults() {
  globalDraft.value = Object.fromEntries(timeouts.map(([key]) => [key, prefs[key]]))
}
function saveDefaults() {
  if (!globalDraft.value || !updatePreferences(globalDraft.value)) return
  globalDraft.value = undefined
  success.value = ''
}
const sections = [
  { label: '常规', icon: Server },
  { label: 'SSH 隧道', icon: ArrowRightLeft },
  { label: 'TLS / SSL', icon: LockKeyhole },
  { label: '安全', icon: ShieldCheck },
  { label: '高级', icon: SlidersHorizontal },
]
const engines = [
  { id: 'mysql', label: 'MySQL' },
  { id: 'postgres', label: 'PostgreSQL' },
] as const
const search = ref(''),
  url = ref(''),
  urlNote = ref('')
const password = ref(''),
  visible = ref(false),
  dirtyPass = ref(false),
  busy = ref(''),
  error = ref(''),
  success = ref('')
const sameTarget = computed(() => form.remember && !!old?.remember && targetKey(old) === targetKey(form))
const colors = ['', '#64748b', '#2680fa', '#0eac77', '#f5a31a', '#e7615e', '#9b64eb']
const certs = [
  ['ca', 'CA 证书'],
  ['cert', '客户端证书'],
  ['key', '客户端私钥'],
] as const
const names = (s: string) => [
  ...new Set(
    s
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
]
const protectedNames = ref(form.productionDatabases?.join(', ') ?? '')
const visibleNames = ref(form.visibleDatabases?.join(', ') ?? '')
const searchEngines = computed(() =>
  engines.filter((e) => e.label.toLowerCase().includes(search.value.toLowerCase())),
)
function changeType(k: Kind) {
  tab.value = '常规'
  if (form.kind === k) return
  Object.assign(form, {
    kind: k,
    port: k === 'mysql' ? 3306 : 5432,
    user: k === 'mysql' ? 'root' : 'postgres',
    database: '',
    schema: '',
  })
}
watch(
  [form, password, protectedNames, visibleNames],
  () => {
    error.value = ''
    success.value = ''
  },
  { flush: 'sync' },
)
watch(
  () => targetKey(form),
  () => {
    password.value = ''
    dirtyPass.value = false
    urlNote.value = ''
  },
  { flush: 'sync' },
)
function applyUrl() {
  try {
    const parsed = parseUrl(url.value)
    Object.assign(form, parsed.fields)
    password.value = parsed.password
    dirtyPass.value = true
    url.value = ''
    urlNote.value =
      '已填入连接信息' +
      (parsed.ignored ? '，有未应用的 URL 参数，请核对设置' : '') +
      (!form.tls ? ' · 未启用 TLS' : '')
    error.value = ''
  } catch (e) {
    error.value = message(e)
  }
}
async function browse(key: 'ca' | 'cert' | 'key' | 'ssh') {
  try {
    const path = await pickPath()
    if (path) {
      if (key === 'ssh') ssh.key = path
      else form[key] = path
    }
  } catch (e) {
    error.value = message(e)
  }
}
function invalid(page: string, reason: string) {
  tab.value = page
  error.value = reason
}
async function submit(action: 'test' | 'save' | 'connect') {
  if (busy.value) return
  error.value = ''
  success.value = ''
  if (url.value.trim()) return invalid('常规', '请先解析 URL，核对连接目标后再继续。')
  const portOk = (v: number) => Number.isInteger(v) && v > 0 && v <= 65535
  if (!form.host.trim() || /[\s/@?#\\]/.test(form.host) || !form.user.trim() || !portOk(form.port))
    return invalid('常规', '请填写主机、有效的端口号和用户名。')
  if (form.ssh && (!ssh.host.trim() || !ssh.user.trim() || !portOk(ssh.port)))
    return invalid('SSH 隧道', '请填写 SSH 主机、端口和用户名。')
  if (form.tls && !!form.cert !== !!form.key) return invalid('TLS / SSL', '客户端证书和私钥须成对提供。')
  for (const [field, label, min, max] of timeouts) {
    if (form[field] !== undefined && !valid(field, form[field]))
      return invalid('高级', label + '须为 ' + min + ' 至 ' + max + ' 秒的整数。')
  }
  const profile = {
    ...form,
    group: groupPath(form.group),
    name: form.name.trim() || form.host + ':' + form.port,
    productionDatabases: names(protectedNames.value),
    visibleDatabases: names(visibleNames.value),
  }
  const secret = sameTarget.value && !dirtyPass.value ? null : password.value
  if (!login && profile.remember && secret === '') return invalid('常规', '请填写密码或取消“记住密码”。')
  busy.value = action
  try {
    if (action === 'test') {
      const before = performance.now()
      const info = await connect(profile, secret, true)
      success.value =
        '连接成功' +
        (info?.version
          ? ' · ' +
            info.version +
            ' · ' +
            (info.database || '未选库') +
            ' · ' +
            Math.round(performance.now() - before) +
            ' ms'
          : '')
      return
    }
    if (!login) {
      const runtimeChanged = old && (runtimeKey(old) !== runtimeKey(profile) || dirtyPass.value)
      if (
        old &&
        runtimeChanged &&
        (w.online.has(old.id) || w.lost.has(old.id)) &&
        !(await stop(old.id, true))
      )
        return
      if (runtimeChanged || !old)
        await saveSecret(
          w.profiles.find((p) => p.id === profile.id),
          profile,
          secret,
        )
      const index = w.profiles.findIndex((p) => p.id === profile.id)
      if (index < 0) w.profiles.push(profile)
      else w.profiles[index] = profile
      if (profile.group)
        w.folded = w.folded.filter((g) => g !== profile.group && !profile.group?.startsWith(g + '/'))
      if (!w.online.has(profile.id)) choose(profile.id, defaultDatabase(profile), profile.schema)
      else if (
        old &&
        (old.hideUsers !== profile.hideUsers ||
          JSON.stringify(old.visibleDatabases ?? []) !== JSON.stringify(profile.visibleDatabases))
      )
        w.revision++
      w.sidebar = true
    }
    if (action === 'connect') {
      if (!w.online.has(profile.id)) await start(profile, secret)
      if (openQuery) newQuery('', profile.id, defaultDatabase(profile), profile.schema ?? '')
    } else notify('已保存连接')
    w.connection = null
  } catch (e) {
    error.value =
      (action === 'connect' && !login && w.profiles.some((p) => p.id === profile.id)
        ? '配置已保存。'
        : '') + message(e)
  } finally {
    busy.value = ''
  }
}
</script>
<template>
  <Modal
    :title="login ? '连接到 ' + form.name : copy ? '复制连接' : old ? '编辑连接' : '新建连接'"
    :busy="!!busy"
    :width="login ? 400 : 764"
    @close="w.connection = null"
  >
    <form class="conn" @submit.prevent="submit('connect')">
      <div :class="{ 'connection-grid': !login }">
        <div v-if="!login" class="engines">
          <label class="search">
            <Search />
            <input v-model="search" placeholder="搜索数据库" />
          </label>
          <small>关系型数据库</small>
          <button
            type="button"
            v-for="e of searchEngines"
            :key="e.id"
            :class="{ on: form.kind === e.id }"
            :disabled="!!busy"
            @click="changeType(e.id)"
          >
            <Engine :kind="e.id" />
            {{ e.label }}
            <Check class="blue" v-if="form.kind === e.id" />
          </button>
          <p v-if="!searchEngines.length" class="sub">没有匹配的类型</p>
        </div>
        <div class="settings">
          <div class="sections" v-if="!login">
            <button
              type="button"
              v-for="s in sections"
              :key="s.label"
              :class="{ on: s.label === tab }"
              @click="tab = s.label"
            >
              <component :is="s.icon" />
              {{ s.label }}
              <i
                class="dot"
                v-if="
                  (s.label === 'SSH 隧道' && form.ssh) ||
                  (s.label === '安全' && (form.readOnly || form.production || protectedNames))
                "
              />
            </button>
          </div>
          <fieldset :disabled="!!busy" v-if="login || tab === '常规'">
            <template v-if="!login">
              <label>
                名称
                <input v-model.trim="form.name" autofocus placeholder="我的数据库" />
              </label>
              <div class="pair">
                <span>分组 / 颜色</span>
                <div class="line">
                  <input
                    v-model.trim="form.group"
                    list="groups"
                    placeholder="未分组"
                    aria-label="连接分组"
                  />
                  <datalist id="groups">
                    <option v-for="g in allGroups" :key="g">{{ g }}</option>
                  </datalist>
                  <div class="swatches">
                    <button
                      v-for="c in colors"
                      :key="c"
                      type="button"
                      :aria-label="c || '默认颜色'"
                      :class="{ on: form.color === c }"
                      :style="{ background: c || 'var(--surface)' }"
                      @click="form.color = c"
                    >
                      <Check v-if="form.color === c" :style="{ color: c ? 'white' : 'var(--fg)' }" />
                    </button>
                  </div>
                </div>
              </div>
              <div class="pair">
                <span>连接 URL</span>
                <div class="line">
                  <input
                    v-model="url"
                    type="password"
                    autocomplete="off"
                    aria-label="连接 URL"
                    placeholder="粘贴数据库连接 URL"
                    @keydown.enter.prevent="applyUrl"
                  />
                  <button type="button" class="btn" :disabled="!url" @click="applyUrl">
                    <Link2 />
                    解析
                  </button>
                </div>
              </div>
              <small v-if="urlNote" class="sub">{{ urlNote }}</small>
              <div class="pair">
                <label for="host">主机</label>
                <div class="host">
                  <input id="host" v-model.trim="form.host" placeholder="localhost" />
                  <span>端口</span>
                  <input v-model.number="form.port" aria-label="端口" type="number" min="1" max="65535" />
                </div>
              </div>
              <label>
                用户名
                <input v-model.trim="form.user" autocomplete="off" />
              </label>
            </template>
            <p v-else class="sub">
              {{ form.user }}@{{ form.host }}:{{ form.port }} {{ form.ssh ? ' · SSH' : '' }}
            </p>
            <label>
              密码
              <div class="password">
                <input
                  v-model="password"
                  :autofocus="login"
                  :type="visible ? 'text' : 'password'"
                  autocomplete="new-password"
                  :placeholder="sameTarget ? '已加密保存，留空沿用' : '输入密码'"
                  @input="dirtyPass = true"
                />
                <button
                  type="button"
                  class="icon"
                  :title="visible ? '隐藏密码' : '显示密码'"
                  @click="visible = !visible"
                >
                  <EyeOff v-if="visible" />
                  <Eye v-else />
                </button>
              </div>
            </label>
            <template v-if="!login">
              <div class="pair">
                <span />
                <label class="remember">
                  <input type="checkbox" v-model="form.remember" />
                  <LockKeyhole />
                  记住密码，在本机加密保存
                </label>
              </div>
              <label>
                数据库
                <input
                  v-model.trim="form.database"
                  :placeholder="form.kind === 'mysql' ? '可选，连接后选择' : '默认 postgres'"
                />
              </label>
              <label v-if="form.kind === 'postgres'">
                默认模式
                <input v-model.trim="form.schema" placeholder="使用服务器默认模式" />
              </label>
              <label>
                备注
                <input v-model.trim="form.note" placeholder="用途、环境或维护信息" />
              </label>
            </template>
          </fieldset>
          <fieldset :disabled="!!busy" v-else-if="tab === 'SSH 隧道'">
            <label class="checkline">
              <input
                type="checkbox"
                :checked="!!form.ssh"
                @change="form.ssh = form.ssh ? undefined : ssh"
              />
              启用 SSH 隧道
            </label>
            <template v-if="form.ssh">
              <div class="pair">
                <label for="sshhost">SSH 主机</label>
                <div class="host">
                  <input id="sshhost" v-model.trim="ssh.host" placeholder="跳板机地址" />
                  <span>端口</span>
                  <input
                    type="number"
                    min="1"
                    max="65535"
                    aria-label="SSH 端口"
                    v-model.number="ssh.port"
                  />
                </div>
              </div>
              <label>
                SSH 用户名
                <input v-model.trim="ssh.user" autocomplete="off" />
              </label>
              <div class="pair">
                <span>SSH 私钥</span>
                <div class="line">
                  <input
                    v-model.trim="ssh.key"
                    aria-label="SSH 私钥"
                    placeholder="留空使用 SSH Agent 或密码"
                  />
                  <button type="button" class="btn" title="选择 SSH 私钥" @click="browse('ssh')">
                    <FolderOpen />
                  </button>
                </div>
              </div>
            </template>
            <p class="hint">
              常规页填写跳板机可访问的数据库地址。连接时由系统 OpenSSH
              建立本机转发。首次连接请核对主机指纹，密码或密钥口令由独立窗口询问。
            </p>
          </fieldset>
          <fieldset :disabled="!!busy" v-else-if="tab === 'TLS / SSL'">
            <label>
              TLS
              <select v-model="form.tls">
                <option :value="true">启用并验证服务器证书及主机名</option>
                <option :value="false">关闭（不加密）</option>
              </select>
            </label>
            <template v-if="form.tls">
              <div v-for="[k, label] of certs" :key="k" class="pair">
                <span>{{ label }}</span>
                <div class="line">
                  <input
                    v-model.trim="form[k]"
                    :aria-label="label"
                    :placeholder="k === 'ca' ? '使用系统信任根' : '可选 · PEM 文件绝对路径'"
                  />
                  <button type="button" class="btn" :title="'选择' + label" @click="browse(k)">
                    <FolderOpen />
                  </button>
                </div>
              </div>
              <p class="hint">
                自定义 CA 将加入信任根。双向 TLS 需同时指定客户端证书和未加密的 PEM 私钥。通过 SSH
                连接仍会验证原始数据库主机名。
              </p>
            </template>
            <p v-else class="danger">关闭 TLS 后数据库协议将不加密。</p>
          </fieldset>
          <fieldset :disabled="!!busy" v-else-if="tab === '安全'">
            <label class="checkline">
              <input type="checkbox" v-model="form.readOnly" />
              只读连接
            </label>
            <p class="hint">禁止表格提交和写入语句。查询使用数据库只读事务，建议配合只读账号。</p>
            <label class="checkline">
              <input type="checkbox" v-model="form.production" />
              生产环境保护 · 全部数据库
            </label>
            <label v-if="!form.production">
              生产数据库
              <input v-model="protectedNames" placeholder="可选，多个库名用逗号分隔" />
            </label>
            <p class="hint">
              生产库显示水印。只要连接包含生产库，所有可能写入的操作都需要明确确认，避免跨库误写。
            </p>
          </fieldset>
          <fieldset :disabled="!!busy" v-else>
            <div class="line">
              <small>编辑数值只覆盖当前连接</small>
              <span class="grow" />
              <button class="link" type="button" @click="editDefaults">修改全局超时</button>
            </div>
            <div v-for="[k, label, min, max] in timeouts" :key="k" class="pair">
              <label :for="k">{{ label }}</label>
              <div class="line">
                <input
                  :id="k"
                  type="number"
                  :min="min"
                  :max="max"
                  :aria-label="label"
                  :value="form[k] ?? prefs[k]"
                  @input="form[k] = ($event.target as HTMLInputElement).valueAsNumber"
                />
                <small>秒</small>
                <small class="timeout-scope" v-if="form[k] === undefined">继承全局</small>
                <button
                  v-else
                  type="button"
                  class="link timeout-scope"
                  :title="label + '恢复继承'"
                  @click="delete form[k]"
                >
                  恢复继承 · {{ prefs[k] }}
                </button>
              </div>
            </div>
            <label>
              可见数据库
              <input v-model="visibleNames" placeholder="全部可见，多个库名用逗号分隔" />
            </label>
            <div class="line">
              <label class="remember">
                <input type="checkbox" v-model="form.hideUsers" />
                隐藏「用户与权限」入口
              </label>
            </div>
            <p class="hint">
              连接超时用于等待获取连接，查询超时覆盖单次执行，空闲超时用于回收池内闲置的连接。空闲断开为 0
              时关闭此功能。有事务或表格草稿时不会自动断开。可见范围仅用于导航。
            </p>
          </fieldset>
        </div>
      </div>
      <div v-if="error || success" :class="error ? 'failure' : 'success'">
        <CircleAlert v-if="error" />
        <Check v-else />
        {{ error || success }}
      </div>
      <footer>
        <button v-if="!login" type="button" class="btn" :disabled="!!busy" @click="submit('test')">
          <LoaderCircle v-if="busy === 'test'" class="spin" />
          测试连接
        </button>
        <span v-if="!login" class="flags">
          <span v-if="form.readOnly">只读</span>
          <span v-if="form.production || protectedNames" class="danger">生产</span>
          <span v-if="form.ssh">SSH</span>
          <span :class="form.tls ? 'green' : 'danger'">{{ form.tls ? 'TLS' : '未加密' }}</span>
        </span>
        <span class="grow" />
        <button type="button" class="btn" :disabled="!!busy" @click="w.connection = null">取消</button>
        <button v-if="!login" type="button" class="btn" :disabled="!!busy" @click="submit('save')">
          保存
        </button>
        <button class="btn primary" :disabled="!!busy">
          <LoaderCircle v-if="busy === 'connect'" class="spin" />
          {{ login ? '连接' : '保存并连接' }}
        </button>
      </footer>
    </form>
  </Modal>
  <Modal v-if="globalDraft" title="全局设置 · 连接" :width="480" @close="globalDraft = undefined">
    <p class="detail">
      更改会影响所有继承全局值的连接，下次连接或重连时生效。取消当前连接表单不会撤销已应用的全局值。
    </p>
    <form class="global-timeouts" @submit.prevent="saveDefaults">
      <label v-for="[key, label, min, max] in timeouts" :key="key" class="pair">
        {{ label }}
        <span class="line">
          <input
            type="number"
            :aria-label="label"
            :min="min"
            :max="max"
            required
            v-model.number="globalDraft[key]"
          />
          <small>秒</small>
        </span>
      </label>
      <footer>
        <button class="btn" type="button" @click="globalDraft = undefined">取消</button>
        <button class="btn primary" type="submit">应用并返回</button>
      </footer>
    </form>
  </Modal>
</template>
<style scoped>
.global-timeouts .pair {
  margin-top: 12px;
}
.timeout-scope {
  flex: none;
  width: 116px;
  text-align: center;
  font-size: 12px;
}
.connection-grid {
  display: grid;
  grid-template-columns: 153px minmax(0, 1fr);
  border: 1px solid var(--line);
  border-radius: 9px;
  overflow: hidden;
  min-height: min(465px, 62vh);
  max-height: 64vh;
}
.engines {
  padding: 10px 7px;
  border-right: 1px solid var(--line);
  background: var(--chrome);
}
.engines .search {
  margin: 0 0 14px;
}
.engines small {
  display: block;
  margin: 8px;
  color: var(--sub);
  font-size: 11px;
}
.engines button {
  width: 100%;
  justify-content: flex-start;
  height: 32px;
  gap: 8px;
  font-weight: 550;
}
.engines .blue {
  margin-left: auto;
  width: 13px;
}
.settings {
  min-width: 0;
  overflow: auto;
}
.sections {
  background: var(--chrome);
  display: flex;
  align-items: center;
  padding: 6px;
  border-bottom: 1px solid var(--line);
  gap: 3px;
  position: sticky;
  top: 0;
  z-index: 2;
}
.sections button {
  font-size: 12px;
  height: 29px;
  flex: 1;
  gap: 5px;
  color: var(--sub);
}
.sections button.on {
  background: var(--raised);
  color: var(--fg);
  box-shadow:
    0 1px 3px #10131e1c,
    0 0 0 1px var(--line);
  font-weight: 600;
}
.sections svg {
  width: 14px;
}
.dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--blue);
}
.connection-grid fieldset {
  padding: 18px 20px;
  gap: 11px;
}
.settings .checkline {
  display: flex;
  gap: 8px;
}
.checkline input {
  appearance: auto;
  width: 15px;
  height: 15px;
}
.hint {
  color: var(--sub);
  font-size: 12px;
  line-height: 1.8;
  margin: 2px 0 10px;
}
.flags {
  display: flex;
  gap: 8px;
  font-size: 11px;
  color: var(--sub);
}
.failure {
  max-height: 10vh;
  overflow: auto;
}
small {
  white-space: nowrap;
  color: var(--sub);
}
.swatches {
  margin: 0 4px;
}
</style>
