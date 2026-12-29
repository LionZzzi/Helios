import { invoke, isTauri } from '@tauri-apps/api/core'
import { demoId, type Request, type Profile, type ServerInfo } from './types'

export const desktop = isTauri()
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const requireApp = () => {
  if (!desktop) throw new Error('请使用 Helios 桌面应用连接真实数据库，网页预览仅支持离线演示。')
}
export async function connect(profile: Profile, password: string | null, test = false) {
  requireApp()
  return invoke<ServerInfo>('connect', { profile, password, test })
}
export async function saveSecret(previous?: Profile, profile?: Profile, password?: string | null) {
  if (!profile?.remember && !previous?.remember) return
  requireApp()
  return invoke<void>('save_secret', {
    previous: previous ?? null,
    profile: profile ?? null,
    password: password ?? null,
  })
}

let worker: Worker | undefined
let backup: Uint8Array | undefined
let serial = 0
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>()
function stopDemo(reason: string) {
  worker?.terminate()
  worker = undefined
  for (const w of waiting.values()) w.reject(new Error(reason))
  waiting.clear()
}
function demo<T>(request: Request): Promise<T> {
  const restore = worker ? undefined : backup
  if (!worker) {
    worker = new Worker(new URL('./demo.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data: { key, value, error, backup: bytes } }) => {
      if (bytes) backup = bytes
      const entry = waiting.get(key)
      waiting.delete(key)
      if (error) entry?.reject(new Error(error))
      else entry?.resolve(value)
    }
    worker.onerror = () => stopDemo('离线演示加载失败，请重新打开。')
  }
  const key = ++serial
  return new Promise<T>((resolve, reject) => {
    waiting.set(key, { resolve, reject })
    // Strip Vue proxies before crossing the worker boundary.
    worker!.postMessage({ key, restore, request: JSON.parse(JSON.stringify(request)) })
  })
}
export const lastActivity = new Map<string, number>()
export async function run<T>(id: string, database: string, request: Request): Promise<T> {
  if (id === demoId) return demo<T>(request)
  requireApp()
  lastActivity.set(id, Date.now())
  try {
    return await invoke<T>('run', { id, database, request })
  } catch (e) {
    if (
      /connection (?:lost|refused|reset|closed|aborted|timed out)|broken pipe|network is unreachable|unexpected eof|server closed|已断开|连接中断|pool timed out|os error (?:5[14]|6[01])\b/i.test(
        message(e),
      )
    ) {
      window.dispatchEvent(new CustomEvent('helios-probe', { detail: id }))
    }
    throw e
  } finally {
    lastActivity.set(id, Date.now())
  }
}
export async function disconnect(id: string) {
  if (id === demoId) {
    backup = undefined
    return stopDemo('已退出离线演示')
  }
  requireApp()
  lastActivity.delete(id)
  return invoke<void>('disconnect', { id })
}

export async function ping(id: string) {
  return invoke<void>('ping', { id })
}
export async function reconnect(id: string, passive = false) {
  return invoke<ServerInfo>('reconnect', { id, passive })
}
export async function cancelQuery(id: string, task: string) {
  if (id === demoId) {
    stopDemo('查询已停止')
    return
  }
  return invoke<void>('cancel_query', { id, task })
}
export async function pickPath() {
  requireApp()
  return invoke<string | null>('pick_path')
}
export async function openSql() {
  if (desktop) return invoke<{ name: string; sql: string } | null>('open_sql')
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.sql'
  const file = await new Promise<File | undefined>((resolve) => {
    input.onchange = () => resolve(input.files?.[0])
    input.oncancel = () => resolve(undefined)
    input.click()
  })
  if (file) return { name: file.name, sql: await file.text() }
}
export async function saveText(name: string, content: string) {
  if (desktop) return invoke<boolean>('save_text', { name, content })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  return true
}
