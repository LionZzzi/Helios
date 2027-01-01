import { group, tableTerms, type Part } from '../sql/context'
import { scanSql } from '../sql/scan'
import { commaList } from '../sql/scope'
import type { DiagramNode, LineageDialect, LineageResult, SqlRange } from './model'

// Positions belong to one document. Never put them on graph rows where they
// could point into a different definition or into the user's SQL draft.
export type SourcePosition = SqlRange & { nodeId: string; column?: string; hitTo?: number; write?: boolean }
export type Definition = { sql: string; positions: SourcePosition[] }

function position(sql: string, token: Part, nodeId: string, column?: string): SourcePosition {
  const { from, to } = token
  return { from, to, line: sql.slice(0, from).split('\n').length, nodeId, column }
}

export function tableDefinition(sql: string, dialect: LineageDialect, node: DiagramNode): Definition {
  const tokens = scanSql(sql, dialect, 0).statements[0]?.tokens ?? []
  const parts = group(sql, tokens, dialect)
  const columns = parts.find((t) => t.items)?.items ?? []
  const names = new Set(node.metadata?.columns.map((c) => c.name))
  const positions: SourcePosition[] = []
  for (const [token] of commaList(columns)) {
    if (token?.name && names.has(token.name)) positions.push(position(sql, token, node.id, token.name))
  }
  return { sql, positions }
}

// Restrict name matching to actual FROM/JOIN/write targets. Comments, string
// literals and objects with the same unqualified name must not trigger a jump.
export function objectPositions(sql: string, dialect: LineageDialect, nodes: DiagramNode[]) {
  const positions: SourcePosition[] = []
  const blocks = scanSql(sql, dialect, 0).statements.map(({ tokens }) => group(sql, tokens, dialect))
  for (const parts of blocks) {
    for (const { token, namespace, call } of tableTerms(parts, -1)) {
      if (!token.name || call) continue
      const matches = nodes.filter(
        (n) =>
          n.name === token.name &&
          (!namespace || namespace === (n.schema ?? n.database ?? n.catalogSchema)),
      )
      if (matches.length === 1) {
        const intro = parts[parts.indexOf(token) - (namespace ? 3 : 1)]?.word
        positions.push({
          ...position(sql, token, matches[0].id),
          write: intro === 'INTO' || intro === 'UPDATE',
        })
      }
    }
    for (const [i, part] of parts.entries()) {
      if (part.items) blocks.push(part.items)
      if (!part.name || !['WITH', ',', 'RECURSIVE'].includes(parts[i - 1]?.word)) continue
      let j = i + (parts[i + 1]?.items ? 2 : 1)
      if (parts[j++]?.word !== 'AS') continue
      if (parts[j]?.word === 'NOT') j++
      if (parts[j]?.word === 'MATERIALIZED') j++
      if (!parts[j]?.items) continue
      const ctes = nodes.filter((n) => n.kind === 'cte' && n.name === part.name)
      if (ctes.length === 1)
        positions.push({ ...position(sql, part, ctes[0].id), hitTo: part.to, to: parts[j].to })
    }
  }
  // Prefer the declaration over a later FROM reference when selecting a CTE.
  return positions.sort((a, b) => a.from - b.from)
}

// A definition can have a CREATE prefix and routines contain multiple
// independently parsed statements. Map their local offsets to the original.
export function indexStatement(
  doc: Definition,
  dialect: LineageDialect,
  sql: string,
  offset: number,
  owner: DiagramNode,
  sources: DiagramNode[],
  parsed?: LineageResult,
  firstField = 0,
) {
  const ranges = objectPositions(sql, dialect, sources)
  for (const ref of parsed?.nodes ?? []) {
    if (ref.kind !== 'table' || ref.write) continue
    const schema = ref.schema ?? ref.database
    const matches = sources.filter((n) => n.name === ref.name && (!schema || n.schema === schema))
    if (matches.length !== 1) continue
    for (const field of ref.fields) {
      for (const range of field.ranges ?? [])
        ranges.push({ ...range, nodeId: matches[0].id, column: field.name })
    }
  }
  for (const field of owner.fields.slice(firstField)) {
    for (const range of field.ranges ?? []) ranges.push({ ...range, nodeId: owner.id, column: field.name })
    delete field.ranges
  }
  if (offset < 0) return
  const lines = doc.sql.slice(0, offset).split('\n').length - 1
  for (const r of ranges)
    doc.positions.push({
      ...r,
      from: offset + r.from,
      to: offset + r.to,
      hitTo: r.hitTo === undefined ? undefined : offset + r.hitTo,
      line: lines + r.line,
    })
}

export function atPosition(positions: SourcePosition[], pos: number) {
  // A precise input reference wins over the containing projection.
  return positions
    .filter((r) => r.from <= pos && pos < (r.hitTo ?? r.to))
    .sort((a, b) => a.to - a.from - (b.to - b.from))[0]
}
