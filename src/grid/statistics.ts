import Big from 'big.js'
import { visit, type Source, type Value } from './read'

const Decimal = Big()
export const detailLimit = 50_000

function number(value: Value) {
  if (!value || value.length > 4096) return
  const text = value.trim()
  const match = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i.exec(text)
  if (!match || Math.abs(Number(match[1] ?? 0)) > 4096) return
  return new Decimal(text.replace(/^\+/, ''))
}

function accumulator(name: string, detailed: boolean) {
  let cells = 0,
    nulls = 0,
    count = 0,
    scale = 0,
    sum = new Decimal(0),
    min: Big | undefined,
    max: Big | undefined
  const values = detailed ? ([] as Big[]) : undefined
  return {
    add(value: Value, n?: Big) {
      cells++
      if (value === null) nulls++
      if (!n) return
      count++
      scale = Math.max(scale, n.c.length - n.e - 1)
      sum = sum.plus(n)
      if (!min || n.lt(min)) min = n
      if (!max || n.gt(max)) max = n
      values?.push(n)
    },
    result() {
      let median: Big | undefined, distinct: number | undefined
      if (values) {
        values.sort((a, b) => a.cmp(b))
        const mid = Math.floor(count / 2)
        if (count) median = count % 2 ? values[mid] : values[mid - 1].plus(values[mid]).times('0.5')
        distinct = values.reduce((n, v, i) => n + Number(!i || !v.eq(values[i - 1])), 0)
      }
      // Division is the only rounded operation. Keep at least four places
      // beyond the scale of the inputs, even for tiny scientific notation.
      Decimal.DP = Math.max(12, scale + Math.max(4, String(count).length))
      return {
        name,
        cells,
        nulls,
        count,
        sum: count ? sum.toFixed() : undefined,
        average: count ? sum.div(count).toFixed() : undefined,
        min: min?.toFixed(),
        max: max?.toFixed(),
        median: median?.toFixed(),
        distinct,
      }
    },
  }
}
export async function statistics(source: Source, cancelled: () => boolean) {
  const detailed = source.bands.reduce((n, b) => n + (b.end - b.start) * b.columns.size, 0) <= detailLimit
  const total = accumulator('合计', detailed)
  const fields = new Map(
    source.columns.map((c) => {
      const { name, ty } = source.grid.columns[c]
      const numeric =
        !ty ||
        (/^(?:(?:unsigned|signed) )?(?:(?:tiny|small|medium|big)?int(?:eger|[1248])?|(?:small|big)?serial|double|float[48]?|dec(?:imal)?|numeric|real|number)\b/i.test(
          ty.trim(),
        ) &&
          !ty.includes('[]'))
      return [c, { numeric, stats: accumulator(name, detailed) }]
    }),
  )
  await visit(
    source,
    (_, columns, value) => {
      for (const c of columns) {
        const v = value(c)
        const { numeric, stats } = fields.get(c)!
        const n = numeric ? number(v) : undefined
        stats.add(v, n)
        total.add(v, n)
      }
    },
    cancelled,
  )
  if (cancelled()) return
  return { total: total.result(), fields: Array.from(fields.values(), (f) => f.stats.result()), detailed }
}
