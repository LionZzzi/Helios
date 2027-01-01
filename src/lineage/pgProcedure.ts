import type { Token } from '../sql/scan'
import type { Table } from '../types'
import type { Supplement } from './enrich'
import { objectName, type Condition, type DiagramNode, type FieldSource, type LineageField } from './model'

function identifier(sql: string, token: Token) {
  const text = sql.slice(token.from, token.to)
  return text.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text.toLowerCase()
}

function isName(t?: Token) {
  return !!t && /^(?:[\p{L}_][\p{L}\p{N}_$]*|"(?:[^"]|"")+")$/u.test(t.word)
}

// pg_get_functiondef emits the parameter mode followed by the optional name
// and type. Never infer variables from naming conventions such as "p_".
function parameters(sql: string, header: Token[]) {
  const names: string[] = []
  const open = header.findIndex((t) => t.word === '(')
  if (open < 0) return names
  let start = open + 1
  for (let i = start; i < header.length; i++) {
    const t = header[i]
    if (!(t.word === ',' && t.depth === 1) && !(t.word === ')' && !t.depth)) continue
    if (start < i) {
      if (['IN', 'INOUT', 'OUT', 'VARIADIC'].includes(header[start].word)) start++
      const next = header[start + 1]?.word
      const named =
        start + 1 < i &&
        isName(header[start + 1]) &&
        !['DEFAULT', 'PRECISION', 'VARYING', 'WITH', 'WITHOUT'].includes(next)
      names.push(named ? identifier(sql, header[start]) : '')
    }
    if (t.word === ')') break
    start = i + 1
  }
  return names
}

export type PgStep = {
  into?: string[]
  returning?: string[]
  call?: Table
}
type Value = Pick<LineageField, 'sources' | 'conditions' | 'direct'>
type Bindings = Map<string, Value>
type Flow = 'enter' | 'next' | 'else' | 'end' | { invalidate: string[] }
type ArgumentUse = { field: LineageField; role?: Condition['role'] }
const parameter = 'parameter'

function distinct<T extends FieldSource>(sources: T[]) {
  return [
    ...new Map(
      sources.map((s) => [JSON.stringify([s.nodeId, s.column, 'role' in s && s.role]), s]),
    ).values(),
  ]
}

function mergePaths(paths: Bindings[]) {
  const merged: Bindings = new Map()
  for (const [name, first] of paths[0]) {
    const values = paths.map((path) => path.get(name))
    if (!values.every((v) => !!v)) continue
    if (values.every((v) => v === first)) merged.set(name, first)
    else
      merged.set(name, {
        sources: distinct(values.flatMap((v) => v.sources)),
        conditions: distinct(values.flatMap((v) => v.conditions ?? [])),
        direct: false,
      })
  }
  return merged
}

export class ProcedureVariables {
  readonly names: Set<string>
  readonly parameters: string[]
  readonly steps = new Map<number, PgStep>()
  readonly calls: { target: Table; args: (LineageField | undefined)[] }[] = []
  readonly uses = new Map<string, ArgumentUse[]>()
  private readonly records = new Set<string>()
  private values: Bindings = new Map()
  private readonly flow = new Map<number, Flow[]>()
  private readonly branches: { initial: Bindings; paths: Bindings[]; hasElse: boolean }[] = []

  constructor(sql: string, header: Token[]) {
    this.parameters = parameters(sql, header)
    this.names = new Set(this.parameters.filter(Boolean))
    for (const name of this.names)
      this.values.set(name, { sources: [{ nodeId: parameter, column: name }], direct: true })
  }

  // Control markers are not SQL statements. Replay them at the corresponding
  // batch position so an ELSE cannot read assignments from the THEN arm.
  control(index: number, action: Flow) {
    const actions = this.flow.get(index) ?? []
    actions.push(action)
    this.flow.set(index, actions)
  }

  invalidateInto(index: number, sql: string, tokens: Token[]) {
    let into = tokens.length - 1
    while (into >= 0 && (tokens[into].depth || tokens[into].word !== 'INTO')) into--
    if (into < 0) return
    const names: string[] = []
    let i = into + 1
    if (tokens[i]?.word === 'STRICT') i++
    while (isName(tokens[i])) {
      names.push(identifier(sql, tokens[i++]))
      if (tokens[i++]?.word !== ',') break
    }
    this.control(index, { invalidate: names })
  }

