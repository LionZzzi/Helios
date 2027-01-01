import { MySQL, PostgreSQL } from '@codemirror/lang-sql'
import { escapeName } from './completion'
import type { Kind, Table } from '../types'
import { group, type Part } from './context'
import { addLocalTables } from './localTables'
import { findField, key, loadMetadata, type Field, type Metadata, type Target } from './metadata'
import { scanSql, type SqlRange } from './scan'
import { commaList, scopeAt, type Scope, type Source } from './scope'

export type CatalogDefinition = { table: Table; column?: string }
export type Definition = SqlRange | CatalogDefinition
export type Insight = SqlRange & {
  title: string
  detail?: string
  note?: string
  definition?: Definition
  issue?: 'error' | 'warning'
  fixes?: string[]
}

function syntaxWords(dialect: typeof MySQL) {
  const { keywords, types } = dialect.spec
  const words = new Set([keywords, types, 'true false null interval'].join(' ').toUpperCase().split(/\s+/))
  // The dialect's completion vocabulary includes common non-reserved column names.
  for (const name of ['ID', 'NAME', 'STATE', 'VALUE', 'TYPE', 'NUMBER', 'PASSWORD']) words.delete(name)
  return words
}
const keywords = { mysql: syntaxWords(MySQL), postgres: syntaxWords(PostgreSQL) }
const clauses = new Set(
  'SELECT FROM JOIN ON WHERE GROUP ORDER HAVING LIMIT OFFSET RETURNING SET INTO UPDATE VALUES USING WINDOW'.split(
    ' ',
  ),
)
const expressions = new Set('SELECT ON WHERE GROUP ORDER HAVING RETURNING SET VALUES'.split(' '))
const commands = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE'])

// Suggest only a single edit (including a transposition). Never rewrite the
// document implicitly, and don't rank every name in a very large schema.
function closeTo(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i)
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1)
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  )
}

function suggestions(name: string, values: Iterable<string>, kind: Kind) {
  const fixes = new Set<string>()
  if (name.length < 2 || name.length > 128) return []
  const lower = name.toLowerCase()
  let remaining = 5000
  for (const value of values) {
    if (!remaining-- || fixes.size === 3) break
    if (closeTo(lower, value.toLowerCase())) fixes.add(identifier(value, kind))
  }
  return [...fixes]
}

function identifier(value: string, kind: Kind) {
  return escapeName(value, { kind, quoted: false })
}

type Report = (token: SqlRange, info: Omit<Insight, keyof SqlRange>) => void

// Check unfinished SQL directly on the tolerant token stream. It also works
// before an AST can be produced, without sending partial statements to a server.
function syntax(parts: Part[], end: number, report: Report) {
  const fail = (token: Part, title: string, fix?: string) =>
    report(token, { issue: 'error', title, fixes: fix ? [fix] : undefined })
  const first = parts[0]
  if (!first) return
  if (!commands.has(first.word) && first.word.length >= 4) {
    const match = [...commands].find((w) => w.length >= 6 && closeTo(first.word, w))
    if (match) fail(first, '语句开头可能拼写有误', match)
  }
  const groups = [parts]
  while (groups.length) {
    const list = groups.pop()!
    for (const [i, t] of list.entries()) {
      const next = list[i + 1]
      if (t.items) {
        if (t.to > end) fail({ ...t, to: t.from + 1 }, '左括号未闭合，缺少 )')
        groups.push(t.items)
      } else if (t.word === ')') fail(t, '多余的右括号')
      if (!commands.has(list[0]?.word)) continue
      if (
        t.word === ',' &&
        (!next || [',', 'FROM', 'WHERE', 'ORDER', 'GROUP', 'HAVING', 'LIMIT'].includes(next.word))
      )
        fail(t, '逗号后缺少表达式')
      if (t.word === 'SELECT' && (!next || ['FROM', ',', 'WHERE'].includes(next.word)))
        fail(t, 'SELECT 后缺少查询列')
      if (
        (['FROM', 'JOIN', 'INTO'].includes(t.word) || (t.word === 'UPDATE' && i === 0)) &&
        (!next || ['WHERE', 'JOIN', 'ORDER', 'GROUP', 'ON', 'SET'].includes(next.word))
      )
        fail(t, t.word + ' 后缺少表名')
      if (
        ['WHERE', 'AND', 'OR', 'ON', 'HAVING', 'SET', 'BY', 'AS', '=', '+', '-', '/', '>', '<'].includes(
          t.word,
        ) &&
        !next
      )
        fail(t, t.word + ' 后缺少表达式')
      if (
        ['FORM', 'FRM', 'FOM', 'FRMO', 'FRO'].includes(t.word) &&
        i > 1 &&
        next?.name &&
        !list.some((p) => p.word === 'FROM')
      )
        fail(t, '是否要使用 FROM？', 'FROM')
      if (['WHRE', 'WHER', 'WEHRE', 'WHREE'].includes(t.word) && i > 1 && next?.name)
        fail(t, '是否要使用 WHERE？', 'WHERE')
      if (
        ['WHERE', 'ON', 'AND', 'OR', '=', 'HAVING'].includes(t.word) &&
        ['WHERE', 'ORDER', 'GROUP', 'LIMIT', 'RETURNING', 'AND', 'OR'].includes(next?.word)
      )
        fail(t, t.word + ' 后缺少表达式')
    }
  }
}

