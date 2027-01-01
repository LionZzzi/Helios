import { expect, test, type Page } from '@playwright/test'
import { connectTestSession } from './session'

type Routine = { name: string; args: string; body: string }
async function scan(page: Page, procedures: Routine[], tables: Record<string, string[]>) {
  await connectTestSession(
    page,
    (request) => {
      if (request.action === 'schemas') return [['sales'], ['inventory']]
      if (request.action === 'objects') return []
      if (request.action === 'browse')
        return procedures.flatMap(({ name, args }, i) => {
          const [schema, label] = name.split('.')
          return schema === request.schema ? [[label, args, '', String(i + 1)]] : []
        })
      if (request.action === 'objectSource') {
        const { name, args, body } = procedures[Number(request.identity) - 1]
        return `CREATE OR REPLACE PROCEDURE ${name}(${args})
 LANGUAGE plpgsql
AS $procedure$
${body}
$procedure$`
      }
      if (request.action === 'lineageMetadata') {
        const { schema, name } = request.table
        const columns = tables[schema + '.' + name].map((name) => ({ name, ty: 'numeric' }))
        return { kind: 'table', columns, dependencies: [] }
      }
      if (request.action === 'ddl') {
        const { schema, name } = request.table
        const fields = tables[schema + '.' + name].map((column) => column + ' numeric')
        return `CREATE TABLE ${schema}.${name} (${fields.join(', ')})`
      }
      throw Error(request.action)
    },
    'postgres',
  )
  await page.locator('.tree').getByText('main', { exact: true }).click({ button: 'right' })
  await page.locator('.db-menu').getByRole('button', { name: '全库血缘扫描' }).click()
  const workspace = page.getByRole('region', { name: '数据库血缘图谱' })
  await expect(workspace.getByLabel('血缘画布', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '字段血缘', exact: true }).click()
  return (name: string) => page.getByRole('button', { name: '字段 ' + name, exact: true })
}

test('PG 过程参数参与计算、联表和过滤时保留可确认的来源，未知列只影响自身', async ({ page }) => {
  const field = await scan(
    page,
    [
      {
        name: 'sales.discount',
        args: 'IN p_id bigint, IN p_rate numeric',
        body: `BEGIN
    UPDATE sales.orders SET total = round(total * (1 - p_rate), 2) WHERE id = p_id;
    INSERT INTO inventory.log (product_id, stock_after, note)
    SELECT i.product_id, p.stock, 'order ' || p_id
    FROM sales.items i JOIN inventory.products p ON p.id = i.product_id WHERE i.order_id = p_id;
    INSERT INTO sales.summary (amount, extra) SELECT total, missing_column FROM sales.orders;
    END;`,
      },
    ],
    {
      'sales.orders': ['id', 'total'],
      'sales.items': ['product_id', 'order_id'],
      'inventory.products': ['id', 'stock'],
      'inventory.log': ['product_id', 'stock_after', 'note'],
      'sales.summary': ['amount', 'extra'],
    },
  )
  await field('inventory.log.stock_after').click()
  await expect(field('inventory.products.stock')).toHaveClass(/linked/)
  await expect(field('sales.items.product_id')).not.toHaveClass(/linked/)
  await field('inventory.log.product_id').click()
  await expect(field('sales.items.product_id')).toHaveClass(/linked/)
  await field('sales.summary.amount').click()
  await expect(field('sales.orders.total')).toHaveClass(/linked/)
  await expect(field('sales.discount(IN p_id bigint, IN p_rate numeric).total')).toHaveClass(/linked/)
  await expect(field('sales.orders.p_rate')).toHaveCount(0)
  await expect(field('sales.discount(IN p_id bigint, IN p_rate numeric).extra')).toHaveCount(0)
})

test('PG 过程按顺序追溯行变量、锁定读取、变量计算、RETURNING INTO 和 VALUES', async ({ page }) => {
  const field = await scan(
    page,
    [
      {
        name: 'sales.place',
        args: 'IN p_id integer, IN p_qty integer',
        body: `DECLARE
      v_item inventory.products%ROWTYPE;
      v_id bigint;
      v_time timestamptz;
      v_cost numeric;
      v_total numeric := 0;
    BEGIN
      INSERT INTO sales.orders (total) VALUES (0) RETURNING id, created_at INTO v_id, v_time;
      SELECT * INTO STRICT v_item FROM inventory.products WHERE id = p_id FOR UPDATE;
      v_cost := v_item.price * p_qty;
      v_total := v_total + v_cost;
      INSERT INTO sales.items (order_id, order_date, price, qty)
        VALUES (v_id, v_time, v_item.price, p_qty);
      UPDATE sales.orders SET total = round(v_total, 2) WHERE id = v_id;
    END;`,
      },
    ],
    {
      'sales.orders': ['id', 'created_at', 'total'],
      'sales.items': ['order_id', 'order_date', 'price', 'qty'],
      'inventory.products': ['id', 'price', 'stock'],
    },
  )
  await field('sales.items.price').click()
  await expect(field('inventory.products.price')).toHaveClass(/linked/)
  await expect(field('inventory.products.stock')).not.toHaveClass(/linked/)
  await expect(field('inventory.products.id')).not.toHaveClass(/linked/)
  await page.getByRole('button', { name: '影响条件', exact: true }).click()
  await expect(field('inventory.products.id')).toHaveClass(/linked/)
  await page.getByRole('button', { name: '影响条件', exact: true }).click()
  await field('sales.items.order_id').click()
  await expect(field('sales.orders.id')).toHaveClass(/linked/)
  await expect(field('sales.orders.created_at')).not.toHaveClass(/linked/)
  await field('sales.items.order_date').click()
  await expect(field('sales.orders.created_at')).toHaveClass(/linked/)
  await field('sales.orders.total').click()
  await expect(field('inventory.products.price')).toHaveClass(/linked/)
})