  before(index: number) {
    for (const action of this.flow.get(index) ?? []) {
      if (typeof action === 'object') this.clear(action.invalidate)
      else if (action === 'enter') {
        this.branches.push({ initial: new Map(this.values), paths: [], hasElse: false })
      } else {
        const branch = this.branches.at(-1)
        if (!branch) continue
        branch.paths.push(this.values)
        if (action === 'end') {
          // A loop may execute zero times, an IF without ELSE may fall through.
          if (!branch.hasElse) branch.paths.push(branch.initial)
          this.values = mergePaths(branch.paths)
          this.branches.pop()
        } else {
          this.values = new Map(branch.initial)
          branch.hasElse = action === 'else'
        }
      }
    }
    return this.steps.get(index)
  }

  // The first declaration shares a statement with DECLARE. Subsequent
  // declarations end at their own semicolon, before BEGIN.
  declare(sql: string, tokens: Token[]) {
    if (!isName(tokens[0]) || !tokens[1]) return
    const name = identifier(sql, tokens[0])
    this.names.add(name)
    if (tokens.some((t) => t.word === 'ROWTYPE' || t.word === 'RECORD')) this.records.add(name)
    this.values.set(name, { sources: [] })
    const start = tokens.findIndex((t) => !t.depth && (t.word === '=' || t.word === 'DEFAULT'))
    if (start >= 0) return { sql: 'SELECT ' + sql.slice(tokens[start].to, tokens.at(-1)!.to), into: [name] }
  }

  assignment(sql: string, tokens: Token[]) {
    const name = identifier(sql, tokens[0])
    const i = tokens[1]?.word === ':' ? 2 : 1
    if (!this.names.has(name) || tokens[i]?.word !== '=') return
    return { sql: 'SELECT ' + sql.slice(tokens[i].to, tokens.at(-1)!.to), into: [name] }
  }

  call(sql: string, tokens: Token[]) {
    if (
      !isName(tokens[1]) ||
      tokens[2]?.word !== '.' ||
      !isName(tokens[3]) ||
      tokens[4]?.word !== '(' ||
      tokens.at(-1)?.word !== ')'
    )
      return
    // Named notation and variadic calls require argument resolution by PG.
    if (
      tokens.some(
        (t, i) =>
          t.word === 'VARIADIC' ||
          (t.word === '=' && (tokens[i - 1]?.word === ':' || tokens[i + 1]?.word === '>')),
      )
    )
      return
    const target = { schema: identifier(sql, tokens[1]), name: identifier(sql, tokens[3]) }
    return {
      sql: tokens.length === 6 ? '' : 'SELECT ' + sql.slice(tokens[4].to, tokens.at(-1)!.from),
      call: target,
    }
  }

  // Keep parameter provenance out of the catalog graph until a unique,
  // visible caller supplies the corresponding argument.
  publish(node: DiagramNode, field: LineageField) {
    const remember = (s: FieldSource, role?: Condition['role']) => {
      if (s.nodeId !== parameter) return true
      const uses = this.uses.get(s.column) ?? []
      uses.push({ field, role })
      this.uses.set(s.column, uses)
      return false
    }
    field.sources = field.sources.filter((s) => remember(s))
    field.conditions = field.conditions?.filter((c) => remember(c, c.role))
    appendField(node, field)
  }

  // Remove PL/pgSQL-only clauses from the parser input. Keep offsets into
  // the original definition by blanking inline INTO, never reformatting SQL.
  statement(sql: string, tokens: Token[]) {
    const from = tokens[0].from
    let end = tokens.at(-1)!.to
    const top = (word: string) => tokens.findIndex((t) => !t.depth && t.word === word)
    const op = tokens.find(
      (t) => !t.depth && ['SELECT', 'UPDATE', 'INSERT', 'DELETE'].includes(t.word),
    )?.word
    const step: PgStep = {}
    if (op === 'SELECT') {
      const lock = top('FOR')
      if (lock >= 0 && ['UPDATE', 'SHARE', 'NO', 'KEY'].includes(tokens[lock + 1]?.word))
        end = tokens[lock].from
    }
    const returning = top('RETURNING')
    const into = tokens.findIndex((t, i) => !t.depth && t.word === 'INTO' && i > returning)
    if (into < 0 || (op !== 'SELECT' && returning < 0)) return { sql: sql.slice(from, end), step }
    let i = into + 1
    if (tokens[i]?.word === 'STRICT') i++
    const targets: string[] = []
    while (isName(tokens[i])) {
      const name = identifier(sql, tokens[i++])
      if (!this.names.has(name)) return
      targets.push(name)
      if (tokens[i]?.word !== ',') break
      i++
    }
    if (!targets.length || tokens[i]?.word === '.' || tokens[i]?.word === '[') return
    step.into = targets
    if (returning >= 0) {
      // Only RETURNING of explicit target columns can be tied to the
      // post-write table without interpreting an arbitrary expression.
      const refs = tokens.slice(returning + 1, into)
      if (
        i !== tokens.length ||
        !refs.length ||
        !refs.every((t, j) => (j % 2 ? t.word === ',' : isName(t)))
      )
        return
      step.returning = refs.filter((_, j) => j % 2 === 0).map((t) => identifier(sql, t))
      return { sql: sql.slice(from, tokens[returning].from), step }
    }
    const to = tokens[i - 1].to
    return {
      sql:
        sql.slice(from, tokens[into].from) +
        sql.slice(tokens[into].from, to).replace(/[^\n\r]/g, ' ') +
        sql.slice(to, end),
      step,
    }
  }

