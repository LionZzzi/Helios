import type { Grid } from './types'
import { statementsOf } from './lineage/locations'

type Kind = 'query' | 'scan' | 'index' | 'join' | 'sort' | 'group' | 'filter' | 'other'
type Operation = [Kind, string]
type Field = [string, string]
type Json = Record<string, unknown>

export type BufferUsage = {
  pool: string
  hit?: number
  read?: number
  dirtied?: number
  written?: number
}

export type PlanNode = {
  id: number
  parent?: number
  children: number[]
  depth: number
  kind: Kind
  title: string
  operator: string
  target?: string
  hint?: string
  index?: string
  rows?: number
  examined?: number
  cost?: number
  costLabel?: string
  actualRows?: number
  actualLoops?: number
  actualStartupTime?: number
  actualTotalTime?: number
  buffers?: BufferUsage[]
  summary?: { planningTime?: number; executionTime?: number; planningBuffers?: BufferUsage[] }
  temporary?: boolean
  filesort?: boolean
  details: Field[]
}

const operations: Record<string, Operation> = {
  'Seq Scan': ['scan', '全表扫描'],
  'Parallel Seq Scan': ['scan', '并行顺序扫描'],
  'Index Scan': ['index', '索引扫描'],
  'Index Only Scan': ['index', '仅索引扫描'],
  'Bitmap Heap Scan': ['index', '位图堆扫描'],
  'Bitmap Index Scan': ['index', '位图索引扫描'],
  'Nested Loop': ['join', '嵌套循环连接'],
  'Hash Join': ['join', '哈希连接'],
  'Merge Join': ['join', '归并连接'],
  Hash: ['other', '构建哈希表'],
  Sort: ['sort', '排序'],
  'Incremental Sort': ['sort', '增量排序'],
  Aggregate: ['group', '聚合'],
  Group: ['group', '分组'],
  WindowAgg: ['group', '窗口聚合'],
  Unique: ['group', '去重'],
  Limit: ['filter', '限制行数'],
  'CTE Scan': ['query', 'CTE 扫描'],
  'Subquery Scan': ['query', '子查询扫描'],
  Materialize: ['query', '物化'],
  Append: ['query', '合并结果'],
  Gather: ['query', '并行汇总'],
  'Gather Merge': ['query', '并行归并'],
  Result: ['query', '结果'],
  ALL: ['scan', '全表扫描'],
  index: ['index', '全索引扫描'],
  range: ['index', '索引范围扫描'],
  ref: ['index', '索引查找'],
  ref_or_null: ['index', '索引或空值查找'],
  eq_ref: ['index', '唯一索引查找'],
  index_merge: ['index', '索引合并'],
  const: ['index', '常量查找'],
  system: ['other', '单行表'],
  table: ['other', '访问表'],
}

const mysqlBlocks: Record<string, Operation> = {
  query_block: ['query', '查询块'],
  materialized_from_subquery: ['query', '物化子查询'],
  union_result: ['query', '合并结果'],
  ordering_operation: ['sort', '排序'],
  grouping_operation: ['group', '分组'],
  duplicates_removal: ['group', '去重'],
  windowing: ['group', '窗口计算'],
  buffer_result: ['other', '缓存结果'],
}

const mysqlOperations: Record<string, Operation> = {
  table: ['scan', '全表扫描'],
  index: ['index', '索引访问'],
  index_lookup: ['index', '索引查找'],
  index_range_scan: ['index', '索引范围扫描'],
  index_scan: ['index', '全索引扫描'],
  join: ['join', '连接'],
  nested_loop: ['join', '嵌套循环连接'],
  hash: ['join', '哈希连接'],
  filter: ['filter', '过滤'],
  limit: operations.Limit,
  sort: operations.Sort,
  aggregate: operations.Aggregate,
  temp_table_aggregate: ['group', '临时表聚合'],
  materialize: operations.Materialize,
  window: mysqlBlocks.windowing,
}

