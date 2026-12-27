import mysql from 'node-sql-parser/build/mysql.js'
import postgresql from 'node-sql-parser/build/postgresql.js'
import type { AST, Create, Select } from 'node-sql-parser/build/mysql.js'
import type { LineageDialect, LineageEdge, LineageField, LineageNode, LineageResult } from './model'

// 5.4 的两个方言共用类型声明，但视图、标识符和 WITH 的实际结构不同。
type Relation = { db?: string | null; schema?: string; table?: string; view?: string }
type CreateAs = Create & { view?: Relation; select?: Select; columns?: unknown[] }
type Input = Relation & {
  type?: string
  as?: string
  expr?: { ast?: Select; expr?: Input[] }
  join?: string
  joins?: Input[]
  on?: unknown
  using?: unknown[]
}
type Binding = { names: string[]; node?: LineageNode }
type Scope = Binding[][]

function identifier(value: unknown): string {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  const id = value as { value?: unknown; column?: unknown; expr?: unknown }
  return identifier(id.value ?? id.column ?? id.expr)
}

function inputs(from: Input | Input[] | null): Input[] {
  if (!from) return []
  if (Array.isArray(from)) return from.flatMap(inputs)
  const group = Array.isArray(from.expr) ? from.expr : from.expr?.expr
  if (!group) return [from]
  const list = [...inputs(group), ...inputs(from.joins ?? [])]
  const last = list.at(-1)
  if (last && from.on) list[list.length - 1] = { ...last, on: [last.on, from.on] }
  return list
}

function resolve(scope: Scope, qualifier: string) {
  for (const level of scope) {
    if (!qualifier && level.length) return level
    const matches = level.filter(({ names }) => names.includes(qualifier))
    if (matches.length) return matches
    const folded = level.filter(({ names }) =>
      names.some((n) => n.toLowerCase() === qualifier.toLowerCase()),
    )
    if (folded.length) return folded
  }
  return []
}

function addSource(field: LineageField, nodeId: string, column: string) {
  if (!field.sources.some((s) => s.nodeId === nodeId && s.column === column))
    field.sources.push({ nodeId, column })
}

function merge(field: LineageField, other: LineageField, separator: string) {
  field.direct = false
  if (other.expression !== field.expression) field.expression += separator + other.expression
  for (const { nodeId, column } of other.sources) addSource(field, nodeId, column)
  if (other.unresolved) field.unresolved = [...new Set([...(field.unresolved ?? []), ...other.unresolved])]
}

