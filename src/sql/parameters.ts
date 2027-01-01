import type { Kind, QueryParameter } from '../types'
import { scanSql } from './scan'

export type ParameterRule = { named: boolean; native: boolean; braces: boolean; brackets: boolean }
export function defaultRules(): ParameterRule {
  return { named: true, native: true, braces: false, brackets: false }
}
type Parameter = Pick<QueryParameter, 'name' | 'positions'>

const patterns = {
  named: /:[_\p{L}][_\p{L}\p{N}]*/uy,
  braces: /\$\{[_\p{L}][_\p{L}\p{N}]*\}/uy,
  brackets: /\[\$[_\p{L}][_\p{L}\p{N}]*\]/uy,
}

export function parameterPatterns(rules: ParameterRule) {
  return (['named', 'braces', 'brackets'] as const)
    .filter((key) => rules[key])
    .map((key) => ({ regex: patterns[key].source }))
}

export function queryParameters(sql: string, kind: Kind, rules: ParameterRule): Parameter[] {
  if (!/[:?$]/.test(sql) || !Object.values(rules).some(Boolean)) return []
  const { statements } = scanSql(sql, kind)
  const inputs = new Map<string, Parameter>()
  let anonymous = 0
  let numbered = false
  let named = false
  for (const { tokens } of statements) {
    for (const { from, word } of tokens) {
      let name: string
      if (rules.native && kind === 'mysql' && word === '?') name = '?' + ++anonymous
      else if (kind === 'postgres' && /^\$\d+$/.test(word)) {
        numbered = true
        if (!rules.native) continue
        if (!/^\$[1-9]\d*$/.test(word)) throw Error('PostgreSQL 参数编号从 $1 开始')
        name = word
      } else {
        const rule =
          word === ':' ? 'named' : word === '$' ? 'braces' : word === '[' ? 'brackets' : undefined
        if (!rule || !rules[rule]) continue
        if (word === ':' && from && /[:\p{L}\p{N}_$\]]/u.test(sql[from - 1])) continue
        const marker = patterns[rule]
        marker.lastIndex = from
        const match = marker.exec(sql)
        if (!match || (word === ':' && sql[marker.lastIndex] === '$')) continue
        name = match[0]
        named = true
      }
      const entry = inputs.get(name)
      if (entry) entry.positions.push(from)
      else inputs.set(name, { name, positions: [from] })
    }
  }
  if (inputs.size && statements.length > 1)
    throw Error('带参数的查询一次只能执行一条语句，请选中单条 SQL 再运行')
  if (numbered && named) throw Error('同一条语句请勿混用命名参数和 PostgreSQL 编号参数')
  const result = [...inputs.values()]
  if (numbered) {
    result.sort((a, b) => Number(a.name.slice(1)) - Number(b.name.slice(1)))
    if (result.some((p, i) => p.name !== '$' + (i + 1)))
      throw Error('PostgreSQL 参数编号应从 $1 开始且连续')
  }
  return result
}

export type Input = Parameter & {
  type: QueryParameter['kind'] | 'auto'
  text: string
  mode: 'value' | 'null' | 'empty'
}
export function parameterKind(input: Input): QueryParameter['kind'] {
  if (input.type !== 'auto') return input.type
  if (input.mode === 'value') {
    if (/^-?(0|[1-9]\d*)$/.test(input.text)) return 'integer'
    if (/^-?(0|[1-9]\d*)\.\d+$/.test(input.text)) return 'decimal'
    if (/^(true|false)$/i.test(input.text)) return 'boolean'
  }
  return 'text'
}
export function inputError(input: Input) {
  if (input.mode !== 'value') return ''
  const v = input.text
  if (!v) return '请填值，或选择空串或 NULL'
  switch (parameterKind(input)) {
    case 'integer':
      if (!/^[+-]?\d+$/.test(v) || v.length > 20 || BigInt(v) < -(2n ** 63n) || BigInt(v) > 2n ** 63n - 1n)
        return '请输入 64 位有符号整数，超出范围可选小数或文本'
      break
    case 'decimal':
      if (!/^[+-]?\d+(\.\d+)?$/.test(v)) return '请输入十进制数'
      break
    case 'boolean':
      if (!/^(true|false)$/i.test(v)) return '请输入 true 或 false'
      break
    case 'date':
    case 'timestamp': {
      const date = v.slice(0, 10)
      const dt = new Date(date + 'T00:00:00Z')
      if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== date)
        return '请按 YYYY-MM-DD 输入有效日期'
      if (input.type === 'date' && v !== date) return '请按 YYYY-MM-DD 输入日期'
      if (input.type === 'timestamp' && !/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(v))
        return '请按 YYYY-MM-DD HH:mm:ss 输入日期时间'
    }
  }
  return ''
}
export function binding(input: Input): QueryParameter {
  return {
    name: input.name,
    positions: input.positions,
    kind: input.mode === 'empty' ? 'text' : parameterKind(input),
    value: input.mode === 'null' ? null : input.mode === 'empty' ? '' : input.text,
  }
}

// A display-only rendering. The driver receives the template and separate typed values.
export function preview(sql: string, inputs: Input[], kind: Kind) {
  const marks = inputs
    .flatMap((input, index) =>
      input.positions.map((from) => ({
        from,
        index,
        length: input.name.startsWith('?') ? 1 : input.name.length,
      })),
    )
    .sort((a, b) => a.from - b.from)
  let end = 0
  const parts: { text: string; index?: number }[] = []
  for (const { from, index, length } of marks) {
    const input = inputs[index]
    const param = binding(input)
    let text = sql.slice(from, from + length)
    if (param.value === null) text = 'NULL'
    else if (!inputError(input)) {
      const value = kind === 'mysql' ? param.value.replaceAll('\\', '\\\\') : param.value
      text = ['text', 'date', 'timestamp'].includes(param.kind)
        ? "'" + value.replaceAll("'", "''") + "'"
        : value
    }
    parts.push({ text: sql.slice(end, from) }, { text, index })
    end = from + length
  }
  parts.push({ text: sql.slice(end) })
  return parts
}