// Match only operator prefixes. A condition can itself mention a join or index.
const treeOperators: [RegExp, Operation][] = [
  [/^table scan\b/i, mysqlOperations.table],
  [/^(?:covering )?index range scan\b/i, mysqlOperations.index_range_scan],
  [/^(?:covering )?index scan\b/i, mysqlOperations.index_scan],
  [/^(?:single-row )?(?:covering )?index lookup\b/i, mysqlOperations.index_lookup],
  [/^nested loop\b/i, mysqlOperations.nested_loop],
  [/^(?:\w+ )?hash (?:join|antijoin|semijoin)\b/i, mysqlOperations.hash],
  [/^hash$/i, operations.Hash],
  [/^filter:/i, mysqlOperations.filter],
  [/^sort:/i, operations.Sort],
  [/^limit\b/i, operations.Limit],
  [/^aggregate using temporary table/i, mysqlOperations.temp_table_aggregate],
  [/^(?:(?:group )?aggregate|count rows)\b/i, operations.Aggregate],
  [/^window\b/i, mysqlOperations.window],
  [/^(?:union )?materialize\b/i, operations.Materialize],
  [/^select #/i, ['query', '子查询']],
  [/^stream results/i, ['query', '输出结果']],
  [/^rows fetched before execution/i, ['other', '执行前取值']],
  [/^zero rows/i, ['other', '无匹配行']],
]

function object(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function list(value: unknown) {
  return Array.isArray(value) ? value.filter(object) : []
}
function number(value: unknown) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}
function buffers(n: unknown) {
  if (!object(n)) return
  const result: BufferUsage[] = []
  for (const [prefix, pool] of [
    ['Shared', '共享'],
    ['Local', '本地'],
    ['Temp', '临时'],
  ]) {
    const hit = number(n[prefix + ' Hit Blocks'])
    const read = number(n[prefix + ' Read Blocks'])
    const dirtied = number(n[prefix + ' Dirtied Blocks'])
    const written = number(n[prefix + ' Written Blocks'])
    if ([hit, read, dirtied, written].some((v) => v != null))
      result.push({ pool, hit, read, dirtied, written })
  }
  return result.length ? result : undefined
}
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(', ')
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}
function fields(...pairs: [string, unknown][]): Field[] {
  return pairs.map(([label, value]): Field => [label, text(value)]).filter(([, value]) => !!value)
}
function relation(schema: unknown, table: unknown, alias: unknown) {
  const name = [text(schema), text(table)].filter(Boolean).join('.')
  return [name, alias !== table && text(alias)].filter(Boolean).join(' AS ')
}

const subqueries: Record<string, string> = {
  attached_subqueries: '关联子查询',
  select_list_subqueries: 'SELECT 子查询',
  having_subqueries: 'HAVING 子查询',
  order_by_subqueries: '排序子查询',
  group_by_subqueries: '分组子查询',
  optimized_away_subqueries: '已优化掉的子查询',
  query_specifications: 'UNION 分支',
}

// The original MySQL JSON format often gives just the alias. Only annotate
// simple FROM/JOIN declarations, and skip names reused in another scope.
function mysqlAliases(sql = '') {
  const aliases = new Map<string, string>()
  if (!sql || sql.length > 250000) return aliases
  let tokens
  try {
    tokens = statementsOf(sql, 'mysql')[0]?.tokens ?? []
  } catch {
    return aliases
  }
  const names = tokens.map(({ from, to }) => {
    const word = sql.slice(from, to)
    if (word.startsWith('`')) return word.slice(1, -1).replaceAll('``', '`')
    return /^[\p{L}\p{N}_$]+$/u.test(word) ? word : ''
  })
  const counts = new Map<string, number>()
  names.forEach((name, i) => {
    if (name && tokens[i + 1]?.word !== '.') counts.set(name, (counts.get(name) ?? 0) + 1)
  })
  for (const [i, token] of tokens.entries()) {
    if (!['FROM', 'JOIN', 'STRAIGHT_JOIN'].includes(token.word) || !names[i + 1]) continue
    let end = i + 1
    if (tokens[end + 1]?.word === '.' && names[end + 2]) end += 2
    const explicit = tokens[end + 1]?.word === 'AS'
    if (
      !explicit &&
      /^(?:LEFT|RIGHT|INNER|OUTER|NATURAL|CROSS|JOIN|STRAIGHT_JOIN|ON|USING|WHERE|GROUP|HAVING|ORDER|LIMIT|UNION|FOR|USE|IGNORE|FORCE|PARTITION|WINDOW)$/.test(
        tokens[end + 1]?.word,
      )
    )
      continue
    const alias = names[end + (explicit ? 2 : 1)]
    if (counts.get(alias) === 1)
      aliases.set(
        alias,
        names
          .slice(i + 1, end + 1)
          .filter(Boolean)
          .join('.'),
      )
  }
  return aliases
}

