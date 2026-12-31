import { snippet, type Completion } from '@codemirror/autocomplete'
import type { Kind } from '../types'
import type { Cursor } from './context'

// Reuse the formatter's dialect lists, including functions missing from
// CodeMirror's keyword sets. Only load them for expression completion.
const functions = new Map<Kind, Promise<Completion[]>>()
function dialectFunctions(kind: Kind) {
  let task = functions.get(kind)
  if (!task) {
    task = import('sql-formatter').then(({ mysql, postgresql }) => {
      const dialect = kind === 'mysql' ? mysql : postgresql
      const names = new Set(dialect.tokenizerOptions.reservedFunctionNames)
      return [...names]
        .filter(
          (name) =>
            /^[A-Z][A-Z0-9_]*$/.test(name) &&
            !/^(CURRENT_|LOCALTIME|SESSION_USER|SYSTEM_USER|USER$)/.test(name),
        )
        .map((label) => ({ label, type: 'function', detail: '函数', apply: snippet(label + '(#{})') }))
    })
    functions.set(kind, task)
  }
  return task
}

const starts = [
  'SELECT',
  'WITH',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
  'ALTER',
  'DROP',
  'EXPLAIN',
  'SHOW',
]
const continuations = [
  'WHERE',
  'JOIN',
  'ON',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'LEFT JOIN',
  'RIGHT JOIN',
  'INNER JOIN',
  'UNION ALL',
]
const common = new Set(['COUNT', 'SUM', 'AVG', 'MAX', 'MIN', 'COALESCE'])

export async function vocabulary(
  c: Cursor,
  add: (item: Completion, priority: number) => void,
  explicit: boolean,
) {
  if (c.expected) add({ label: c.expected, type: 'keyword' }, 55)
  if (c.offerOn) add({ label: 'ON', type: 'keyword' }, 20)
  if (!c.prefix && !explicit && c.previous !== 'SELECT') return
  if (c.clause === 'FROM' || c.clause === 'JOIN' || c.clause === 'WHERE' || c.clause === 'ON') {
    for (const label of continuations) add({ label, type: 'keyword' }, 14)
  } else if (!c.clause) {
    for (const label of starts) add({ label, type: 'keyword' }, 20)
  } else if (c.clause === 'SELECT') add({ label: 'FROM', type: 'keyword' }, 25)
  if (
    c.clause &&
    ['SELECT', 'WHERE', 'ON', 'GROUP', 'ORDER', 'HAVING', 'SET', 'RETURNING', 'VALUES'].includes(c.clause)
  ) {
    const hasParen = /^\s*\(/.test(c.sql.slice(c.to, c.to + 32))
    for (const fn of await dialectFunctions(c.kind)) {
      if (!c.prefix && !explicit && !common.has(fn.label)) continue
      add(hasParen ? { ...fn, apply: fn.label } : fn, common.has(fn.label) ? 15 : 8)
    }
  }
}