export function analyze(sql: string, dialect: LineageDialect): LineageResult {
  const parser = dialect === 'mysql' ? new mysql.Parser() : new postgresql.Parser()
  const options = { database: dialect === 'mysql' ? 'mysql' : 'postgresql', trimQuery: false }
  let statements: AST[]
  try {
    const ast = parser.astify(sql, options)
    statements = Array.isArray(ast) ? ast.flat() : [ast]
  } catch (error) {
    const at = (error as { location?: { start: { line: number; column: number } } }).location?.start
    throw new Error(
      at ? `SQL 解析失败，请检查第 ${at.line} 行第 ${at.column} 列附近` : 'SQL 解析失败，请检查语法或方言',
    )
  }

  const nodes: LineageNode[] = []
  const edges = new Map<string, LineageEdge>()
  const warnings = new Set<string>()
  const objects = new Map<string, LineageNode>()
  const reads = new Map<LineageNode, Set<string>>()
  let subqueries = 0

  function node(kind: LineageNode['kind'], name: string): LineageNode {
    const item = { kind, name, id: 'n' + (nodes.length + 1), fields: [] }
    nodes.push(item)
    return item
  }

  function physical(ref: Relation) {
    const name = ref.table ?? ref.view!
    const database = dialect === 'mysql' || ref.schema ? ref.db : undefined
    const schema = dialect === 'postgres' ? (ref.schema ?? ref.db) : undefined
    const key = JSON.stringify([database, schema, name])
    let item = objects.get(key)
    if (!item) {
      item = node('table', name)
      if (schema) item.schema = schema
      if (database) item.database = database
      objects.set(key, item)
      reads.set(item, new Set())
    }
    if (ref.view) item.kind = 'view'
    return item
  }

  function link(source: LineageNode, target: LineageNode) {
    if (source === target) warnings.add('未展开自引用关系')
    else edges.set(source.id + ':' + target.id, { from: source.id, to: target.id })
  }

  function expression(expr: unknown) {
    try {
      return parser.exprToSQL(expr, options) || '未知表达式'
    } catch {
      warnings.add('部分表达式无法还原')
      return '未知表达式'
    }
  }

  function query(
    select: Select,
    target: LineageNode,
    names: unknown[] = [],
    inherited = new Map<string, LineageNode>(),
    outer: Scope = [],
  ) {
    const ctes = new Map(inherited)
    for (const part of select.with ?? []) {
      const name = identifier(part.name)
      const cte = node('cte', name)
      const quoted = 'type' in part.name && part.name.type === 'double_quote_string'
      const key = dialect === 'postgres' && quoted ? name : name.toLowerCase()
      if ('recursive' in part && part.recursive) ctes.set(key, cte)
      const body = (part.stmt.ast ?? part.stmt) as Select
      if (body.type === 'select') query(body, cte, part.columns ?? [], ctes, outer)
      else warnings.add('暂不支持非查询 CTE')
      ctes.set(key, cte)
    }

    function branch(stmt: Select) {
      const local: Binding[] = []
      const scope = [local, ...outer]
      const aliases = new Set<string>()
      const using = new Set<string>()

      function subquery(body: Select, alias?: string) {
        const child = node('subquery', alias || '子查询 ' + ++subqueries)
        query(body, child, [], ctes, scope)
        link(child, target)
        return child
      }

      function visit(value: unknown, field?: LineageField, allowAlias = false) {
        if (!value || typeof value !== 'object') return
        const ref = value as Relation & { type?: string; ast?: Select; column?: unknown }
        if (ref.ast || ref.type === 'select') {
          const child = subquery(ref.ast ?? (value as Select))
          if (field && child.fields.length === 1) addSource(field, child.id, child.fields[0].name)
          return
        }
        if (ref.type !== 'column_ref') {
          for (const child of Object.values(value)) visit(child, field, allowAlias)
          return
        }
        const column = identifier(ref.column)
        const qualifier = [ref.db, ref.schema, ref.table].map(identifier).filter(Boolean).join('.')
        if (allowAlias && !qualifier && aliases.has(column.toLowerCase())) return
        const matches = resolve(scope, qualifier)
        const shared =
          !qualifier && (column === '*' || (matches === local && local.length === 2 && using.has(column)))
        if (
          !column ||
          !matches.length ||
          (!shared && matches.length !== 1) ||
          matches.some((b) => !b.node)
        ) {
          const label = column ? [qualifier, column].filter(Boolean).join('.') : expression(ref)
          if (field && !field.unresolved?.includes(label)) (field.unresolved ??= []).push(label)
          warnings.add(`无法唯一确定字段 ${label} 的来源`)
          return
        }
        for (const match of matches) {
          const source = match.node
          if (!source) continue
          if (!local.includes(match)) link(source, target)
          reads.get(source)?.add(column)
          if (field) addSource(field, source.id, column)
        }
      }

      const unions: { body: Select; operator: string }[] = []
      for (const input of inputs(stmt.from as Input[] | Input | null)) {
        if (input.type === 'dual') continue
        // 右侧带括号的 UNION 在 5.4 中也可能出现在 FROM 数组里。
        if (input.join?.toUpperCase().startsWith('UNION') && input.expr?.ast) {
          unions.push({ body: input.expr.ast, operator: input.join })
          continue
        }
        let source: LineageNode | undefined
        if (input.expr?.ast) source = subquery(input.expr.ast, input.as)
        else if (input.table) {
          const cte =
            !input.db && !input.schema && (ctes.get(input.table) ?? ctes.get(input.table.toLowerCase()))
          source = cte || physical(input)
          link(source, target)
        } else warnings.add('部分 FROM 来源暂不支持')
        const names = input.as
          ? [input.as]
          : [
              input.table,
              [input.schema, input.table].filter(Boolean).join('.'),
              [input.db, input.schema, input.table].filter(Boolean).join('.'),
            ]
        local.push({ names: names.filter((name): name is string => !!name), node: source })
        visit(input.on)
        for (const key of input.using ?? []) {
          using.add(identifier(key))
          if (local.length !== 2) warnings.add('多表 USING 的左侧来源不确定')
          for (const { node } of local.length === 2 ? local : local.slice(-1))
            if (node) reads.get(node)?.add(identifier(key))
        }
      }

      const fields = stmt.columns.map(({ expr, as }) => {
        const alias = identifier(as)
        if (alias) aliases.add(alias.toLowerCase())
        const field: LineageField = { name: '', expression: '', sources: [] }
        visit(expr, field)
        // A single input is not sufficient: SUM(x), CASE and casts change its meaning.
        if (expr.type === 'column_ref' && !('array_index' in expr) && !expr.collate) field.direct = true
        field.expression = expression(expr)
        field.name = alias || (expr.type === 'column_ref' && identifier(expr.column)) || field.expression
        return field
      })
      visit([stmt.where, stmt.window, stmt.distinct])
      visit([stmt.groupby, stmt.having], undefined, true)
      // UNION 末尾的 ORDER BY 引用合并后的输出列。
      if ((stmt === select && !unions.length) || stmt.parentheses_symbol)
        visit(stmt.orderby, undefined, true)
      for (const { body, operator } of unions) combine(fields, branch(body), operator)
      return fields
    }

    function combine(fields: LineageField[], next: LineageField[], operator = 'UNION') {
      for (const field of fields) field.direct = false
      const op = operator.toUpperCase()
      if (!op.startsWith('UNION')) warnings.add(`${op} 仅分析表级依赖`)
      else if (
        fields.length !== next.length ||
        fields.some((f, i) => (f.name === '*') !== (next[i].name === '*'))
      )
        warnings.add('UNION 各分支的字段无法按位置对齐')
      else fields.forEach((field, i) => merge(field, next[i], ' ' + op + ' '))
    }
    const fields = branch(select)
    for (let part = select; part._next; part = part._next) combine(fields, branch(part._next), part.set_op)
    const previous = new Map(target.fields.map((field) => [field.name, field]))
    let wildcard = false
    fields.forEach((field, i) => {
      if (field.name === '*') wildcard = true
      if (!wildcard && names[i]) field.name = identifier(names[i])
      const existing = previous.get(field.name)
      if (existing) merge(existing, field, '\n')
      else target.fields.push(field)
    })
    if (names.length && (wildcard || names.length > fields.length))
      warnings.add('部分目标字段无法按位置映射')
  }

  const multipleResults = statements.filter((stmt) => stmt.type === 'select').length > 1
  let resultIndex = 0
  for (const stmt of statements) {
    if (stmt.type === 'select') {
      query(stmt, node('result', multipleResults ? '查询结果 ' + ++resultIndex : '查询结果'))
      if ('into' in stmt && (stmt.into as { position?: string })?.position)
        warnings.add('暂不支持 SELECT INTO 的写入目标')
    } else if (stmt.type === 'insert' && stmt.values?.type === 'select') {
      query(stmt.values, physical(stmt.table[0]), stmt.columns ?? [])
      if (!stmt.columns?.length) warnings.add('INSERT 未指定目标列，字段名称沿用 SELECT 的输出')
      if (stmt.returning || stmt.on_duplicate_update || ('conflict' in stmt && stmt.conflict))
        warnings.add('INSERT 仅分析 SELECT 部分')
    } else if (stmt.type === 'create') {
      const { view, select, table, query_expr, columns } = stmt as CreateAs
      const dest = view ?? (Array.isArray(table) ? table[0] : table)
      const body = select ?? query_expr
      if (dest && body?.type === 'select') query(body, physical(dest), columns ?? [])
      else warnings.add(`已跳过不支持的 CREATE ${stmt.keyword.toUpperCase()} 语句`)
    } else warnings.add(`已跳过不支持的 ${stmt.type.toUpperCase()} 语句`)
  }
  if (!nodes.length) throw new Error('未找到可分析的 SELECT 查询')

  // 脚本中的目标表可能再次被读取，保留之前的写入映射。
  for (const [table, columns] of reads) {
    for (const field of table.fields) columns.delete(field.name)
    for (const name of columns) table.fields.push({ name, expression: name, sources: [] })
  }
  return { nodes, edges: [...edges.values()], warnings: [...warnings] }
}
