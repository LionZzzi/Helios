import { scanSql } from '../sql/scan'
import type { Kind, Table } from '../types'
import type { Supplement } from './enrich'
import { objectName, type DiagramNode, type LineageResult } from './model'
import { resolveWrites } from './projections'
import { projectColumns } from './views'

const supported = new Set(['WITH', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'])
const control = new Set(['IF', 'ELSIF', 'ELSEIF', 'ELSE', 'WHILE', 'LOOP', 'REPEAT', 'FOR', 'WHEN', 'CASE'])
const boundaries = new Set(['THEN', 'ELSE', 'LOOP', 'DO', 'REPEAT'])
const dynamic = new Set(['PREPARE', 'EXECUTE', 'DEALLOCATE'])

// Work on tokens so quoted data, comments and prepared SQL cannot create edges.
// Split statements before analysis: a conditional write is not an unconditional
// replacement of a table read by the next statement.
export function procedureStatements(ddl: string, kind: Kind) {
  let statements = scanSql(ddl, kind).statements
  const parts: string[] = []
  const warnings = new Set<string>()
  if (kind === 'postgres') {
    const header = statements[0]?.tokens ?? []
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
      statements = scanSql(ddl, kind).statements
    }
  }
  for (const { tokens, end } of statements) {
    let start = 0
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
    if (control.has(tokens[start]?.word)) {
      warnings.add('含控制流，仅展示可能执行的静态语句')
      // Do not extract subqueries from a branch condition or treat text in
      // an EXECUTE expression as a statement.
      const boundary = tokens.findIndex((t, i) => i >= start && !t.depth && boundaries.has(t.word))
      if (boundary === -1) continue
      start = boundary + 1
      if (tokens[start]?.word === 'BEGIN') start++
    }
    const first = tokens[start]
    if (!first || first.word === 'END') continue
    if (supported.has(first.word)) parts.push(ddl.slice(first.from, end))
    else if (dynamic.has(first.word)) warnings.add('动态 SQL 未展开')
    else warnings.add('部分过程语句或控制流未展开')
  }
  return { parts, warnings }
}

export async function attachStatement(
  graph: Supplement,
  procedure: DiagramNode,
  result: LineageResult,
  load: (table: Table) => Promise<DiagramNode>,
) {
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
  if (incomplete) return false
  const nodes = resolveWrites(
    result.nodes.map((n) => ({
      ...n,
      metadata: (n.write ? target : inputs.get(n.id))?.metadata,
    })),
  )
  const output = nodes.find((n) => n.write || n.kind === 'result')
  if (!output || output.positional || result.statements?.some((s) => s.issue)) return false
  // An implicit INSERT can become verifiable once catalog columns are loaded.
  // Other parser warnings must not silently become confirmed field paths.
  const deferred = result.nodes.some((n) => n.positional)
  if (result.warnings.length > (deferred ? 1 : 0)) return false
  if (output.write === 'DELETE' || output.write === 'TRUNCATE') return true
  // The destination's other catalog columns are not outputs of this statement.
  output.metadata = undefined
  const fields = projectColumns(nodes, inputs, output)
  const columns = target?.metadata?.columns
  if (!fields || (columns && fields.some((f) => !columns.some((c) => c.name === f.name)))) return false
  for (const field of fields) {
    const name = field.name
    let index = 1
    while (procedure.fields.some((f) => f.name === field.name)) field.name = name + ' · ' + ++index
    procedure.fields.push(field)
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
  return true
}
