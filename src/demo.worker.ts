import init, { type Database, type SqlValue } from 'sql.js'
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import type { LineageMetadata } from './lineage/model'
import {
  demoName,
  type Cell,
  type Column,
  type Request,
  type Grid,
  type Change,
  type Page,
  type Table,
} from './types'

// Match the stored definition, since a user can replace a demo view under the same name.
const demoViewSources = new Map([
  ["CREATE VIEW paid_orders AS SELECT * FROM orders WHERE status = '已付款'", 'orders'],
  [
    'CREATE VIEW inventory AS SELECT category, SUM(stock) AS total FROM products GROUP BY category',
    'products',
  ],
])

// SQLite has no catalog comments. Keep example annotations tied to the
// original definitions so a replacement table or view won't pick them up.
type DemoComment = [string, Record<string, string>]
const demoComments = new Map<string, DemoComment>()
const orderFields = {
  id: '订单编号',
  customer_id: '客户编号',
  product_id: '商品编号',
  quantity: '商品数量',
  amount: '订单金额',
  status: '订单状态',
  created_at: '下单时间',
}
const annotations: Record<string, DemoComment> = {
  orders: ['订单明细', orderFields],
  paid_orders: ['已付款订单', orderFields],
  customers: [
    '客户信息',
    { id: '客户编号', name: '客户姓名', city: '所在城市', email: '电子邮箱', joined_at: '注册日期' },
  ],
  products: [
    '商品信息',
    { id: '商品编号', name: '商品名称', category: '商品分类', price: '销售单价', stock: '库存数量' },
  ],
  inventory: ['分类库存', { category: '商品分类', total: '库存总量' }],
  shipments: [
    '发货记录',
    {
      id: '发货编号',
      order_id: '订单编号',
      carrier: '承运商',
      tracking_no: '运单号',
      shipped_at: '发货时间',
    },
  ],
  categories: ['商品分类', { id: '分类编号', name: '分类名称' }],
}

