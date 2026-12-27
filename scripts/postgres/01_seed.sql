CREATE SCHEMA crm;
CREATE SCHEMA sales;
CREATE SCHEMA analytics;

CREATE TABLE crm.customers (
    customer_id bigint PRIMARY KEY,
    name text NOT NULL,
    city text NOT NULL,
    email text UNIQUE,
    joined_on date NOT NULL,
    is_member boolean NOT NULL
);

CREATE TABLE sales.products (
    product_id bigint PRIMARY KEY,
    name text NOT NULL,
    category text NOT NULL,
    list_price numeric(12,2) NOT NULL CHECK (list_price > 0),
    attributes jsonb NOT NULL
);

CREATE TABLE sales.orders (
    order_id bigint PRIMARY KEY,
    customer_id bigint NOT NULL REFERENCES crm.customers (customer_id),
    ordered_at timestamptz NOT NULL,
    status text NOT NULL CHECK (status IN ('paid', 'shipped', 'pending', 'cancelled')),
    note text
);

CREATE TABLE sales.order_items (
    order_id bigint REFERENCES sales.orders (order_id),
    product_id bigint REFERENCES sales.products (product_id),
    quantity int NOT NULL CHECK (quantity > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0),
    line_total numeric(14,2) GENERATED ALWAYS AS (quantity * unit_price) STORED,
    PRIMARY KEY (order_id, product_id)
);

INSERT INTO crm.customers (customer_id, name, city, email, joined_on, is_member) VALUES
    ( 1, '林知夏', '杭州', 'zhixia@example.com',    '2023-03-18', true),
    ( 2, '陈一帆', '上海', 'yifan@example.com',     '2023-05-02', true),
    ( 3, '周小满', '成都', NULL,                    '2023-06-11', false),
    ( 4, '陆清禾', '南京', 'qinghe@example.com',    '2023-08-23', true),
    ( 5, '许星野', '深圳', 'xingye@example.com',    '2023-10-09', true),
    ( 6, '沈明川', '杭州', 'mingchuan@example.com', '2023-12-16', false),
    ( 7, '叶听雨', '北京', 'tingyu@example.com',    '2024-01-07', true),
    ( 8, '方朝阳', '广州', NULL,                    '2024-02-21', false),
    ( 9, '程书言', '成都', 'shuyan@example.com',    '2024-03-15', true),
    (10, '顾南乔', '上海', 'nanqiao@example.com',   '2024-04-08', false),
    (11, '苏亦然', '武汉', 'yiran@example.com',     '2024-05-19', true),
    (12, '吴子安', '深圳', NULL,                    '2024-07-12', false),
    (13, '江晚晴', '杭州', 'wanqing@example.com',   '2024-08-26', true),
    (14, '梁景明', '北京', 'jingming@example.com',  '2024-09-03', false),
    (15, '唐若溪', '广州', 'ruoxi@example.com',     '2024-11-17', true),
    (16, '夏初阳', '南京', NULL,                    '2024-12-22', false);

INSERT INTO sales.products (product_id, name, category, list_price, attributes) VALUES
    ( 1, '山岚手冲壶', '咖啡器具', 189.00, '{"材质":"不锈钢","容量毫升":600}'),
    ( 2, '晨雾滤杯',   '咖啡器具',  69.50, '{"材质":"陶瓷","颜色":"月白"}'),
    ( 3, '原木手摇磨', '咖啡器具', 259.00, '{"材质":"榉木","档位":12}'),
    ( 4, '青柚保温杯', '随行用品',  99.00, '{"容量毫升":450,"颜色":"浅绿"}'),
    ( 5, '远山帆布袋', '随行用品',  45.00, '{"颜色":"米白","有内袋":true}'),
    ( 6, '晴川折叠伞', '随行用品',  79.90, '{"颜色":"雾蓝","自动开合":true}'),
    ( 7, '方格手账本', '文具',      32.80, '{"规格":"A5","页数":160}'),
    ( 8, '细尖签字笔', '文具',      12.50, '{"笔尖毫米":0.5,"颜色":"黑色"}'),
    ( 9, '四季便签纸', '文具',      16.00, '{"张数":100,"颜色":["浅黄","浅绿"]}'),
    (10, '暖光阅读灯', '桌面用品', 169.00, '{"功率瓦":8,"可调光":true}'),
    (11, '竹制收纳盒', '桌面用品',  58.00, '{"材质":"竹","分格数":4}'),
    (12, '软木杯垫',   '桌面用品',  19.90, '{"直径厘米":10,"套装件数":2}');

-- 2025 年共 200 单。每 19 单中客户 1 至 5 各下两单，6 至 14 各下一单，15 和 16 未下单。
INSERT INTO sales.orders (order_id, customer_id, ordered_at, status, note)
SELECT n,
       1 + (n * 7 % 19) % 14,
       (timestamp '2025-01-01 09:00' + (n * 9 / 5) * interval '1 day'
        + (n * 137 % 600) * interval '1 minute') AT TIME ZONE 'Asia/Shanghai',
       CASE
           WHEN n % 10 = 0 THEN 'cancelled'
           WHEN n % 10 = 3 THEN 'pending'
           WHEN n % 10 IN (1, 4, 6) THEN 'paid'
           ELSE 'shipped'
       END,
       CASE n % 11
           WHEN 0 THEN '请用简易包装'
           WHEN 1 THEN '工作日送达'
           WHEN 2 THEN '附赠留言卡'
       END
FROM generate_series(1, 200) AS orders(n);

-- 每单依次选取 1 至 4 件不同商品，共 500 行。步长 5 与商品数 12 互质，单内不会重复。
INSERT INTO sales.order_items (order_id, product_id, quantity, unit_price)
SELECT o.order_id, p.product_id, 1 + (o.order_id + i * 2) % 3, p.list_price
FROM sales.orders AS o
CROSS JOIN LATERAL generate_series(0, (o.order_id - 1) % 4) AS items(i)
JOIN sales.products AS p ON p.product_id = 1 + (o.order_id * 7 + o.order_id / 12 + i * 5) % 12;