  clear(names?: string[]) {
    for (const name of names ?? []) {
      this.values.delete(name)
      if (this.records.has(name))
        for (const key of this.values.keys()) if (key.startsWith(name + '.')) this.values.delete(key)
    }
  }

  bind(names: string[], fields: (LineageField | undefined)[]) {
    this.clear(names)
    const record = names.length === 1 && this.records.has(names[0])
    if (!record && names.length !== fields.length) return false
    for (const [i, field] of fields.entries()) {
      if (!field) continue
      const key = record ? names[0] + '.' + field.name : names[i]
      this.values.set(key, field)
    }
    return fields.every(Boolean)
  }

  // Resolve the parser's transient variable input before publishing fields.
  // The graph links the original catalog columns directly to the procedure,
  // without adding fake tables or exposing variables as physical columns.
  resolve(field: LineageField, locals: DiagramNode): LineageField | undefined {
    const sources: FieldSource[] = []
    const conditions: Condition[] = []
    let direct = field.direct
    for (const source of field.sources) {
      if (source.nodeId !== locals.id) {
        sources.push(source)
        continue
      }
      const value = this.values.get(source.column)
      if (!value) return
      sources.push(...value.sources)
      conditions.push(...(value.conditions ?? []))
      if (!value.direct) direct = false
    }
    for (const c of field.conditions ?? []) {
      if (c.nodeId !== locals.id) {
        conditions.push(c)
        continue
      }
      const value = this.values.get(c.column)
      if (!value) continue
      for (const source of value.sources) conditions.push({ ...source, role: c.role })
      conditions.push(...(value.conditions ?? []))
    }
    return { ...field, direct, sources: distinct(sources), conditions: distinct(conditions) }
  }
}

export function appendField(node: DiagramNode, field: LineageField) {
  const name = field.name
  let index = 1
  while (node.fields.some((f) => f.name === field.name)) field.name = name + ' · ' + ++index
  node.fields.push(field)
}

type Routine = { node: DiagramNode; table: Table; variables?: ProcedureVariables }

// Defer linking until all definitions have been scanned. Collect the uses
// first so A -> B -> C works in any scan order, without recursive expansion.
export function linkCalls(graph: Supplement, procedures: Routine[]) {
  const bindings: { source: FieldSource; callee: ProcedureVariables; name: string }[] = []
  for (const { node, variables } of procedures) {
    if (!variables) continue
    for (const { target, args } of variables.calls) {
      const candidates = procedures.filter(
        (p) => p.table.schema === target.schema && p.table.name === target.name,
      )
      const callee = candidates[0]
      if (
        candidates.length !== 1 ||
        !callee.variables ||
        callee.node === node ||
        args.length !== callee.variables.parameters.length
      ) {
        graph.warnings.push(
          objectName(node) + ' · CALL ' + target.schema + '.' + target.name + ' 无法唯一核对，未展开',
        )
        continue
      }
      if (!graph.edges.some((e) => e.from === node.id && e.to === callee.node.id))
        graph.edges.push({ from: node.id, to: callee.node.id, evidence: [objectName(node) + ' · CALL'] })
      for (const [i, field] of args.entries()) {
        const name = callee.variables.parameters[i]
        if (!field || !name) continue
        field.name = 'CALL ' + target.name + '.' + name
        delete field.ranges
        variables.publish(node, field)
        bindings.push({ source: { nodeId: node.id, column: field.name }, callee: callee.variables, name })
      }
    }
  }
  for (const { source, callee, name } of bindings)
    for (const { field, role } of callee.uses.get(name) ?? []) {
      if (role) (field.conditions ??= []).push({ ...source, role })
      else field.sources.push(source)
    }
}
