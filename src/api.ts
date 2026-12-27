import { invoke, isTauri } from '@tauri-apps/api/core'
import { demoId, type Request, type Profile } from './types'

export const desktop = isTauri()
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const requireApp = () => {
  if (!desktop) throw new Error('请使用 Helios 桌面应用连接真实数据库，网页预览仅支持离线演示。')
}
export async function connect(profile: Profile, password: string | null, test = false) {
  requireApp()
  return invoke<void>('connect', { profile, password, test })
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
let serial = 0
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>()
function stopDemo(reason: string) {
  worker?.terminate()
  worker = undefined
  for (const w of waiting.values()) w.reject(new Error(reason))
  waiting.clear()
}
function demo<T>(request: Request): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./demo.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data: { key, value, error } }) => {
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
    worker!.postMessage({ key, request: JSON.parse(JSON.stringify(request)) })
  })
}
export async function run<T>(id: string, database: string, request: Request): Promise<T> {
  if (id === demoId) return demo<T>(request)
  requireApp()
  return invoke<T>('run', { id, database, request })
}
export async function disconnect(id: string) {
  if (id === demoId) return stopDemo('已退出离线演示')
  requireApp()
  return invoke<void>('disconnect', { id })
}
