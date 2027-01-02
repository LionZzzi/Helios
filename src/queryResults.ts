import { markRaw, reactive } from 'vue'
import { cancelQuery, exportResult, message, run } from './api'
import { copy, notify, uid } from './work'
import { prefs } from './preferences'
import type { Cell, Grid, QueryGrid, Tab } from './types'

export type Result = Grid & {
  target?: [string, string, string | undefined, number]
  batch?: ReturnType<typeof batchSession>
}
export function rowCount(grid: Result) {
  return grid.batch?.loaded ?? grid.rows.length
}
export function queryResult(grid: QueryGrid, tab: Tab, sql: string, index = 0): Result {
  return {
    ...grid,
    target: [tab.id, tab.db, tab.schema, index],
    sql: grid.sql || sql,
    rows: markRaw(grid.rows),
    batch: grid.loadedRows === undefined ? undefined : batchSession(grid, tab),
  }
}

// A result keeps its original target even if the editor switches databases.
// Only the first batch lives in the webview. Subsequent reads are local cache
// windows and never implicitly execute SQL or advance the database stream.
function batchSession(grid: QueryGrid, { id, db }: Tab) {
  const resultId = grid.resultId
  let disposed = false
  let idle: ReturnType<typeof setTimeout> | undefined
  const state = reactive({
    loaded: grid.loadedRows ?? grid.rows.length,
    batchSize: undefined as number | undefined,
    total: undefined as number | undefined,
    complete: !grid.hasMore,
    canCount: !!grid.canCount,
    countTask: '',
    fetching: false,
    all: false,
    stopped: '',
    elapsed: 0,
  })

  function scheduleExpiry() {
    clearTimeout(idle)
    if (disposed || state.complete || state.stopped) return
    idle = setTimeout(() => {
      state.stopped = '空闲超时，已保留获取的行。请重新执行查询以继续读取'
    }, 60_000)
  }
  scheduleExpiry()

  function cancelCount() {
    if (!state.countTask) return
    const task = state.countTask
    state.countTask = ''
    void cancelQuery(id, task).catch(() => {})
  }
  async function count() {
    if (!resultId || disposed || state.countTask || state.complete || !state.canCount) return
    const task = uid()
    state.countTask = task
    try {
      const total = await run<number>(id, db, { action: 'countRows', resultId, task })
      if (state.countTask === task && !state.complete) state.total = total
    } catch (e) {
      if (state.countTask === task) notify('计算总行数失败，' + message(e), true)
    } finally {
      if (state.countTask === task) state.countTask = ''
    }
  }
  async function fetch(all = false) {
    if (!resultId || disposed || state.fetching || state.stopped || state.complete) return
    clearTimeout(idle)
    state.fetching = true
    state.all = all
    const start = performance.now()
    try {
      do {
        const next = await run<{ loadedRows: number; hasMore: boolean }>(id, db, {
          action: 'fetchNext',
          resultId,
          offset: state.loaded,
          size: state.batchSize ?? prefs.queryBatchSize,
        })
        if (disposed || state.stopped) return
        if (next.loadedRows <= state.loaded && next.hasMore) throw Error('结果位置未更新')
        state.loaded = next.loadedRows
        state.complete = !next.hasMore
        if (state.complete) {
          cancelCount()
          state.total = state.loaded
        }
      } while (all && !state.complete)
    } catch (e) {
      if (disposed || state.stopped) return
      state.stopped = message(e)
      notify('读取已中断，' + state.stopped, true)
    } finally {
      state.fetching = state.all = false
      state.elapsed += Math.round(performance.now() - start)
      scheduleExpiry()
    }
  }
  function stop() {
    if (!resultId || state.complete || state.stopped) return
    clearTimeout(idle)
    state.stopped = '已停止获取，已保留获取的行。请重新执行查询以继续读取'
    void cancelQuery(id, resultId).catch(() => {})
  }
  function close() {
    if (disposed) return
    disposed = true
    clearTimeout(idle)
    cancelCount()
    if (resultId) void run(id, db, { action: 'closeResult', resultId }).catch(() => {})
  }
  async function read(offset: number, size: number) {
    if (!resultId || disposed) throw Error('结果已关闭')
    const rows = await run<Cell[][]>(id, db, { action: 'readRows', resultId, offset, size })
    if (!rows.length) throw Error('无法读取已缓存的结果')
    return rows
  }
  return Object.assign(state, {
    read,
    fetch,
    stop,
    count,
    cancelCount,
    close,
    save: resultId
      ? (name: string, format: string) => exportResult(id, db, resultId, state.loaded, name, format)
      : undefined,
  })
}

export async function copyResult(grid: Result) {
  const total = rowCount(grid)
  const parts = [grid.columns.map((c) => c.name).join('\t')]
  let size = parts[0].length
  let offset = 0
  try {
    while (offset < total) {
      const rows = offset === 0 ? grid.rows : await grid.batch!.read(offset, Math.min(1024, total - offset))
      if (!rows.length) return
      const text = rows.map((row) => row.map((v) => v ?? 'NULL').join('\t')).join('\n')
      size += text.length + 1
      if (size > 16 * 1024 * 1024) return notify('结果过大，请使用导出功能保存文件', true)
      parts.push(text)
      offset += rows.length
    }
    await copy(parts.join('\n'))
  } catch (e) {
    notify(message(e), true)
  }
}
