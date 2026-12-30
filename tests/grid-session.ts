import { DatabaseSync } from 'node:sqlite'
import { expect, type Page } from '@playwright/test'
import type { Cell, Change, Request } from '../src/types'
import { connectTestSession } from './session'

// A fresh database per Playwright page keeps constraints and rollback testable
// without writing to a developer's saved connections.
function gridSession(page: Page) {
  const db = new DatabaseSync(':memory:')
  page.once('close', () => db.close())
  db.exec(`
    CREATE TABLE codes(id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    INSERT INTO codes VALUES (1, 'A'), (2, 'B');
    CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT, tag TEXT, a INTEGER, b INTEGER);
    INSERT INTO items VALUES (1, 'item-1', 'A', 2, 3);
    CREATE TABLE records(id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, c INTEGER, d INTEGER, status TEXT, tag TEXT, note TEXT);
    WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<101)
      INSERT INTO records SELECT n,n,n+1,n+2,n+3,'s'||(n%2),'r'||n,NULL FROM seq;
    CREATE VIEW active_records AS SELECT * FROM records WHERE status='s1';
  `)
  const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
  function query(sql: string, values: Cell[] = []) {
    const stmt = db.prepare(sql.replace(/^EXPLAIN FORMAT=JSON /i, 'EXPLAIN QUERY PLAN '))
    const columns = stmt.columns().map((c) => ({ name: c.name, ty: c.type ?? '' }))
    if (!columns.length) return { columns, rows: [], affected: Number(stmt.run(...values).changes) }
    const rows = stmt
      .all(...values)
      .map((row) => Object.values(row).map((v) => (v === null ? null : String(v))))
    return { columns, rows, affected: 0 }
  }
  function apply(table: string, change: Change) {
    if (change.kind === 'delete')
      return db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(change.before.id)
    const keys = Object.keys(change.values).map(quote)
    const values = Object.values(change.values)
    if (change.kind === 'insert')
      return db
        .prepare(
          'INSERT INTO ' +
            table +
            ' (' +
            keys.join(',') +
            ') VALUES (' +
            keys.map(() => '?').join(',') +
            ')',
        )
        .run(...values)
    return db
      .prepare('UPDATE ' + table + ' SET ' + keys.map((k) => k + '=?').join(',') + ' WHERE id=?')
      .run(...values, change.before.id)
  }
  return (r: Request) => {
    switch (r.action) {
      case 'objects':
        return query("SELECT name,upper(type) FROM sqlite_schema WHERE type IN ('table','view')").rows
      case 'ddl':
        return db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(r.table.name)?.sql
      case 'transaction':
        return db.exec(r.op)
      case 'query':
        return {
          sets: r.sql
            .split(';')
            .filter((s) => s.trim())
            .map((sql) => query(sql.trim())),
        }
      case 'commit': {
        db.exec('BEGIN')
        try {
          for (const change of r.changes) apply(quote(r.table.name), change)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        return
      }
      case 'page': {
        const table = quote(r.table.name)
        const columns = db
          .prepare('PRAGMA table_xinfo(' + table + ')')
          .all()
          .map((c) => ({
            name: c.name,
            ty: c.type,
            pk: !!c.pk,
            generated: !!c.hidden,
            default: c.pk && c.type === 'INTEGER' ? 'auto' : null,
          }))
        let sql = 'SELECT * FROM ' + table
        const params: string[] = []
        if (r.filter) {
          const clauses = r.filter.conditions.map(({ column, op, value }) => {
            const col = quote(column)
            if (op === 'null') return col + ' IS NULL'
            if (op === 'notNull') return col + ' IS NOT NULL'
            params.push(value)
            if (op === 'contains') return 'instr(' + col + ', ?) > 0'
            if (op === 'notContains') return 'instr(' + col + ', ?) = 0'
            if (op === 'startsWith') return 'instr(' + col + ', ?) = 1'
            if (op === 'endsWith') {
              params.push(value)
              return 'substr(' + col + ', -length(?)) = ?'
            }
            return col + ' ' + { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[op] + ' ?'
          })
          sql += ' WHERE ' + clauses.join(r.filter.logic === 'OR' ? ' OR ' : ' AND ')
        }
        if (r.sort) sql += ' ORDER BY ' + quote(r.sort) + (r.desc ? ' DESC' : ' ASC')
        sql += ' LIMIT ' + (r.size + 1) + ' OFFSET ' + (r.page - 1) * r.size
        const { rows } = query(sql, params)
        return {
          columns,
          rows: rows.slice(0, r.size),
          truncated: rows.length > r.size,
          affected: 0,
          sql,
          reason: r.table.name === 'active_records' ? '视图仅可浏览' : '',
        }
      }
      default:
        throw Error(r.action)
    }
  }
}

export async function openWorkspace(page: Page) {
  await connectTestSession(page, gridSession(page))
  await page.locator('.tree-row').getByText('records', { exact: true }).click()
  await expect(page.locator('.grid-view tbody tr')).toHaveCount(100)
  await page.locator('.toolbar').getByText('新建查询').click()
  await page.getByLabel('SQL 编辑器').click()
  await page.keyboard.insertText('SELECT id FROM records LIMIT 2')
  await page.keyboard.press('Meta+Enter')
  await expect(page.locator('.results tbody tr')).toHaveCount(2)
  await page.getByTitle('SQL 库 (⌘⇧L)', { exact: true }).click()
}
