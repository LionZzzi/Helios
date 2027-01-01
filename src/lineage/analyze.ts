import mysql from 'node-sql-parser/build/mysql.js'
import postgresql from 'node-sql-parser/build/postgresql.js'
import type { AST, Create, Select } from 'node-sql-parser/build/mysql.js'
import { mysqlFallback, positions, restoreWindowNames, statementsOf, type Statement } from './locations'
import { resolveWrites } from './projections'
import type {
  Condition,
  SqlRange,
  StatementInfo,
  LineageDialect,
  LineageEdge,
  LineageField,
  LineageNode,
  LineageResult,
} from './model'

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
  field.transformation = '合并'
  if (other.countsRows) field.countsRows = true
  if (other.ranges) (field.ranges ??= []).push(...other.ranges)
  if (other.conditions) (field.conditions ??= []).push(...other.conditions)
  if (other.expression !== field.expression) field.expression += separator + other.expression
  for (const { nodeId, column } of other.sources) addSource(field, nodeId, column)
  if (other.unresolved) field.unresolved = [...new Set([...(field.unresolved ?? []), ...other.unresolved])]
}

export function analyze(sql: string, dialect: LineageDialect, variables?: Set<string>): LineageResult {
  const parser = dialect === 'mysql' ? new mysql.Parser() : new postgresql.Parser()
  const options = {
    database: dialect === 'mysql' ? 'mysql' : 'postgresql',
    trimQuery: false,
    parseOptions: { includeLocations: true },
  }
  const statements: {
    ast: AST | { type: 'truncate'; name: Relation[] }
    source: Statement
    info: StatementInfo
    offsets?: Uint32Array
  }[] = []
  const diagnostics: StatementInfo[] = []
  let statementIndex = 0
  let position: ReturnType<typeof positions>
  for (const source of statementsOf(sql, dialect)) {
    const info: StatementInfo = {
      index: diagnostics.length + 1,
      line: source.line,
      operation: source.tokens[0].word.slice(0, 24),
    }
    diagnostics.push(info)
    let offsets: Uint32Array | undefined
    try {
      let ast
      try {
        ast = parser.astify(sql.slice(source.start, source.end), options)
      } catch (error) {
        if (dialect === 'mysql') {
          const fallback = mysqlFallback(sql, source)
          if (!fallback) throw error
          offsets = fallback.offsets
          ast = parser.astify(fallback.input, options)
          restoreWindowNames(ast, fallback.windowNames)
        } else {
          // 5.4 can consume RETURNING as an alias on a bare DELETE target.
          // Retry only the unfiltered, single-table form. No returned
          // projection is mapped to the editor or used as a write source.
          const tokens = source.tokens
          const i = tokens.findIndex((t) => t.depth === 0 && t.word === 'RETURNING')
          if (
            tokens[0].word !== 'DELETE' ||
            tokens[1]?.word !== 'FROM' ||
            !(i === 3 || (i === 5 && tokens[3].word === '.'))
          )
            throw error
          try {
            ast = parser.astify(
              sql.slice(source.start, tokens[i].from) +
                ' AS _helios ' +
                sql.slice(tokens[i].from, source.end),
              options,
            )
          } catch {
            throw error
          }
        }
      }
      const list = Array.isArray(ast) ? ast.flat() : [ast]
      if (list.length !== 1 || !list[0]) throw Error()
      info.operation = list[0].type.toUpperCase()
      statements.push({ ast: list[0], source, info, offsets })
    } catch (error) {
      const at = (error as { location?: { start: { line: number; column: number; offset: number } } })
        .location?.start
      if (at) {
        const column = offsets ? offsets[at.offset] - offsets[at.offset - at.column + 1] + 1 : at.column
        info.issue = `SQL 解析失败，请检查第 ${source.line + at.line - 1} 行第 ${column} 列附近`
      } else info.issue = 'SQL 解析失败，请检查语法或方言'
    }
  }
  if (!statements.length && diagnostics[0]?.issue) throw Error(diagnostics[0].issue)
  const nodes: LineageNode[] = []
  const edges = new Map<string, LineageEdge>()
  const warnings = new Set<string>()
  const objects = new Map<string, LineageNode>()
  const reads = new Map<LineageNode, Set<string>>()
  const mentions = new Map<LineageNode, Map<string, SqlRange[]>>()
  const predecessors = new Map<LineageNode, LineageNode>()
  const partialUpdates = new Set<LineageNode>()
  let locals: LineageNode | undefined
  let subqueries = 0

  function node(kind: LineageNode['kind'], name: string): LineageNode {
    const item: LineageNode = {
      kind,
      name,
      statement: statementIndex,
      id: 'n' + (nodes.length + 1),
      fields: [],
    }
    nodes.push(item)
    return item
  }

  function physical(ref: Relation, write?: LineageNode['write']) {
    const name = ref.table ?? ref.view!
    const database = dialect === 'mysql' || ref.schema ? ref.db : undefined
    const schema = dialect === 'postgres' ? (ref.schema ?? ref.db) : undefined
    const key = JSON.stringify([database, schema, name])
    let item = write ? undefined : objects.get(key)
    if (!item) {
      item = node('table', name)
      if (schema) item.schema = schema
      if (database) item.database = database
      if (!write) objects.set(key, item)
      reads.set(item, new Set())
    }
    if (ref.view) item.kind = 'view'
    if (write) item.write = write
    return item
  }

  // Publish only after resolving the statement's reads. A later write must
  // never become the source of an earlier read (including INSERT ... SELECT).
  function publish(item: LineageNode) {
    const key = JSON.stringify([item.database, item.schema, item.name])
    const before = objects.get(key)
    if (before) {
      before.version = before.write ? '第 ' + before.statement + ' 句' : '初始'
      item.version = '第 ' + statementIndex + ' 句'
      if (item.write !== 'CREATE' && !item.clearsRows && !before.clearsRows) {
        predecessors.set(item, before)
        if (item.positional) item.positional.previous = before.id
        link(before, item)
      }
    }
    objects.set(key, item)
  }
  function remember(source: LineageNode, column: string, at?: SqlRange) {
    reads.get(source)?.add(column)
    if (!at) return
    const map = mentions.get(source) ?? new Map<string, SqlRange[]>()
    const ranges = map.get(column) ?? []
    ranges.push(at)
    map.set(column, ranges)
    mentions.set(source, map)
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

    let recursive = false
    function branch(stmt: Select) {
      const projections = position.next()
      const local: Binding[] = []
      const scope = [local, ...outer]
      const aliases = new Set<string>()
      const using = new Set<string>()
      const windowKey = (name: string) =>
        dialect === 'mysql'
          ? name
              .replace(/^`(.*)`$/s, '$1')
              .replaceAll('``', '`')
              .toLowerCase()
          : name
      const windows = new Map(stmt.window?.expr?.map((w) => [windowKey(w.name), w.as_window_specification]))
      const usedWindows = new Set<string>()

      function subquery(body: Select, alias?: string) {
        const child = node('subquery', alias || '子查询 ' + ++subqueries)
        query(body, child, [], ctes, scope)
        link(child, target)
        return child
      }

      function visit(value: unknown, field?: LineageField, role?: Condition['role']) {
        if (!value || typeof value !== 'object') return
        const ref = value as Relation & { type?: string; ast?: Select; column?: unknown }
        if (ref.ast || ref.type === 'select') {
          const child = subquery(ref.ast ?? (value as Select))
          if (child.fields.length === 1) {
            const column = child.fields[0].name
            if (role) ((field ?? target).conditions ??= []).push({ nodeId: child.id, column, role })
            else if (field) addSource(field, child.id, column)
          }
          return
        }
        if (ref.type !== 'column_ref') {
          if (ref.type === 'window') {
            const name = (value as { as_window_specification?: unknown }).as_window_specification
            if (typeof name === 'string') {
              const key = windowKey(name)
              if (usedWindows.has(key)) return
              usedWindows.add(key)
              const definition = windows.get(key)
              if (definition) visit(definition, field, 'WINDOW')
              else warnings.add('无法确定命名窗口 ' + name + ' 的定义')
              return
            }
          }
          const aggregate = value as {
            name?: string
            args?: { expr?: { type: string }; distinct?: unknown }
          }
          if (
            field &&
            ref.type === 'aggr_func' &&
            aggregate.name?.toUpperCase() === 'COUNT' &&
            !aggregate.args?.distinct &&
            (aggregate.args?.expr?.type === 'star' || aggregate.args?.expr?.type === 'number')
          )
            field.countsRows = true
          for (const [key, child] of Object.entries(value)) {
            if (key === 'loc') continue
            const usage =
              key === 'filter' && ref.type === 'aggr_func'
                ? 'WHERE'
                : key === 'over' || ref.type === 'window'
                  ? 'WINDOW'
                  : (ref.type === 'when' && key === 'cond') || (ref.type === 'case' && key === 'expr')
                    ? 'CASE'
                    : role
            visit(child, field, usage)
          }
          return
        }
        const column = identifier(ref.column)
        const qualifier = [ref.db, ref.schema, ref.table].map(identifier).filter(Boolean).join('.')
        if (
          (role === 'ORDER BY' || role === 'GROUP BY' || role === 'HAVING') &&
          !qualifier &&
          aliases.has(column.toLowerCase())
        )
          return
        const matches = resolve(scope, qualifier)
        // A PL/pgSQL binding is a separate input, never a guessed column on
        // the first FROM table. A qualified SQL alias takes precedence here.
        if (variables?.size && (!qualifier || !matches.length)) {
          const quoted = (ref.column as { expr?: { type?: string } })?.expr?.type === 'double_quote_string'
          const key = quoted ? column : column.toLowerCase()
          const record = qualifier.toLowerCase()
          if (variables.has(record || key)) {
            const name = record ? record + '.' + key : key
            locals ??= node('procedure', '过程变量')
            if (!locals.fields.some((f) => f.name === name))
              locals.fields.push({ name, expression: name, sources: [] })
            link(locals, target)
            if (role) ((field ?? target).conditions ??= []).push({ nodeId: locals.id, column: name, role })
            else if (field) addSource(field, locals.id, name)
            return
          }
        }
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
          // A procedure scan can check an unresolved projection against the
          // catalog per column. Do not discard other, independent outputs.
          if (!variables || !field || role) warnings.add(`无法唯一确定字段 ${label} 的来源`)
          return
        }
        for (const match of matches) {
          const source = match.node
          if (!source) continue
          if (!local.includes(match)) link(source, target)
          const range = position.reference(ref, column, qualifier, field?.ranges?.[0], role?.split(' ')[0])
          remember(source, column, range)
          if (role) {
            const owner = field ?? target
            ;(owner.conditions ??= []).push({ nodeId: source.id, column, role, range })
          } else if (field) addSource(field, source.id, column)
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
          if (cte === target && stmt !== select) recursive = true
          else link(source, target)
        } else warnings.add('部分 FROM 来源暂不支持')
        const names = input.as
          ? [input.as]
          : [
              input.table,
              [input.schema, input.table].filter(Boolean).join('.'),
              [input.db, input.schema, input.table].filter(Boolean).join('.'),
            ]
        // MySQL's information_schema.views can emit db.alias.column even when
        // SHOW CREATE VIEW uses alias.column. Only bind the declared database.
        if (dialect === 'mysql' && input.db && input.table && input.as)
          names.push(input.db + '.' + input.as)
        if (source) (target.inputIds ??= []).push(source.id)
        local.push({ names: names.filter((name): name is string => !!name), node: source })
        visit(input.on, undefined, 'JOIN')
        if (input.join) {
          const clause = input.on
            ? ' ON ' + expression(input.on)
            : input.using
              ? ' USING (' + input.using.map(identifier).join(', ') + ')'
              : ''
          ;(target.criteria ??= []).push(
            input.join.toUpperCase() + ' ' + (input.as || input.table || source?.name || '') + clause,
          )
        }
        for (const key of input.using ?? []) {
          using.add(identifier(key))
          ;(target.usingColumns ??= []).push(identifier(key))
          if (local.length !== 2) warnings.add('多表 USING 的左侧来源不确定')
          for (const { node } of local.length === 2 ? local : local.slice(-1))
            if (node) {
              const column = identifier(key)
              const range = position.reference(key, column, '', undefined, 'USING')
              remember(node, column, range)
              ;(target.conditions ??= []).push({ nodeId: node.id, column, role: 'JOIN', range })
            }
        }
      }

      const fields = stmt.columns.map(({ expr, as }, i) => {
        const alias = identifier(as)
        if (alias) aliases.add(alias.toLowerCase())
        const field: LineageField = { name: '', expression: '', sources: [] }
        if (projections[i]) field.ranges = [projections[i]]
        usedWindows.clear()
        visit(expr, field)
        // A single input is not sufficient: SUM(x), CASE and casts change its meaning.
        if (expr.type === 'column_ref' && !('array_index' in expr) && !expr.collate) field.direct = true
        field.expression = expression(expr)
        field.name = alias || (expr.type === 'column_ref' && identifier(expr.column)) || field.expression
        field.transformation = field.direct
          ? alias && alias !== identifier(expr.column)
            ? '改名'
            : '直传'
          : field.countsRows && expr.type === 'aggr_func' && /^COUNT\s*\(/i.test(field.expression)
            ? '行数统计'
            : expr.type === 'aggr_func'
              ? '聚合'
              : '计算'
        return field
      })
      visit(stmt.where, undefined, 'WHERE')
      visit(stmt.distinct, undefined, 'DISTINCT')
      visit(stmt.groupby, undefined, 'GROUP BY')
      visit(stmt.having, undefined, 'HAVING')
      if (stmt.where) (target.criteria ??= []).push('WHERE ' + expression(stmt.where))
      if (stmt.having) (target.criteria ??= []).push('HAVING ' + expression(stmt.having))
      // UNION 末尾的 ORDER BY 引用合并后的输出列。
      if ((stmt === select && !unions.length) || stmt.parentheses_symbol)
        visit(stmt.orderby, undefined, 'ORDER BY')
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
    let wildcard = false
    fields.forEach((field, i) => {
      if (field.name === '*') wildcard = true
      if (!wildcard && names[i]) field.name = identifier(names[i])
      target.fields.push(field)
    })
    if (target.write !== 'INSERT' && names.length && (wildcard || names.length > fields.length))
      warnings.add('部分目标字段无法按位置映射')
    if (!recursive) return
    // UNION already merged the anchor and step. Reading the same output from
    // the previous iteration adds no new source, but its expression stays.
    const columns = new Set(fields.map((f) => f.name))
    const missing = (c: Condition) => c.nodeId === target.id && !columns.has(c.column)
    if (
      wildcard ||
      columns.size !== fields.length ||
      target.conditions?.some(missing) ||
      fields.some(
        (f) =>
          f.conditions?.some(missing) ||
          f.sources.some((s) => s.nodeId === target.id && s.column !== f.name),
      )
    ) {
      warnings.add('未展开自引用关系')
      return
    }
    for (const field of fields) field.sources = field.sources.filter((s) => s.nodeId !== target.id)
  }

  const multipleResults = statements.filter(({ ast }) => ast.type === 'select').length > 1
  let resultIndex = 0
  for (const { ast: stmt, source, info, offsets } of statements) {
    statementIndex = info.index
    position = positions(source, offsets)
    if (stmt.type === 'select') {
      query(stmt, node('result', multipleResults ? '查询结果 ' + ++resultIndex : '查询结果'))
      if ('into' in stmt && (stmt.into as { position?: string })?.position)
        info.issue = '暂不支持 SELECT INTO 的写入目标'
    } else if (stmt.type === 'insert' && stmt.values?.type === 'select') {
      const target = physical(stmt.table[0], 'INSERT')
      target.writeColumns = stmt.columns?.map(identifier)
      query(stmt.values, target, stmt.columns ?? [])
      if (
        !stmt.columns?.length ||
        target.fields.some((f) => f.name === '*') ||
        stmt.columns.length !== target.fields.length
      ) {
        // Projection names are not destination names. Keep these expressions
        // separate from both later reads and values carried over from earlier writes.
        target.positional = { dialect, columns: stmt.columns?.map(identifier), values: target.fields }
        target.fields = []
      }
      publish(target)
      if (stmt.returning || stmt.on_duplicate_update || ('conflict' in stmt && stmt.conflict))
        info.issue = 'INSERT 仅分析 SELECT 部分'
    } else if (stmt.type === 'insert' && stmt.values?.type === 'values') {
      const target = physical(stmt.table[0], 'INSERT')
      target.writeColumns = stmt.columns?.map(identifier)
      const rows = stmt.values.values
      if (variables && rows.length && rows.every((r) => r.value.length === target.writeColumns?.length)) {
        // In a procedure each VALUES tuple can read different locals. Use the
        // same expression visitor and ordinal merging as SELECT ... UNION ALL.
        const select = rows.reduceRight<Select | undefined>(
          (next, row) =>
            ({
              type: 'select',
              columns: row.value.map((expr) => ({ expr })),
              _next: next,
              set_op: 'UNION ALL',
            }) as Select,
          undefined,
        )
        query(select!, target, target.writeColumns)
      } else {
        target.fields = (target.writeColumns ?? []).map((name) => ({
          name,
          sources: [],
          expression: 'VALUES',
        }))
      }
      publish(target)
      if (
        !target.writeColumns?.length ||
        stmt.returning ||
        stmt.on_duplicate_update ||
        ('conflict' in stmt && stmt.conflict) ||
        source.tokens.some((t) => t.word === 'SELECT')
      )
        info.issue = 'VALUES 仅识别写入目标'
    } else if (stmt.type === 'create') {
      const { view, select, table, query_expr, columns } = stmt as CreateAs
      const dest = view ?? (Array.isArray(table) ? table[0] : table)
      const body = select ?? query_expr
      if (dest && body?.type === 'select') {
        const target = physical(dest, 'CREATE')
        query(body, target, columns ?? [])
        publish(target)
      } else info.issue = `已跳过不支持的 CREATE ${stmt.keyword.toUpperCase()} 语句`
    } else if (stmt.type === 'truncate') {
      for (const ref of stmt.name) {
        const target = physical(ref, 'TRUNCATE')
        target.clearsRows = true
        publish(target)
      }
    } else if (stmt.type === 'update' || stmt.type === 'delete') {
      const dml = stmt as unknown as {
        table: Input[]
        from?: Input[]
        set?: { column: unknown; value: unknown; table?: string }[]
        where: unknown
        with?: unknown
        returning?: unknown
        using?: unknown
        limit?: unknown
      }
      const deleting = stmt.type === 'delete'
      const from = deleting ? dml.from : [...dml.table, ...(dml.from ?? [])]
      const base = from?.[0]
      if (
        !base?.table ||
        dml.table.length !== 1 ||
        dml.using ||
        (deleting && from?.length !== 1) ||
        (!deleting &&
          !dml.set?.every((c) => identifier(c.column) && (!c.table || c.table === (base.as || base.table))))
      ) {
        info.issue = '已跳过复杂的 ' + info.operation + ' 写入'
        continue
      }
      const target = physical(base, deleting ? 'DELETE' : 'UPDATE')
      if (
        deleting &&
        !dml.where &&
        !dml.limit &&
        !dml.with &&
        !source.tokens.some((t) => t.word === 'PARTITION')
      ) {
        if (dml.returning) info.issue = '未展开 RETURNING 的输出'
        target.clearsRows = true
        publish(target)
        continue
      }
      if (!deleting && (dml.where || dml.from?.length || dml.limit)) partialUpdates.add(target)
      const columns = deleting ? [] : dml.set!.map((c) => ({ expr: c.value, as: identifier(c.column) }))
      if (!deleting) target.writeColumns = columns.map((c) => c.as)
      query(
        { type: 'select', with: dml.with, from, columns, where: dml.where } as unknown as Select,
        target,
      )
      publish(target)
      if (dml.returning) info.issue = '未展开 RETURNING 的输出'
      if (!deleting && dialect === 'mysql' && columns.length > 1)
        warnings.add('多个 UPDATE 赋值按语句前的列值分析，请核对顺序')
    } else info.issue = `已跳过不支持的 ${info.operation} 语句`
  }
  for (const info of diagnostics)
    if (info.issue) warnings.add(`第 ${info.index} 句 · ${info.issue}，后续依赖可能不完整`)
  if (!nodes.length) throw new Error([...warnings].join('\n') || '未找到可分析的 SELECT 查询')

  // Work backwards to carry unmodified columns and previous rows forward.
  for (const [item, previous] of [...predecessors].reverse()) {
    const fields = new Map(item.fields.map((f) => [f.name, f]))
    const keep = new Set([...reads.get(item)!, ...previous.fields.map((f) => f.name)])
    if (item.write === 'INSERT' || partialUpdates.has(item)) for (const f of item.fields) keep.add(f.name)
    for (const name of keep) {
      if (name === '*') continue
      let field = fields.get(name)
      if (field && item.write === 'UPDATE' && !partialUpdates.has(item)) continue
      if (!field) {
        field = { name, expression: name, sources: [], direct: true, transformation: '保留原值' }
        item.fields.push(field)
      } else {
        field.direct = false
        field.transformation = '合并'
      }
      remember(previous, name)
      addSource(field, previous.id, name)
    }
  }
  for (const [table, columns] of reads) {
    for (const field of table.fields) columns.delete(field.name)
    for (const name of columns)
      table.fields.push({ name, expression: name, sources: [], ranges: mentions.get(table)?.get(name) })
  }
  for (const [source, refs] of mentions) {
    for (const field of source.fields) {
      if (field.sources.length || source.kind === 'cte' || source.kind === 'subquery' || source.write)
        field.references = refs.get(field.name)
    }
  }
  const resolved = resolveWrites(nodes)
  for (const node of resolved)
    if (node.positional)
      warnings.add(
        node.positional.columns?.length
          ? 'INSERT 目标列数或通配符待核对'
          : 'INSERT 未指定目标列，需按目录列顺序核对',
      )
  return { nodes: resolved, edges: [...edges.values()], warnings: [...warnings], statements: diagnostics }
}
