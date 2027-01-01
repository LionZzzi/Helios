import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { connectionTimeouts } from './preferences'
import type { Job, Progress, Route, TransferPlan, TransferTable } from './transfer/model'
import type { Request, Profile, ServerInfo, Table } from './types'

export const desktop = isTauri()
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const requireApp = () => {
  if (!desktop) throw new Error('请使用 Helios 桌面应用连接数据库。')
}
export async function connect(profile: Profile, password: string | null, test = false) {
  requireApp()
  return invoke<ServerInfo>('connect', {
    profile: { ...profile, ...connectionTimeouts(profile) },
    password,
    test,
  })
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

export const lastActivity = new Map<string, number>()
const pendingResults = new Map<string, number>()
export const readingResult = (id: string) => pendingResults.has(id)
async function trackResult<T>(id: string, request: Promise<T>) {
  pendingResults.set(id, (pendingResults.get(id) ?? 0) + 1)
  try {
    return await request
  } finally {
    const count = (pendingResults.get(id) ?? 1) - 1
    if (count) pendingResults.set(id, count)
    else pendingResults.delete(id)
    lastActivity.set(id, Date.now())
  }
}
export async function run<T>(id: string, database: string, request: Request): Promise<T> {
  requireApp()
  lastActivity.set(id, Date.now())
  try {
    const command = invoke<T>('run', { id, database, request })
    const reading = ['fetchNext', 'countRows', 'erDiagram'].includes(request.action)
    return await (reading ? trackResult(id, command) : command)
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
  lastActivity.delete(id)
  return invoke<void>('disconnect', { id })
}

export async function ping(id: string) {
  return invoke<void>('ping', { id })
}
export async function reconnect(profile: Profile, passive = false) {
  return invoke<ServerInfo>('reconnect', { id: profile.id, passive, timeouts: connectionTimeouts(profile) })
}
export async function cancelQuery(id: string, task: string) {
  return invoke<void>('cancel_query', { id, task })
}
export async function previewTransfer(route: Route, table: TransferTable) {
  requireApp()
  const preview = trackResult(route.from.id, invoke<TransferPlan>('preview_transfer', { route, table }))
  return route.from.id === route.to.id ? preview : trackResult(route.to.id, preview)
}
export async function runTransfer(job: Job, update: (event: Progress) => void) {
  requireApp()
  return invoke<Progress[]>('run_transfer', { job, progress: new Channel<Progress>(update) })
}
export async function cancelTransfer(id: string) {
  return invoke<void>('cancel_transfer', { id })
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

export async function exportResult(
  id: string,
  database: string,
  resultId: string,
  rows: number,
  name: string,
  format: string,
) {
  requireApp()
  return trackResult(
    id,
    invoke<number | null>('export_result', { id, database, resultId, rows, name, format }),
  )
}

export async function exportTable(id: string, database: string, table: Table, format: string) {
  requireApp()
  lastActivity.set(id, Date.now())
  try {
    return await invoke<number | null>('export_table', { id, database, table, format })
  } finally {
    lastActivity.set(id, Date.now())
  }
}
