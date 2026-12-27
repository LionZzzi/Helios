<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Eye, EyeOff, LoaderCircle, Check, CircleAlert, LockKeyhole, ChevronDown } from '@lucide/vue'
import Modal from './Modal.vue'
import Engine from './Engine.vue'
import { connect, saveSecret, message } from '../api'
import { w, uid, start, stop, notify, choose, newQuery } from '../work'
import type { Profile, Kind } from '../types'
const { profile: old, login, openQuery } = w.connection!
const form = reactive<Profile>(
  old
    ? { ...old }
    : {
        id: uid(),
        name: '',
        kind: 'mysql',
        color: '',
        host: '127.0.0.1',
        port: 3306,
        user: 'root',
        database: '',
        remember: false,
        tls: true,
      },
)
const sameTarget = computed(
  () =>
    form.remember &&
    !!old?.remember &&
    (['host', 'user', 'kind', 'port', 'tls'] as const).every((k) => old[k] === form[k]),
)
const password = ref(''),
  visible = ref(false),
  dirtyPass = ref(false),
  busy = ref(''),
  error = ref(''),
  success = ref('')
const colors = ['', '#64748b', '#2680fa', '#0eac77', '#f5a31a', '#e7615e', '#9b64eb']
function changeType(k: Kind) {
  if (form.kind === k) return
  form.kind = k
  form.port = k === 'mysql' ? 3306 : 5432
  form.user = k === 'mysql' ? 'root' : 'postgres'
  form.database = ''
}
watch([form, password], () => {
  error.value = ''
  success.value = ''
})
watch(
  () => [form.host, form.port, form.user, form.kind, form.tls],
  () => {
    password.value = ''
    dirtyPass.value = false
  },
)
async function submit(action: 'test' | 'save' | 'connect') {
  if (busy.value) return
  error.value = ''
  success.value = ''
  if (
    !form.host.trim() ||
    !form.user.trim() ||
    !Number.isInteger(form.port) ||
    form.port < 1 ||
    form.port > 65535
  ) {
    error.value = '请填写主机、有效的端口号和用户名。'
    return
  }
  const profile = { ...form, name: form.name.trim() || form.host + ':' + form.port }
  const secret = sameTarget.value && !dirtyPass.value ? null : password.value
  if (!login && profile.remember && secret === '') {
    error.value = '请填写密码或取消“记住密码”。'
    return
  }
  busy.value = action
  try {
    if (action === 'test') {
      await connect(profile, secret, true)
      success.value = '连接成功'
      return
    }
    if (!login) {
      if (old && w.online.has(old.id) && !(await stop(old.id))) return
      await saveSecret(
        w.profiles.find((p) => p.id === profile.id),
        profile,
        secret,
      )
      const index = w.profiles.findIndex((p) => p.id === profile.id)
      if (index < 0) w.profiles.push(profile)
      else w.profiles[index] = profile
      choose(profile.id)
      w.sidebar = true
    }
    if (action === 'connect') {
      await start(profile, secret)
      if (openQuery) newQuery('', profile.id, w.db)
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
    :title="login ? '连接到 ' + form.name : old ? '编辑连接' : '新建连接'"
    :busy="!!busy"
    :width="login ? 400 : 488"
    @close="w.connection = null"
  >
    <form class="conn" @submit.prevent="submit('connect')">
      <fieldset :disabled="!!busy">
        <template v-if="!login">
          <label>
            名称
            <input v-model.trim="form.name" autofocus placeholder="我的数据库" />
          </label>
          <div class="pair">
            <span>类型</span>
            <div class="segments">
              <button
                v-for="kind in ['mysql', 'postgres'] as const"
                :key="kind"
                type="button"
                :class="{ on: form.kind === kind }"
                @click="changeType(kind)"
              >
                <Engine :kind="kind" />
                {{ kind === 'mysql' ? 'MySQL' : 'PostgreSQL' }}
              </button>
            </div>
          </div>
          <div class="pair">
            <span>颜色</span>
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
                <Check v-if="c === form.color" :style="{ color: c ? 'white' : 'var(--fg)' }" />
              </button>
            </div>
          </div>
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
        <p v-else class="sub">{{ form.user }}@{{ form.host }}:{{ form.port }}</p>
        <label>
          密码
          <div class="password">
            <input
              v-model="password"
              :autofocus="login"
              :type="visible ? 'text' : 'password'"
              autocomplete="new-password"
              :placeholder="sameTarget ? '已保存在钥匙串，留空沿用' : '输入密码'"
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
          <label>
            数据库
            <input
              v-model.trim="form.database"
              :placeholder="form.kind === 'mysql' ? '可选，连接后选择' : '默认 postgres'"
            />
          </label>
          <label>
            TLS
            <div class="select">
              <select v-model="form.tls">
                <option :value="true">启用并验证服务器证书</option>
                <option :value="false">关闭（不加密）</option>
              </select>
              <ChevronDown />
            </div>
          </label>
          <div class="pair">
            <span />
            <label class="remember">
              <input type="checkbox" v-model="form.remember" />
              <LockKeyhole />
              记住密码，存入 macOS 钥匙串
            </label>
          </div>
        </template>
      </fieldset>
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
</template>
