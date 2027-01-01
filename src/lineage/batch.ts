import type { LineageDialect, LineageResult } from './model'
export type Parsed = { result?: LineageResult; error?: string }
export function parseBatch(
  sql: string[],
  dialect: LineageDialect,
  signal: AbortSignal,
  variables?: Set<string>,
): Promise<Parsed[]> {
  if (signal.aborted) return Promise.resolve([])
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./parse.worker.ts', import.meta.url), { type: 'module' })
    function stop() {
      clearTimeout(timer)
      worker.terminate()
      signal.removeEventListener('abort', abort)
    }
    function abort() {
      stop()
      resolve([])
    }
    function fail() {
      stop()
      reject(Error('批量解析失败或超时'))
    }
    const timer = setTimeout(fail, 8000)
    worker.onerror = fail
    worker.onmessage = ({ data }) => {
      stop()
      resolve(data)
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.postMessage({ batch: sql, dialect, variables })
  })
}