function inspectBlock(body: Part[], scope: Scope, meta: Metadata, kind: Kind, report: Report) {
  if (!commands.has(body[0]?.word)) return
  const { sources, own, output } = scope
  const norm = (s: string) => key(s, kind)
  const nameOf = (s: Source) => (s.physical && s.schema ? s.schema + '.' + s.table.name : s.table.name)
  const declarations = new Set<Part>()
  const refs = new Map<string, Source | null>()
  const positions = new Map(body.map((p, i) => [p, i]))
  const distinctFrom = (i: number) => body[i]?.word === 'FROM' && body[i - 1]?.word === 'DISTINCT'
  const complete = (s: Source) => !s.physical || meta.checked.has(norm(s.schema))
  const destination = (s: Source, f?: Field): Definition | undefined => {
    if (f?.definition) return f.definition
    if (!s.physical || !s.schema || !s.known) return s.table.definition
    return { table: { name: s.table.name, schema: s.schema }, column: f?.name }
  }
  function relation(token: Part, source: Source, alias = false) {
    const { table } = source
    const label = nameOf(source)
    const fields = table.fields
      .slice(0, 5)
      .map((f) => f.name)
      .join('、')
    report(token, {
      title: alias ? source.ref + ' → ' + label : label,
      detail: [
        source.physical ? '表 / 视图' : table.note,
        table.fields.length + ' 列',
        fields + (table.fields.length > 5 ? '…' : ''),
      ]
        .filter(Boolean)
        .join(' · '),
      note: source.physical ? table.note : undefined,
      definition: alias ? source.alias : destination(source),
    })
  }
  for (const s of sources) {
    const ref = norm(s.ref)
    refs.set(ref, refs.has(ref) ? null : s)
  }
  if (
    kind === 'postgres' &&
    body[0].word === 'INSERT' &&
    own.length &&
    body.some((t) => t.word === 'CONFLICT')
  )
    refs.set('excluded', { ...own[0], ref: 'excluded', alias: undefined })
  for (const s of own) {
    const token = s.token
    declarations.add(token)
    if (s.alias) declarations.add(s.alias)
    const index = positions.get(token)!
    if (body[index - 1]?.word === '.') declarations.add(body[index - 2])
    if (token.items) {
      if (s.alias) relation(s.alias, s)
    } else if (s.known) {
      relation(token, s)
      if (s.alias) relation(s.alias, s)
    } else if (s.physical && complete(s)) {
      report(token, {
        issue: 'warning',
        title: '可见目录中未找到表或视图「' + s.table.name + '」',
        detail: s.schema,
        fixes: suggestions(s.table.name, meta.tables.get(norm(s.schema))!.keys(), kind),
      })
    }
  }

  function field(source: Source, name: string) {
    return findField(source.table, name, kind)
  }
  function* fieldNames(candidates: Source[]) {
    for (const s of candidates) for (const f of s.table.fields) yield f.name
  }
  function column(t: Part, candidates: Source[], qualified: boolean) {
    const name = t.name!
    let matches = candidates.filter((s) => field(s, name))
    if (!qualified && matches.some((s) => own.includes(s))) matches = matches.filter((s) => own.includes(s))
    if (matches.length === 1) {
      const s = matches[0]
      const f = field(s, name)!
      report(t, {
        title: nameOf(s) + '.' + f.name,
        detail: f.ty || s.table.note || '字段',
        note: f.note,
        definition: destination(s, f),
      })
    } else if (matches.length > 1) {
      if (body.some((p) => p.word === 'USING' || p.word === 'NATURAL')) return
      const fixes = matches.slice(0, 5).flatMap((s) => {
        const duplicate = refs.get(norm(s.ref)) === null
        if (
          duplicate &&
          (s.alias ||
            !s.schema ||
            matches.some((other) => other !== s && other.schema === s.schema && other.ref === s.ref))
        )
          return []
        const prefix = duplicate ? identifier(s.schema, kind) + '.' : ''
        return [prefix + identifier(s.ref, kind) + '.' + identifier(field(s, name)!.name, kind)]
      })
      report(t, {
        issue: 'warning',
        title: '字段「' + name + '」有多个来源',
        detail: '请用表名或别名限定字段',
        fixes,
      })
    } else if (
      candidates.length &&
      candidates.every((s) => s.known && s.table.fields.length && complete(s))
    ) {
      if (!qualified && keywords[kind].has(t.word)) return
      report(t, {
        issue: 'warning',
        title: '未找到字段「' + name + '」',
        detail: candidates.map(nameOf).join('、'),
        fixes: suggestions(name, fieldNames(candidates), kind),
      })
    }
  }

  const aliases = new Map<string, Field>()
  for (const f of output) {
    const t = f.definition
    if (!t) continue
    const i = positions.get(t) ?? -1
    if (i <= 0 || ['SELECT', 'ALL', 'DISTINCT', ',', '.'].includes(body[i - 1].word)) continue
    aliases.set(norm(f.name), f)
    declarations.add(t)
    report(t, { title: f.name, detail: '输出列别名' })
  }
  const groups = [{ tokens: body, clause: '' }]
  while (groups.length) {
    let { tokens, clause } = groups.pop()!
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      const prev = tokens[i - 1]
      const next = tokens[i + 1]
      if (declarations.has(t)) continue
      if (t.items) {
        if (['SELECT', 'WITH'].includes(t.items[0]?.word)) continue
        groups.push({ tokens: t.items, clause: clause === 'INTO' ? 'SELECT' : clause })
        continue
      }
      if (tokens === body && clauses.has(t.word) && !distinctFrom(i)) {
        clause = t.word
        continue
      }
      if (
        !t.name ||
        !expressions.has(clause) ||
        prev?.word === '.' ||
        next?.items ||
        ['AS', 'COLLATE', ':', '@', '{', 'OVER'].includes(prev?.word) ||
        t.name.startsWith('$')
      )
        continue
      if (next?.word === '.') {
        const schema = tokens[i + 3]?.word === '.' ? t.name : undefined
        if (schema) i += 2
        const owner = tokens[i],
          member = tokens[i + 2]
        if (!owner.name || tokens[i + 3]?.items) continue
        const ref = norm(owner.name)
        const s = schema
          ? sources.find((source) => norm(source.ref) === ref && norm(source.schema) === norm(schema))
          : refs.get(ref)
        if (s === null) {
          report(owner, {
            issue: 'warning',
            title: '表名「' + owner.name + '」有多个来源',
            detail: '请用完整名称或不同的别名限定字段',
          })
        } else if (!s) {
          if (own.length && !schema && member?.name && own.every((s) => s.known))
            report(owner, {
              issue: 'warning',
              title: '未找到表或别名「' + owner.name + '」',
              fixes: sources.slice(0, 4).map((r) => identifier(r.ref, kind)),
            })
        } else if (s.known) {
          relation(owner, s, !!s.alias)
          if (member?.name) column(member, [s], true)
        }
        i += 2
      } else {
        const alias = aliases.get(norm(t.name))
        if (
          alias &&
          (clause === 'ORDER' || clause === 'GROUP' || (kind === 'mysql' && clause === 'HAVING'))
        ) {
          report(t, { title: alias.name, detail: '输出列别名', definition: alias.definition })
        } else column(t, sources, false)
      }
    }
  }
}

