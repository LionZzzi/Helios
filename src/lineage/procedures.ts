import { scanSql } from '../sql/scan'
import type { Kind, Table } from '../types'
import type { Supplement } from './enrich'
import { objectName, type DiagramNode, type LineageResult } from './model'
import { resolveWrites } from './projections'
import { projectColumns } from './views'
import { appendField, ProcedureVariables, type PgStep } from './pgProcedure'

const supported = new Set(['WITH', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'])
const control = new Set(['IF', 'ELSIF', 'ELSEIF', 'ELSE', 'WHILE', 'LOOP', 'REPEAT', 'FOR', 'WHEN', 'CASE'])
const boundaries = new Set(['THEN', 'ELSE', 'LOOP', 'DO', 'REPEAT'])
const dynamic = new Set(['PREPARE', 'EXECUTE', 'DEALLOCATE'])

// Work on tokens so quoted data, comments and prepared SQL cannot create edges.
// Split statements before analysis: a conditional write is not an unconditional
// replacement of a table read by the next statement.
export function procedureStatements(ddl: string, kind: Kind, offsets?: number[]) {
  let base = 0
  let statements = scanSql(ddl, kind).statements
  const parts: string[] = []
  const warnings = new Set<string>()
  let variables: ProcedureVariables | undefined
  if (kind === 'postgres') {
    const header = statements[0]?.tokens ?? []
    variables = new ProcedureVariables(ddl, header)
    const after = (name: string) => {
      const i = header.findIndex((t) => !t.depth && t.word === name)
      return i < 0 ? undefined : header[i + 1]
    }
    const language = after('LANGUAGE')?.word
    if (language !== 'SQL' && language !== 'PLPGSQL')
      return { parts, warnings: new Set(['仅支持 SQL 和 PL/pgSQL 过程体']) }
    const token = after('AS')
    if (token) {
      const literal = ddl.slice(token.from, token.to)
      const tag = literal.match(/^\$(?:[a-z_]\w*)?\$/i)?.[0]
      if (tag && literal.endsWith(tag)) ddl = literal.slice(tag.length, -tag.length)
      else if (literal.startsWith("'") && literal.endsWith("'"))
        ddl = literal.slice(1, -1).replaceAll("''", "'")
      else return { parts, warnings: new Set(['未识别存储过程正文']) }
      // Single-quoted bodies can expand escapes, so only expose exact spans.
      base = tag ? token.from + tag.length : literal.length === ddl.length + 2 ? token.from + 1 : -1
      statements = scanSql(ddl, kind).statements
    }
  }
  function add(sql: string, offset: number, step?: PgStep) {
    if (step) variables?.steps.set(parts.length, step)
    offsets?.push(base < 0 || offset < 0 ? -1 : base + offset)
    parts.push(sql)
  }
  let declaring = false
  for (const { tokens, end } of statements) {
    let start = 0
    if (variables) {
      if (tokens[0].word === 'DECLARE') {
        declaring = true
        start++
      }
      if (tokens[start]?.word === 'BEGIN') declaring = false
      if (declaring) {
        const init = variables.declare(ddl, tokens.slice(start))
        if (init) add(init.sql, -1, { into: init.into })
        continue
      }
    }
    if (tokens[0].word === 'CREATE' && tokens.some((t) => t.word === 'PROCEDURE')) {
      const args = tokens.findIndex((t) => !t.depth && t.word === ')')
      start = tokens.findIndex(
        (t, i) =>
          i > args &&
          !t.depth &&
          (t.word === 'BEGIN' || supported.has(t.word) || dynamic.has(t.word) || control.has(t.word)),
      )
      if (start < 0) {
        warnings.add('未识别存储过程正文')
        continue
      }
    }
    if (tokens[start].word === 'BEGIN') start++
    if (tokens[start]?.word === 'ATOMIC') start++
    if (tokens[start]?.word === 'END' && ['IF', 'LOOP', 'CASE'].includes(tokens[start + 1]?.word))
      variables?.control(parts.length, 'end')
    if (control.has(tokens[start]?.word)) {
      warnings.add('含控制流，仅展示可能执行的静态语句')
      // Do not extract subqueries from a branch condition or treat text in
      // an EXECUTE expression as a statement.
      const boundary = tokens.findIndex((t, i) => i >= start && !t.depth && boundaries.has(t.word))
      if (boundary === -1) continue
      const head = tokens[start].word
      variables?.control(
        parts.length,
        head === 'ELSE' ? 'else' : ['ELSIF', 'ELSEIF', 'WHEN'].includes(head) ? 'next' : 'enter',
      )
      start = boundary + 1
      if (tokens[start]?.word === 'BEGIN') start++
    }
    const first = tokens[start]
    if (!first || first.word === 'END') continue
    if (variables && first.word === 'CALL') {
      const call = variables.call(ddl, tokens.slice(start))
      if (!call) warnings.add('CALL 未限定模式或参数形式不支持，未展开')
      else if (call.sql) add(call.sql, -1, { call: call.call })
      else variables.calls.push({ target: call.call, args: [] })
      continue
    }
    const assignment = variables?.assignment(ddl, tokens.slice(start))
    if (assignment) add(assignment.sql, -1, { into: assignment.into })
    else if (supported.has(first.word)) {
      if (!variables) add(ddl.slice(first.from, end), first.from)
      else {
        const part = variables.statement(ddl, tokens.slice(start))
        if (part) add(part.sql, first.from, part.step)
        else {
          variables.invalidateInto(parts.length, ddl, tokens.slice(start))
          warnings.add('部分过程变量或返回列无法核对')
        }
      }
    } else if (variables && first.word === 'RAISE') continue
    else if (dynamic.has(first.word)) {
      variables?.invalidateInto(parts.length, ddl, tokens.slice(start))
      warnings.add('动态 SQL 未展开')
    } else warnings.add('部分过程语句或控制流未展开')
  }
  return { parts, warnings, variables }
}

export async function attachStatement(
  graph: Supplement,
  procedure: DiagramNode,
  result: LineageResult | undefined,
  load: (table: Table) => Promise<DiagramNode>,
  variables?: ProcedureVariables,
  step?: PgStep,
) {
  // Only a statement-level failure invalidates every assigned variable.
  // bind() handles partially verified projections by ordinal.
  function failed() {
    variables?.clear(step?.into)
    return false
  }
  if (!result) return failed()
  const inputs = new Map<string, DiagramNode>()
  let target: DiagramNode | undefined
  let incomplete = false
  for (const ref of result.nodes) {
    if (ref.kind !== 'table' && ref.kind !== 'view') continue
    const table = await load({ schema: ref.schema || ref.database || procedure.schema!, name: ref.name })
    if (!table.metadata) {
      incomplete = true
      continue
    }
    const from = ref.write ? procedure.id : table.id
    const to = ref.write ? table.id : procedure.id
    if (!graph.edges.some((e) => e.from === from && e.to === to))
      graph.edges.push({ from, to, evidence: [objectName(procedure) + ' · ' + (ref.write || '读取')] })
    if (ref.write) target = table
    else inputs.set(ref.id, table)
  }
  if (incomplete) return failed()
  const locals = result.nodes.find((n) => n.kind === 'procedure')
  if (locals) {
    // A bare name shared by a parameter and a visible column is ambiguous.
    for (const f of locals.fields)
      if ([...inputs.values()].some((n) => n.metadata?.columns.some((c) => c.name === f.name)))
        f.issue = '过程变量与字段同名'
    inputs.set(locals.id, locals)
  }
  const nodes = resolveWrites(
    result.nodes.map((n) => ({
      ...n,
      metadata: (n.write ? target : inputs.get(n.id))?.metadata,
    })),
  )
  const output = nodes.find((n) => n.write || n.kind === 'result')
  if (!output || output.positional || result.statements?.some((s) => s.issue)) return failed()
  // An implicit INSERT can become verifiable once catalog columns are loaded.
  // Other parser warnings must not silently become confirmed field paths.
  const deferred = result.nodes.some((n) => n.positional)
  if (result.warnings.length > (deferred ? 1 : 0)) return failed()
  if ((output.write === 'DELETE' && !step?.returning) || output.write === 'TRUNCATE') return true
  // The destination's other catalog columns are not outputs of this statement.
  output.metadata = undefined
  const fields = projectColumns(nodes, inputs, output)?.map((field) =>
    field && locals && variables ? variables.resolve(field, locals) : field,
  )
  const columns = target?.metadata?.columns
  if (!fields) return failed()
  if (variables && step?.call) {
    variables.calls.push({ target: step.call, args: fields })
    return fields.every(Boolean)
  }
  if (variables && step?.into) {
    if (!step.returning) return variables.bind(step.into, fields)
    if (!target || !columns) return failed()
    const returned = step.returning.map((name) =>
      columns.some((c) => c.name === name)
        ? { name, expression: name, direct: true, sources: [{ nodeId: target.id, column: name }] }
        : undefined,
    )
    if (!variables.bind(step.into, returned)) incomplete = true
    if (returned.some(Boolean) && !graph.edges.some((e) => e.from === target.id && e.to === procedure.id))
      graph.edges.push({
        from: target.id,
        to: procedure.id,
        evidence: [objectName(procedure) + ' · RETURNING'],
      })
  }
  if (!variables && fields.some((f) => !f || (columns && !columns.some((c) => c.name === f.name))))
    return false
  for (const field of fields) {
    if (!field || (columns && !columns.some((c) => c.name === field.name))) {
      incomplete = true
      continue
    }
    const name = field.name
    if (variables) variables.publish(procedure, field)
    else appendField(procedure, field)
    if (!target) continue
    let dest = target.fields.find((f) => f.name === name)
    if (!dest) {
      dest = { name, expression: name, sources: [], transformation: '直传' }
      target.fields.push(dest)
    }
    dest.sources.push({ nodeId: procedure.id, column: field.name })
    if (dest.sources.length > 1) dest.transformation = '合并'
  }
  for (const n of nodes) if (n.criteria) (procedure.criteria ??= []).push(...n.criteria)
  return !incomplete
}