test('PG 跨模式 CALL 只传递相应参数的来源，重载和未限定模式的调用不猜测', async ({ page }) => {
  const field = await scan(
    page,
    [
      {
        name: 'sales.dispatch',
        args: 'IN p_id integer',
        body: `DECLARE r RECORD;
 BEGIN
 SELECT id, stock INTO r FROM inventory.products WHERE id = p_id FOR UPDATE;
 CALL inventory.save_item(r.id, r.stock);
 CALL inventory.ambiguous(r.stock);
 CALL save_item(r.stock, r.id);
 END;`,
      },
      {
        name: 'inventory.save_item',
        args: 'IN p_product integer, IN p_stock integer',
        body: `BEGIN
 INSERT INTO inventory.log (product_id,stock_after) VALUES (p_product,p_stock + 1);
 END;`,
      },
      ...['integer', 'text'].map((ty) => ({
        name: 'inventory.ambiguous',
        args: 'IN p_value ' + ty,
        body: 'BEGIN INSERT INTO inventory.other (amount) VALUES(p_value); END;',
      })),
    ],
    {
      'inventory.products': ['id', 'stock'],
      'inventory.log': ['product_id', 'stock_after'],
      'inventory.other': ['amount'],
    },
  )
  await field('inventory.log.product_id').click()
  await expect(field('inventory.products.id')).toHaveClass(/linked/)
  await expect(field('inventory.products.stock')).not.toHaveClass(/linked/)
  await field('inventory.log.stock_after').click()
  await expect(field('inventory.products.stock')).toHaveClass(/linked/)
  await expect(field('inventory.products.id')).not.toHaveClass(/linked/)
  await field('inventory.other.amount').click()
  await expect(field('inventory.products.stock')).not.toHaveClass(/linked/)
})

test('PG 分支保留多条可能来源，重新赋值和动态 INTO 不沿用旧来源', async ({ page }) => {
  const field = await scan(
    page,
    [
      {
        name: 'sales.pick',
        args: 'IN preferred boolean',
        body: `DECLARE
        v_price numeric;
        v_other numeric;
      BEGIN
        IF preferred THEN
          SELECT price INTO v_price FROM sales.primary_items;
        ELSE
          SELECT price INTO v_price FROM sales.backup_items;
        END IF;
        INSERT INTO sales.result (mixed) VALUES (v_price);
        SELECT price INTO v_price FROM sales.primary_items;
        INSERT INTO sales.result (replaced) VALUES (v_price);
        EXECUTE 'SELECT price FROM sales.hidden' INTO v_price;
        SELECT price INTO v_other FROM sales.backup_items;
        INSERT INTO sales.result (unknown, known) VALUES (v_price, v_other);
        SELECT price, missing INTO v_price, v_other FROM sales.primary_items;
        INSERT INTO sales.result (verified, unverified) VALUES (v_price, v_other);
      END;`,
      },
    ],
    {
      'sales.primary_items': ['price'],
      'sales.backup_items': ['price'],
      'sales.result': ['mixed', 'replaced', 'unknown', 'known', 'verified', 'unverified'],
    },
  )
  await field('sales.result.mixed').click()
  await expect(field('sales.primary_items.price')).toHaveClass(/linked/)
  await expect(field('sales.backup_items.price')).toHaveClass(/linked/)
  await field('sales.result.replaced').click()
  await expect(field('sales.primary_items.price')).toHaveClass(/linked/)
  await expect(field('sales.backup_items.price')).not.toHaveClass(/linked/)
  await field('sales.result.unknown').click()
  await expect(field('sales.primary_items.price')).not.toHaveClass(/linked/)
  await expect(field('sales.backup_items.price')).not.toHaveClass(/linked/)
  await field('sales.result.known').click()
  await expect(field('sales.backup_items.price')).toHaveClass(/linked/)
  await expect(field('sales.hidden.price')).toHaveCount(0)
  await field('sales.result.verified').click()
  await expect(field('sales.primary_items.price')).toHaveClass(/linked/)
  await field('sales.result.unverified').click()
  await expect(field('sales.backup_items.price')).not.toHaveClass(/linked/)
})