// Parent nodes precede their inputs. Only plan-bearing keys create children.
// Index candidates, column lists and window specifications are metadata.
export function parseExecutionPlan(grid: Pick<Grid, 'rows' | 'columns'> & { sql?: string }) {
  const nodes: PlanNode[] = []
  function add(parent: PlanNode | undefined, operator: string, values: Partial<PlanNode>, op?: Operation) {
    const [kind, title] =
      op ?? (Object.hasOwn(operations, operator) ? operations[operator] : ['other', operator])
    const node: PlanNode = {
      id: nodes.length,
      parent: parent?.id,
      depth: parent ? parent.depth + 1 : 0,
      children: [],
      details: [],
      operator,
      kind,
      title,
      ...values,
    }
    nodes.push(node)
    parent?.children.push(node.id)
    return node
  }

  function postgres(n: Json, parent?: PlanNode) {
    const operator = text(n['Node Type'])
    if (!operator) return
    const step = add(parent, operator, {
      target:
        relation(n.Schema, n['Relation Name'] ?? n['CTE Name'] ?? n['Function Name'], n.Alias) ||
        text(n['Subplan Name']),
      hint: text(
        n['Hash Cond'] ??
          n['Merge Cond'] ??
          n['Join Filter'] ??
          n['Sort Key'] ??
          n['Group Key'] ??
          n['Join Type'],
      ),
      index: text(n['Index Name']),
      rows: number(n['Plan Rows']),
      cost: number(n['Total Cost']),
      costLabel: '子树总成本',
      actualRows: number(n['Actual Rows']),
      actualLoops: number(n['Actual Loops']),
      actualStartupTime: number(n['Actual Startup Time']),
      actualTotalTime: number(n['Actual Total Time']),
      buffers: buffers(n),
      details: fields(
        ['连接类型', n['Join Type']],
        ['哈希条件', n['Hash Cond']],
        ['归并条件', n['Merge Cond']],
        ['连接过滤', n['Join Filter']],
        ['索引条件', n['Index Cond']],
        ['复查条件', n['Recheck Cond']],
        ['过滤条件', n.Filter],
        ['一次性过滤', n['One-Time Filter']],
        ['分组键', n['Group Key']],
        ['排序键', n['Sort Key']],
        ['排序方式', n['Sort Method']],
        ['过滤移除行数', n['Rows Removed by Filter']],
        ['连接过滤移除行数', n['Rows Removed by Join Filter']],
        ['聚合策略', n.Strategy],
        ['扫描方向', n['Scan Direction']],
        ['子计划', n['Subplan Name']],
        ['输入位置', n['Parent Relationship']],
        ['计划进程数', n['Workers Planned']],
        ['启动成本', n['Startup Cost']],
        ['行宽（字节）', n['Plan Width']],
      ),
    })
    for (const input of list(n.Plans)) postgres(input, step)
  }

  function mysql(n: Json, key: string, parent?: PlanNode, title?: string) {
    const info = object(n.cost_info) ? n.cost_info : {}
    const windows = list(n.windows)
    const operator = key === 'table' ? text(n.access_type) || 'table' : key
    const filtered = number(n.filtered)
    const costs = fields(
      ['前缀成本', info.prefix_cost],
      ['查询块成本', info.query_cost],
      ['读取成本', info.read_cost],
      ['排序成本', info.sort_cost],
    )
    const step = add(
      parent,
      operator,
      {
        target: text(n.table_name) || (n.select_id != null ? '#' + text(n.select_id) : ''),
        hint: text(n.message),
        index: text(n.key),
        rows: number(n.rows_produced_per_join),
        examined: number(n.rows_examined_per_scan),
        cost: number(costs[0]?.[1]),
        costLabel: costs[0]?.[0],
        temporary:
          !!n.using_temporary_table ||
          windows.some(
            (w) =>
              !!w.using_temporary_table ||
              (object(w.frame_buffer) && !!w.frame_buffer.using_temporary_table),
          ),
        filesort: !!n.using_filesort || windows.some((w) => !!w.using_filesort),
        details: fields(
          ['说明', n.message],
          ['索引列', n.used_key_parts],
          ['关联引用', n.ref],
          ['索引条件', n.index_condition],
          ['过滤条件', n.attached_condition],
          ['分组过滤', n.having_condition],
          ['过滤后保留', filtered == null ? '' : filtered + '%'],
          ['候选索引', n.possible_keys],
          ['连接缓冲', n.using_join_buffer],
          ['覆盖索引', n.using_index && '是'],
          ['窗口函数', windows.map((w) => w.functions)],
          ['排序键', windows.map((w) => w.filesort_key)],
          ...costs.slice(1),
          ['计算成本', info.eval_cost],
          ['使用的列', n.used_columns],
        ),
      },
      title ? ['query', title] : mysqlBlocks[key],
    )
    mysqlInputs(n, step)
  }

  function mysqlInputs(n: Json, step: PlanNode) {
    for (const [name, child] of Object.entries(n)) {
      if (name === 'nested_loop' && Array.isArray(child)) {
        const inputs = list(child)
        const hash = inputs.some(
          (input) => object(input.table) && input.table.using_join_buffer === 'hash join',
        )
        const join = add(step, name, {}, [
          'join',
          hash ? (inputs.length === 2 ? '哈希连接' : '表连接') : '嵌套循环连接',
        ])
        for (const input of inputs) mysqlInputs(input, join)
        join.hint = join.children
          .map((id) => nodes[id].target)
          .filter(Boolean)
          .join(' · ')
      } else if (Object.hasOwn(subqueries, name)) {
        for (const sub of list(child)) {
          if (object(sub.query_block)) mysql(sub.query_block, 'query_block', step, subqueries[name])
        }
      } else if (object(child) && (name === 'table' || Object.hasOwn(mysqlBlocks, name))) {
        if (name === 'materialized_from_subquery' && object(child.query_block))
          mysql({ ...child, ...child.query_block, query_block: undefined }, name, step)
        else mysql(child, name, step)
      }
    }
  }

  // MySQL's second JSON format exposes an operator tree directly.
  const subplans = new Set<string>()
  function mysqlTree(n: Json, parent?: PlanNode) {
    if (n.subquery && n.heading) subplans.add(text(n.heading))
    const access = text(n.access_type)
    const operator = text(n.index_access_type ?? n.join_algorithm) || access
    const operation = text(n.operation)
    const step = add(
      parent,
      operator,
      {
        target: relation(n.schema_name, n.table_name, n.alias),
        hint: text(
          n.hash_condition ?? n.join_type ?? n.sort_fields ?? n.condition ?? n.limit ?? n.functions,
        ),
        index: text(n.index_name),
        rows: number(n.estimated_rows),
        cost: number(n.estimated_total_cost),
        temporary: !!n.temp_table || access === 'temp_table_aggregate',
        details: fields(
          ['连接类型', n.join_type],
          ['哈希条件', n.hash_condition],
          ['索引条件', n.lookup_condition],
          ['覆盖索引', n.covering && '是'],
          ['过滤条件', n.condition],
          ['排序键', n.sort_fields],
          ['去重', n.deduplication && '是'],
          ['函数', n.functions],
          ['限制行数', n.limit],
          ['使用的列', n.used_columns],
          [n.subquery ? '子查询' : '输入位置', n.heading],
          ['操作说明', operation],
        ),
      },
      Object.hasOwn(mysqlOperations, operator)
        ? mysqlOperations[operator]
        : ['other', operation.split(':')[0] || operator],
    )
    for (const input of list(n.inputs)) mysqlTree(input, step)
    // The same projection subquery may already be attached to an input (e.g. a window).
    for (const input of list(n.inputs_from_select_list)) {
      if (!subplans.has(text(input.heading))) mysqlTree(input, step)
    }
  }

  // MySQL 8.0/8.4 EXPLAIN ANALYZE uses an indented TREE, not the JSON
  // format used for estimates. Untimed nodes (e.g. Hash) still own inputs.
  function mysqlAnalyze(raw: string) {
    const aliases = mysqlAliases(grid.sql)
    const stack: { indent: number; node: PlanNode }[] = []
    for (const line of raw
      .trimEnd()
      .replace(/\r?\n(?![ \t]*->)/g, ' ')
      .split(/\r?\n/)) {
      const row = /^(\s*)->\s*(.+?)\s*$/.exec(line)
      if (!row) continue
      const indent = row[1].length
      while (stack.length && stack.at(-1)!.indent >= indent) stack.pop()
      const runtime = /\s+\((?:actual time=(\S+) rows=(\S+) loops=(\d+)|never executed)\)$/i.exec(row[2])
      const body = row[2].slice(0, runtime?.index)
      const cost = /\s+\(cost=(\S+?)(?: rows=(\S+))?\)$/.exec(body)
      const op = body.slice(0, cost?.index).trim()
      const [start, end] = runtime?.[1]?.split('..') ?? []
      const kind = treeOperators.find(([pattern]) => pattern.test(op))?.[1]
      const access = kind?.[0] === 'scan' || kind?.[0] === 'index'
      const table = access && /\bon (<[^>]+>|`[^`]+`|\S+)/i.exec(op)?.[1]
      const target = table ? table.replace(/^`|`$/g, '') : ''
      const operator = op.split(/: | on | \(/, 1)[0]
      const node = add(
        stack.at(-1)?.node,
        operator,
        {
          target: relation('', aliases.get(target), target),
          index: access ? /\busing (\S+)/i.exec(op)?.[1] : undefined,
          hint: access ? '' : op.slice(operator.length).replace(/^:?\s*/, ''),
          cost: number(cost?.[1].split('..').at(-1)),
          rows: number(cost?.[2]),
          actualStartupTime: number(start),
          actualTotalTime: number(end),
          actualRows: number(runtime?.[2]),
          actualLoops: runtime && !runtime[1] ? 0 : number(runtime?.[3]),
          temporary: /^(?:aggregate using )?temporary table/i.test(op),
          details: fields(['操作说明', op]),
        },
        kind,
      )
      stack.push({ indent, node })
    }
  }

  const data = grid.rows
  if (data[0]?.length === 1 && data[0][0]?.trimStart().startsWith('->')) {
    mysqlAnalyze(data.map((row) => row[0]).join('\n'))
    return nodes
  }
  if (data.length === 1 && data[0].length === 1) {
    try {
      const json: unknown = JSON.parse(data[0][0] ?? '')
      const root = Array.isArray(json) ? json[0] : json
      if (object(root)) {
        if (object(root.Plan)) {
          postgres(root.Plan)
          if (nodes.length)
            nodes[0].summary = {
              planningTime: number(root['Planning Time']),
              executionTime: number(root['Execution Time']),
              planningBuffers: buffers(root.Planning),
            }
        } else if (object(root.query_block)) {
          mysql(root.query_block, 'query_block')
          const aliases = mysqlAliases(grid.sql)
          for (const step of nodes) {
            const table = step.target && aliases.get(step.target)
            if (table) step.target = relation('', table, step.target)
          }
        } else if (root.operation && root.access_type) mysqlTree(root)
      }
    } catch {
      // An incomplete JSON cell is not a one-node plan. Keep the raw result available.
      return []
    }
    return nodes
  }

  const ids = new Map<string, PlanNode>()
  const names = grid.columns.map((c) => c.name.toLowerCase())
  for (const row of data) {
    if (row.length === 4 && !names.includes('table')) {
      const description = row[3] || 'Scan'
      const node = add(ids.get(row[1]!), description, {})
      if (row[0] != null) ids.set(row[0], node)
    } else {
      const entry = Object.fromEntries(names.map((name, i) => [name, row[i]]))
      add(undefined, entry.type || row[1] || '执行步骤', {
        target: entry.table || row[2] || '',
        examined: number(entry.rows),
        index: entry.key || '',
        temporary: /using temporary/i.test(entry.extra ?? ''),
        filesort: /using filesort/i.test(entry.extra ?? ''),
        details: fields(...grid.columns.map((c, i): Field => [c.name, row[i] ?? ''])),
      })
    }
  }
  return nodes
}

const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
export function estimate(value?: number) {
  if (value == null) return '—'
  if (value > 0 && value < 0.01) return '<0.01'
  return formatter.format(value)
}

// Both engines report node times in milliseconds, averaged over loops.
// A parent already includes its inputs. Never sum times across the tree.
export function cumulativeTime(n: PlanNode) {
  if (n.actualTotalTime == null || n.actualLoops === 0) return
  return n.actualTotalTime * (n.actualLoops ?? 1)
}

const measured = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })
export function actual(value?: number) {
  if (value == null) return '—'
  return value > 0 && value < 0.000001 ? '<0.000001' : measured.format(value)
}
