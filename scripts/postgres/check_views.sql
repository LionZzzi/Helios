-- 在 helios_demo 中执行。直接用明细的数量和单价复算，三组差异数均应为 0。
WITH orders AS (
    SELECT o.order_id, o.customer_id, o.ordered_at, o.status,
           (o.status IN ('paid', 'shipped')) AS is_sale,
           DATE_TRUNC('month', o.ordered_at AT TIME ZONE 'Asia/Shanghai')::date AS month_start,
           SUM(i.quantity * i.unit_price) AS amount
    FROM sales.orders o
    LEFT JOIN sales.order_items i USING (order_id)
    GROUP BY o.order_id
),
calendar AS (
    SELECT GENERATE_SERIES(MIN(month_start)::timestamp, MAX(month_start)::timestamp,
                           INTERVAL '1 month')::date AS month_start
    FROM orders
),
months AS (
    SELECT month_start, COALESCE(SUM(amount) FILTER (WHERE is_sale), 0) AS amount,
           COUNT(*) FILTER (WHERE is_sale) AS orders,
           COUNT(DISTINCT customer_id) FILTER (WHERE is_sale) AS customers
    FROM calendar LEFT JOIN orders USING (month_start)
    GROUP BY month_start
),
customers AS (
    SELECT c.customer_id, COALESCE(SUM(o.amount), 0) AS spent, COUNT(o.order_id) AS orders
    FROM crm.customers c
    LEFT JOIN orders o ON c.customer_id = o.customer_id AND o.is_sale
    GROUP BY c.customer_id
)
SELECT
    (SELECT COUNT(*) FROM orders o FULL JOIN analytics.order_summary s USING (order_id)
     WHERE (o.customer_id, o.ordered_at, o.status, o.amount, o.is_sale)
        IS DISTINCT FROM (s.customer_id, s.ordered_at, s.status, s.order_total, s.is_sale)
    ) AS order_errors,
    (SELECT COUNT(*) FROM months m FULL JOIN analytics.monthly_sales s USING (month_start)
     LEFT JOIN months p ON p.month_start = s.month_start - INTERVAL '1 month'
     WHERE (m.amount, m.orders, m.customers, p.amount,
            ROUND(100 * (m.amount - p.amount) / NULLIF(p.amount, 0), 2))
        IS DISTINCT FROM (s.total_sales, s.order_count, s.customer_count,
                          s.previous_month_sales, s.mom_growth_pct)
    ) AS month_errors,
    (SELECT COUNT(*) FROM customers c FULL JOIN analytics.customer_ranking r USING (customer_id)
     WHERE (c.spent, c.orders, 1 + (SELECT COUNT(DISTINCT spent) FROM customers WHERE spent > c.spent))
        IS DISTINCT FROM (r.total_spent, r.order_count, r.sales_rank)
    ) AS ranking_errors;
