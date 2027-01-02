import type { Cell } from '../types'
import type { Result } from '../queryResults'
import type { Band } from './selection'

export type Value = Cell | undefined
export type Source = {
  grid: Result
  bands: Band[]
  columns: number[]
  local: (row: number, c: number) => Value
}

// The webview only has the first batch and a small viewport cache. Read any
// other selected rows from the original local result without fetching more SQL.
export async function visit(
  source: Source,
  consume: (row: number, columns: Set<number>, value: (c: number) => Value) => void,
  cancelled?: () => boolean,
) {
  const { grid, bands, local } = source
  let lastYield = performance.now()
  for (const band of bands) {
    let r = band.start
    while (r < band.end) {
      if (cancelled?.()) return
      if (grid.batch && r >= grid.rows.length) {
        const chunk = await grid.batch.read(r, Math.min(512, band.end - r))
        if (cancelled?.()) return
        for (const row of chunk) consume(r++, band.columns, (c) => row[c])
      } else {
        consume(r, band.columns, (c) => local(r, c))
        r++
        // A wide local page does not have IPC waits. Give the grid a chance
        // to paint and cancel a scan if the user changes the selection.
        if (cancelled && r % 32 === 0 && performance.now() - lastYield > 12) {
          await new Promise((resolve) => setTimeout(resolve, 0))
          lastYield = performance.now()
        }
      }
    }
  }
}

function field(value: Value) {
  const s = value === undefined ? 'DEFAULT' : (value ?? 'NULL')
  return /[\t\r\n"]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
}

export async function selectionText(source: Source, headers = false) {
  const { columns, grid } = source
  const lines = headers ? [columns.map((c) => field(grid.columns[c].name)).join('\t')] : []
  let size = 0
  await visit(source, (_, included, value) => {
    const line = columns.map((c) => (included.has(c) ? field(value(c)) : '')).join('\t')
    size += line.length + 1
    if (size > 16 * 1024 * 1024) throw Error('选区过大，请缩小范围或导出结果')
    lines.push(line)
  })
  return lines.join('\n')
}

// Compare by original column index, using only the selected row positions. Keep
// the first record and the small page currently shown, even on a large result.
export async function compareRows(source: Source, cancelled: () => boolean) {
  const same = new Set(source.columns)
  let first: Value[] | undefined
  await visit(
    source,
    (_, __, value) => {
      if (!first) {
        first = []
        for (const c of source.columns) first[c] = value(c)
      } else {
        for (const c of same) if (value(c) !== first[c]) same.delete(c)
      }
    },
    () => !same.size || cancelled(),
  )
  return same
}
export function sliceRows(source: Source, skip: number, size: number) {
  const bands: Band[] = []
  for (const band of source.bands) {
    const start = band.start + skip
    skip = Math.max(0, start - band.end)
    if (start >= band.end) continue
    const end = Math.min(start + size, band.end)
    bands.push({ ...band, start, end })
    size -= end - start
    if (!size) break
  }
  return { ...source, bands }
}