export async function inspectSql(
  sql: string,
  kind: Kind,
  target?: Target,
  onSyntax?: (problems: Insight[]) => void,
  stale?: () => boolean,
) {
  const { statements, unclosed } = scanSql(sql, kind, 0)
  const items = new Map<number, Insight>()
  const report: Report = ({ from, to }, info) => {
    if (!items.get(from)?.issue) items.set(from, { from, to, ...info })
  }
  if (unclosed) report(unclosed, { issue: 'error', title: unclosed.message })
  const blocks = statements.map((s) => group(sql, s.tokens, kind))
  const queries = blocks.filter((b) => commands.has(b[0]?.word))
  for (const parts of blocks) syntax(parts, sql.length, report)
  const sorted = () => [...items.values()].sort((a, b) => a.from - b.from)
  if (queries.length) {
    // Local errors are useful even when catalog access takes several seconds.
    if (target && items.size && onSyntax) onSyntax(sorted())
    const c = { kind, from: -1, table: false, qualifiers: [], tokens: queries[0], block: queries[0] }
    const meta = await loadMetadata(c, target, queries)
    if (stale?.()) return []
    addLocalTables({ sql, kind, statements }, meta)
    for (const tokens of queries) {
      scopeAt({ ...c, tokens, block: tokens, clause: undefined }, meta, (scope, body) =>
        inspectBlock(body, scope, meta, kind, report),
      )
    }
  }
  return sorted()
}

// Match a top-level field declaration, never a constraint or a name in a comment.
export function ddlField(sql: string, kind: Kind, column: string) {
  const statement = scanSql(sql, kind, 0).statements[0]
  if (!statement) return
  const parts = group(sql, statement.tokens, kind)
  if (parts[0]?.word !== 'CREATE' || parts[1]?.word !== 'TABLE') return
  const fields = parts.find((t) => t.items)?.items ?? []
  return commaList(fields)
    .map((item) => item[0])
    .find((t) => t?.name && key(t.name, kind) === key(column, kind))
}
