-- 先按订单汇总明细，保留所有订单的金额。后续报表统一用 is_sale 判断成交。
CREATE VIEW analytics.order_summary AS
WITH item_totals AS (
    SELECT
        order_id,
        SUM(line_total) AS order_total,
        COUNT(*) AS product_count,
        SUM(quantity) AS total_quantity
    FROM sales.order_items
    GROUP BY order_id
)
SELECT
    o.order_id,
    o.customer_id,
    o.ordered_at,
    o.status,
    COALESCE(i.order_total, 0.00) AS order_total,
    c.name AS customer_name,
    c.city,
    COALESCE(i.product_count, 0) AS product_count,
    COALESCE(i.total_quantity, 0) AS total_quantity,
    COALESCE(o.status IN ('paid', 'shipped'), false) AS is_sale
FROM sales.orders AS o
LEFT JOIN item_totals AS i ON i.order_id = o.order_id
LEFT JOIN crm.customers AS c ON c.customer_id = o.customer_id;

-- 按上海本地时间划分自然月。所有有日期的订单界定月份范围，只有成交订单计入指标。
CREATE VIEW analytics.monthly_sales AS
WITH monthly AS (
    SELECT
        DATE_TRUNC('month', ordered_at AT TIME ZONE 'Asia/Shanghai') AS month_start,
        SUM(order_total) FILTER (WHERE is_sale) AS total_sales,
        COUNT(*) FILTER (WHERE is_sale) AS order_count,
        COUNT(DISTINCT customer_id) FILTER (WHERE is_sale) AS customer_count
    FROM analytics.order_summary
    WHERE ordered_at IS NOT NULL
    GROUP BY 1
),
months AS (
    SELECT GENERATE_SERIES(
        MIN(month_start), MAX(month_start), INTERVAL '1 month'
    ) AS month_start
    FROM monthly
),
filled AS (
    SELECT
        m.month_start::date AS month_start,
        COALESCE(s.total_sales, 0.00) AS total_sales,
        COALESCE(s.order_count, 0) AS order_count,
        COALESCE(s.customer_count, 0) AS customer_count
    FROM months AS m
    LEFT JOIN monthly AS s ON s.month_start = m.month_start
),
compared AS (
    SELECT
        filled.*,
        LAG(total_sales) OVER (ORDER BY month_start) AS previous_month_sales
    FROM filled
)
SELECT
    month_start,
    total_sales,
    order_count,
    customer_count,
    ROUND(total_sales / NULLIF(order_count, 0), 2) AS avg_order_value,
    previous_month_sales,
    -- 首月或上月销售额为零时，环比增幅无定义。
    ROUND(100 * (total_sales - previous_month_sales)
          / NULLIF(previous_month_sales, 0), 2) AS mom_growth_pct
FROM compared
ORDER BY month_start;

-- 成交条件放在连接中以保留零消费客户。同额并列，名次连续。
CREATE VIEW analytics.customer_ranking AS
WITH spending AS (
    SELECT
        c.customer_id,
        c.name AS customer_name,
        c.city,
        COALESCE(SUM(o.order_total), 0.00) AS total_spent,
        COUNT(o.order_id) AS order_count,
        ROUND(AVG(o.order_total), 2) AS avg_order_value,
        MAX(o.ordered_at) AS last_order_at
    FROM crm.customers AS c
    LEFT JOIN analytics.order_summary AS o
        ON o.customer_id = c.customer_id AND o.is_sale
    GROUP BY c.customer_id, c.name, c.city
)
SELECT
    DENSE_RANK() OVER (ORDER BY total_spent DESC) AS sales_rank,
    customer_name,
    total_spent,
    order_count,
    city,
    customer_id,
    avg_order_value,
    last_order_at
FROM spending
ORDER BY total_spent DESC, customer_id;