let dbReady = init({ locateFile: () => wasmUrl }).then((SQL) => {
  const db = new SQL.Database()
  db.run(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE customers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, city TEXT NOT NULL, email TEXT UNIQUE, joined_at DATE);
    CREATE TABLE products(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT, price NUMERIC NOT NULL, stock INTEGER DEFAULT 0);
    CREATE TABLE orders(id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers, product_id INTEGER NOT NULL REFERENCES products, quantity INTEGER DEFAULT 1, amount NUMERIC NOT NULL, status TEXT DEFAULT '待付款', created_at DATETIME DEFAULT CURRENT_TIMESTAMP, note TEXT);
    CREATE TABLE shipments(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER REFERENCES orders, carrier TEXT, tracking_no TEXT, shipped_at DATETIME);
    CREATE TABLE categories(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL);
  `)
  for (const sql of demoViewSources.keys()) db.run(sql)
  for (const [name, sql] of db.exec(
    "SELECT name, sql FROM main.sqlite_schema WHERE type IN ('table', 'view')",
  )[0].values) {
    const annotation = annotations[String(name)]
    if (annotation) demoComments.set(String(sql), annotation)
  }
  const names =
    '陈一帆 林晓雨 周知远 刘畅 孙晓禾 赵雯 吴鸣 张宇 许清然 李明哲 郑心怡 唐宁 沈月 王晓鹏 宋佳 方辰 黄思远 杜青 何俊 陆明 罗静 郭卓 季南 魏安'.split(
      ' ',
    )
  const cities = '上海 杭州 深圳 成都 北京 南京 苏州 广州 武汉 厦门 西安 重庆'.split(' ')
  const products =
    '无线机械键盘 桌面支架 陶瓷马克杯 帆布通勤包 旅行手账 降噪耳机 金属书签 便携充电器 摄影背带 原木收纳盒 无线鼠标 阅读灯 棉麻桌垫 随行咖啡杯 便携音箱 线圈笔记本'.split(
      ' ',
    )
  const categories = '数码 办公 生活 出行 文具'.split(' ')
  const prices = [459, 129, 69, 189, 48, 799, 26, 229, 119, 139, 299, 199, 89, 159, 349, 32]
  categories.forEach((c) => db.run('INSERT INTO categories (name) VALUES (?)', [c]))
  names.forEach((n, i) =>
    db.run('INSERT INTO customers (name,city,email,joined_at) VALUES (?,?,?,?)', [
      n,
      cities[i % 12],
      `client${i + 1}@example.com`,
      `2026-03-${String(i + 1).padStart(2, '0')}`,
    ]),
  )
  products.forEach((p, i) =>
    db.run('INSERT INTO products (name,category,price,stock) VALUES (?,?,?,?)', [
      p,
      categories[i % 5],
      prices[i],
      (19 + i * 37) % 156,
    ]),
  )
  for (let i = 0; i < 158; i++) {
    const j = (7 * i + 3) % 16,
      qty = 1 + (i % 3),
      status = ['已付款', '已发货', '已付款', '已取消', '已付款', '待付款', '已完成'][i % 7]
    const day = new Date(Date.UTC(2026, 10, 1, 7, 15) + i * 11742000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ')
    db.run('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?)', [
      10001 + i,
      ((5 * i + 7) % 24) + 1,
      j + 1,
      qty,
      prices[j] * qty,
      status,
      day,
      i % 6 ? null : '工作日配送',
    ])
    if (status === '已发货')
      db.run('INSERT INTO shipments (order_id,carrier,tracking_no,shipped_at) VALUES (?,?,?,?)', [
        10001 + i,
        '顺丰速运',
        'SF104673' + i,
        day,
      ])
  }
  return db
})

const q = (s: string) => '"' + s.replaceAll('"', '""') + '"'
const cell = (v: SqlValue): Cell =>
  v === null
    ? null
    : v instanceof Uint8Array
      ? '0x' + Array.from(v, (b) => b.toString(16).padStart(2, '0')).join('')
      : String(v)
function schema(db: Database, name: string, namespace?: string) {
  const prefix = namespace ? q(namespace) + '.' : ''
  const info = db.exec(`PRAGMA ${prefix}table_xinfo(${q(name)})`)[0]
  if (!info) throw Error('表或视图不存在，请刷新连接树')
  const cols = info.values.map(([, field, type, required, def, pk, hidden]): Column => ({
    name: String(field),
    ty: String(type || 'text').toLowerCase(),
    nullable: !required && !pk,
    generated: Boolean(hidden),
    pk: Boolean(pk),
    default: cell(def),
  }))
  const keys = cols.filter((c) => c.pk)
  if (keys.length === 1 && keys[0].ty === 'integer') keys[0].generated = true
  return cols
}
function lineageMetadata(db: Database, table: Table): LineageMetadata {
  if (table.schema !== 'main') throw Error('演示库仅支持 main 模式')
  const [kind, definition] =
    db.exec(
      "SELECT type, sql FROM main.sqlite_schema WHERE name = ? COLLATE NOCASE AND type IN ('table','view')",
      [table.name],
    )[0]?.values[0] ?? []
  if (kind !== 'table' && kind !== 'view') throw Error('表或视图不存在，请刷新连接树')
  const columns = schema(db, table.name, 'main')
  const annotation = demoComments.get(String(definition))
  if (annotation) for (const column of columns) column.comment = annotation[1][column.name]
  const metadata: LineageMetadata = { kind, comment: annotation?.[0], columns, dependencies: [] }
  if (kind === 'table') return metadata
  const source = demoViewSources.get(String(definition))
  if (source) metadata.dependencies.push({ schema: 'main', name: source })
  else metadata.warning = '演示库仅能识别内置视图的直接上游'
  return metadata
}
function page(db: Database, r: Page): Grid {
  const cols = schema(db, r.table.name),
    params: string[] = []
  let sql = 'SELECT * FROM ' + q(r.table.name)
  if (r.filter) {
    const f = r.filter
    const key = q(f.column)
    sql +=
      ' WHERE ' +
      (f.op === 'null'
        ? key + ' IS NULL'
        : f.op === 'eq'
          ? key + ' = ?'
          : `instr(CAST(${key} AS TEXT), ?) > 0`)
    if (f.op !== 'null') params.push(f.value)
  }
  const sort = r.sort || cols.find((c) => c.pk)?.name
  if (sort) sql += ' ORDER BY ' + q(sort) + (r.desc ? ' DESC' : ' ASC')
  const offset = (r.page - 1) * r.size
  sql += ` LIMIT ${r.size + 1} OFFSET ${offset}`
  const rows = db.exec(sql, params)[0]?.values ?? []
  return {
    columns: cols,
    rows: rows.slice(0, r.size).map((row) => row.map(cell)),
    sql,
    truncated: rows.length > r.size,
    affected: 0,
    reason: cols.some((c) => c.pk) ? '' : '视图或无主键表，仅可浏览',
  }
}
function apply(db: Database, table: string, changes: Change[]) {
  const cols = schema(db, table)
  if (!cols.some((c) => c.pk)) throw Error('对象只读')
  db.run('BEGIN')
  try {
    for (const change of changes) {
      const values = change.kind === 'delete' ? {} : change.values
      const fields = Object.keys(values),
        params = Object.values(values)
      if (change.kind === 'insert') {
        db.run(
          'INSERT INTO ' +
            q(table) +
            (fields.length ? ` (${fields.map(q)}) VALUES (${fields.map(() => '?')})` : ' DEFAULT VALUES'),
          params,
        )
      } else {
        const where = cols.map((c) => q(c.name) + ' IS ?').join(' AND ')
        const cmd =
          change.kind === 'delete'
            ? 'DELETE FROM ' + q(table)
            : 'UPDATE ' + q(table) + ' SET ' + fields.map((f) => q(f) + ' = ?').join(', ')
        db.run(cmd + ' WHERE ' + where, [...params, ...cols.map((c) => change.before[c.name])])
      }
      if (db.getRowsModified() !== 1) throw Error('记录已变化，本次提交已回滚。请刷新后重试。')
    }
    db.run('COMMIT')
  } catch (e) {
    db.run('ROLLBACK')
    throw e
  }
}
function query(db: Database, sql: string, confirmed: boolean) {
  const sets: Grid[] = []
  if (!confirmed) db.run('PRAGMA query_only=ON')
  try {
    for (const statement of db.iterateStatements(sql)) {
      const fields = statement.getColumnNames()
      const result: Grid = {
        columns: fields.map((name) => ({ name, ty: '' })),
        rows: [],
        truncated: false,
        affected: 0,
        sql: '',
        reason: '查询结果只读',
      }
      while (statement.step()) {
        if (result.rows.length < 1000) result.rows.push(statement.get().map(cell))
        else result.truncated = true
      }
      if (!fields.length) result.affected = db.getRowsModified()
      sets.push(result)
    }
  } finally {
    if (!confirmed) db.run('PRAGMA query_only=OFF')
  }
  if (!sets.length) throw Error('未找到可执行的 SQL')
  return { sets }
}
const txs = new Map<string, { db: Database; version: number }>()
let version = 0
async function clone(bytes: Uint8Array) {
  const SQL = await init({ locateFile: () => wasmUrl })
  const db = new SQL.Database(bytes)
  db.run('PRAGMA foreign_keys=ON')
  return db
}
function snapshot(db: Database) {
  const bytes = db.export()
  db.run('PRAGMA foreign_keys=ON')
  return bytes
}
async function handle(r: Request) {
  const db = await dbReady
  switch (r.action) {
    case 'transaction': {
      if (r.op === 'begin') {
        txs.set(r.token, { db: await clone(snapshot(db)), version })
        return
      }
      const tx = txs.get(r.token)
      if (!tx) throw Error('事务已结束')
      txs.delete(r.token)
      if (r.op === 'rollback' || tx.version !== version) {
        tx.db.close()
        if (r.op === 'commit') throw Error('演示库数据已有变化，事务已回滚')
      } else {
        version++
        dbReady = Promise.resolve(tx.db)
        db.close()
      }
      return
    }
    case 'catalog':
      return (
        db.exec(
          "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'",
        )[0]?.values ?? []
      ).flatMap(([s]) => {
        const { columns, comment } = lineageMetadata(db, { schema: 'main', name: String(s) })
        return columns.map((c) => [s, c.name, c.ty, c.comment, comment])
      })
    case 'ddl':
      return (
        db.exec("SELECT sql FROM sqlite_master WHERE name=? AND type IN ('table','view')", [
          r.table.name,
        ])[0]?.values[0]?.[0] + ';'
      )

    case 'databases':
      return [[demoName]]
    case 'schemas':
      return [['main']]
    case 'objects':
      return (
        db.exec(
          "SELECT name,upper(type) FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )[0]?.values ?? []
      )
    case 'columns':
      return lineageMetadata(db, r.table).columns
    case 'viewConsumers':
    case 'viewDefinition': {
      if (r.table.schema !== 'main') throw Error('演示库仅支持 main 模式')
      const views = db.exec("SELECT name, sql FROM main.sqlite_schema WHERE type='view'")[0]?.values ?? []
      if (r.action === 'viewDefinition') {
        const definition = views.find(([name]) => name === r.table.name)?.[1]
        return typeof definition === 'string' && demoViewSources.has(definition)
          ? definition.replace(/^CREATE VIEW \w+ AS /i, '')
          : null
      }
      return views
        .filter(([, sql]) => demoViewSources.get(String(sql)) === r.table.name)
        .map(([name]) => ({ schema: 'main', name }))
    }
    case 'lineageMetadata':
      return lineageMetadata(db, r.table)
    case 'page':
      return page(db, r)
    case 'query':
      if (r.transaction) {
        const tx = txs.get(r.transaction)
        if (!tx) throw Error('事务已结束')
        try {
          if (/(?:^|;)\s*(?:BEGIN|END|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(r.sql))
            throw Error('请使用工具栏提交或回滚')
          return query(tx.db, r.sql, r.confirmed)
        } catch (e) {
          tx.db.close()
          txs.delete(r.transaction)
          throw e
        }
      }
      if (r.confirmed) version++
      return query(db, r.sql, r.confirmed)
    case 'commit':
      version++
      return apply(db, r.table.name, r.changes)
  }
}
let queue = Promise.resolve()
self.onmessage = ({ data: { key, request, restore } }) => {
  queue = queue.then(async () => {
    try {
      if (restore) {
        ;(await dbReady).close()
        dbReady = clone(restore)
      }
      const value = await handle(request)
      const changed =
        request.action === 'commit' ||
        (request.action === 'transaction' && request.op === 'commit') ||
        (request.action === 'query' && request.confirmed && !request.transaction)
      self.postMessage({ key, value, backup: changed ? snapshot(await dbReady) : undefined })
    } catch (e) {
      self.postMessage({ key, error: e instanceof Error ? e.message : String(e) })
    }
  })
}
