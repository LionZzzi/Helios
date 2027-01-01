# Helios 血缘分析功能差距清单

## 本轮实现进度

初次核对的基线和复现输入保留在下方。当前用法见 [血缘分析](../README.md#血缘分析)。

- [x] **01–05 的准确性用例**　已按列序匹配写入、切断清空前的旧值、传递跨层行集影响、展开已知投影、区分筛选与连接口径。用例见 [双数据库方言回归](../tests/lineage-accuracy.spec.ts)。缺少完整目录时仍保留待定，旧快照不含可比较的口径。
- [x] **06 改表预检**　结构编辑页自动扫描可见视图、读写引用、参与条件的字段。支持查看 SQL、筛选和导出。[界面测试](../tests/lineage-preflight.spec.ts)
- [x] **血缘分析**　SQL 草稿与数据库扫描共用工作区。顶栏可跨来源搜索，左侧可查看定义、读写引用并复制到独立草稿。图谱和定义仅在本次会话保留。[工作区测试](../tests/database-graph.spec.ts) · [源码定位测试](../tests/lineage-source.spec.ts)
- [x] **数据库扫描**　可从对象树右键菜单或血缘工作区启动全库扫描或 PostgreSQL 模式扫描，分页采集视图、物化视图、存储过程静态读写和关联表。PostgreSQL 支持局部变量和可核对的跨过程位置参数。触发器、动态目标和无法唯一定位的调用仍未展开。[扫描测试](../tests/lineage-scan.spec.ts) · [过程字段测试](../tests/lineage-procedures.spec.ts)
- [x] **依据与覆盖情况**　提供关系依据、范围统计、待核实原因和 CSV 导出。[诊断测试](../tests/lineage-evidence.spec.ts)
- [ ] **08、12、13 部分完成**　已支持成功执行历史的本地检查、按运行补齐输入、保留运行标识和数据集级筛选。外部查询日志按时间筛选、按单次运行切换完整图谱和全部转换属性仍待补齐。

## 初次核对记录

核对日期为 2026-12-31，范围是 [Helios](../README.md#血缘分析) 的 `9f11393` 版本及本地未提交改动。优先级按 MySQL 和 PostgreSQL 桌面开发场景排列。对照项目的能力依据各自官方文档或源码，未做跨产品准确率排名。

**建议先做两件事。** 先修复可能把错误来源显示成确定路径、漏掉下游影响的场景。随后把影响分析接入表结构变更预览，让开发者在生成 SQL 前就能看见受影响的读写语句、视图以及尚未检查的范围。

[表和字段追溯](../README.md#在全图中追踪字段)、[可见视图依赖与本地引用](../README.md#改表前检查影响)、[多次写入、快照和运行事件导入](../README.md#多脚本导出与运行记录)均已具备。尤其值得保留的是[将取值与条件影响分开](../tests/lineage-analysis.spec.ts#L32)。例如订单状态只参与筛选，也会影响销售额。[DataHub 的 SQL 解析器](https://docs.datahub.com/docs/lineage/sql_parsing)和 [dbt Catalog 的列血缘](https://docs.getdbt.com/docs/explore/column-level-lineage)没有把这类筛选列计入列血缘。

共列出 **12 项部分支持、3 项缺失**。「部分」表示已有对应能力，所列场景仍有缺口。「缺失」表示未找到对应入口。优先级和验收标准是针对 Helios 的建议。

## P0　先让字段来源和影响判断可信

- [ ] **01　部分｜按目标列顺序映射写入**　省略目标列时，[解析器沿用查询输出名](../src/lineage/analyze.ts#L418)。[数据库已按列顺序返回元数据](../src-tauri/src/db.rs#L342)，应按 [MySQL](https://dev.mysql.com/doc/refman/8.4/en/insert.html) 和 [PostgreSQL](https://www.postgresql.org/docs/current/sql-insert.html) 各自的写入规则映射。列顺序、可写列或通配符未核实时，不把同名列当作已确认来源。
- [ ] **02　部分｜清空表后切断旧值来源**　[写入版本](../src/lineage/analyze.ts#L476)会保留追加写入的来源。对可确认全量清空的 [TRUNCATE](https://www.postgresql.org/docs/current/sql-truncate.html) 和 [无条件 DELETE](https://www.postgresql.org/docs/current/sql-delete.html)，保留操作历史，停止向后传递旧值。部分删除仍需保留剩余行的来源和删除条件。
- [ ] **03　部分｜跨层传播行数和筛选影响**　[当前图按列传播条件](../src/lineage/fields.ts#L155)。可参考 [SQLFlow 对行集的建模](https://docs.gudusoft.com/2.-concepts/data-lineage/dataflow/)，把决定哪些行进入统计的条件传给外层 `COUNT(*)`，避免把任意一列当成计数的取值来源。另需把 [PostgreSQL 聚合 FILTER](https://www.postgresql.org/docs/current/sql-expressions.html) 标为只影响相应聚合的条件。
- [ ] **04　部分｜多层通配符和未限定列**　[字段图](../src/lineage/fields.ts#L81)能展开单个已知来源，多表未限定列即使显示「唯一候选」也不会形成确认路径。参考 [SQLGlot 的作用域解析](https://sqlglot.com/sqlglot/lineage.html)和[通配符展开](https://github.com/tobymao/sqlglot/blob/main/sqlglot/optimizer/qualify_columns.py)，逐层传递完整列清单。按 [JOIN USING 规则](https://www.postgresql.org/docs/current/queries-table-expressions.html)合并连接键，目录不全时保留待定。
- [ ] **05　部分｜比较统计口径**　[快照](../src/lineage/exchange.ts#L12)保存投影表达式以及条件涉及的列和角色。建议补充筛选谓词、比较运算符和连接类型的差异，区分「依赖变化」与「口径变化」。可参考 [OpenMetadata 的查询脱敏](https://docs.open-metadata.org/v2.1.x/connectors/ingestion/workflows/lineage)，分享时允许隐藏常量，并标明脱敏后无法核对的差异。

## P1　让改表检查覆盖更多真实依赖

- [ ] **06　部分｜改表前批量检查读写双方**　目前要从对象树手动查影响，[本地匹配](../src/lineage/references.ts#L41)主要找读取方。在[结构变更预览](../src/components/StructureEditor.vue#L278)中按被改名、删除、改类型的原字段，分列写入目标、取值、条件影响和待核实引用。可借鉴 [dbt 扩展的重命名检查](https://docs.getdbt.com/docs/dbt-extension-features)，让用户先看具体受影响的语句和位置。
- [ ] **07　缺失｜可跨会话查询的本地血缘图**　[查本地引用](../src/components/LineageImpact.vue#L47)只列出命中的 SQL，[导入运行事件](../src/lineage/useLineage.ts#L196)会替换当前结果。参考 [OpenMetadata 的视图与查询采集](https://docs.open-metadata.org/v2.1.x/how-to-guides/data-lineage/workflow)和 [DataHub 增量采集](https://docs.datahub.com/docs/generated/ingestion/sources/sql-queries)，按连接、库、模式、对象保存关系，显式映射作业命名空间。重开后能沿「订单表 → 汇总视图 → 作业 → 日报」核对每段证据，区分草稿、执行记录和当前定义。
- [ ] **08　部分｜查询日志、时间范围和覆盖情况**　[现有扫描](../src/components/LineageImpact.vue#L78)能查标签、收藏、成功历史和选定文件。可先导入[查询日志文件](https://docs.open-metadata.org/v2.1.x/connectors/ingestion/workflows/lineage/lineage-workflow-query-logs)，保留观察时间和执行次数。按[时间范围](https://docs.open-metadata.org/v2.1.x/how-to-guides/data-lineage/explore)过滤关系。把权限不足、解析失败、[目录上限 50 个对象](../src/lineage/enrich.ts#L25)和[单次静态解析上限 200 个对象、500 条关系](../src/lineage/parse.worker.ts#L5)造成的缺口列入导出报告。
- [ ] **09　部分｜临时表、重命名和跨库引用**　[脚本内对象](../src/lineage/analyze.ts#L142)按库、模式、名称匹配。参考 [DataHub 对临时表和改名的处理](https://docs.datahub.com/docs/lineage/sql_parsing)，区分会话内同名临时表，识别表改名、删除后重建。允许指定 [PostgreSQL 搜索路径](https://www.postgresql.org/docs/current/ddl-schemas.html)，对[当前库之外的对象](../src/lineage/enrich.ts#L14)保留名称和未核实原因。
- [ ] **10　部分｜复杂写入与集合运算**　[现有分析](../src/lineage/analyze.ts#L418)对冲突更新只取查询部分。优先补 MySQL `UPDATE … JOIN`、[重复键更新](https://dev.mysql.com/doc/refman/8.4/en/insert-on-duplicate.html)、PostgreSQL [ON CONFLICT、RETURNING](https://www.postgresql.org/docs/current/sql-insert.html)。`MERGE` 可先做表级依赖，[DataHub 也注明列级限制](https://docs.datahub.com/docs/lineage/sql_parsing)。[INTERSECT 和 EXCEPT](../src/lineage/analyze.ts#L367)还需区分返回值与另一侧的行筛选作用。
- [ ] **11　部分｜物化视图、过程和触发器**　[下游查询](../src-tauri/src/db/lineage.rs#L51)包含 PostgreSQL 物化视图，但[读取定义](../src-tauri/src/db/lineage.rs#L21)依赖[只含普通视图的目录](https://github.com/postgres/postgres/blob/master/src/backend/catalog/information_schema.sql#L2410-L2460)。可优先补齐[物化视图定义](https://www.postgresql.org/docs/current/view-pg-matviews.html)的权限核对和字段映射。对[存储过程、动态 SQL 等盲区](../README.md#如何读图)，先从可见定义中的静态语句和调用关系入手，无法确定的动态目标单列。

## P2　按外部作业和协作需求选择

- [ ] **12　部分｜按运行合并事件**　[导入器](../src/lineage/exchange.ts#L143)只接收 `COMPLETE`。[OpenLineage 规范](https://openlineage.io/docs/spec/object-model/)允许分次上报输入和输出。应按作业和 `runId` 合并同一次运行的事件，分开保存不同运行的列映射。[失败或中止](https://openlineage.io/docs/spec/run-cycle/)应单列，避免作为成功产出。
- [ ] **13　部分｜[OpenLineage 列依赖](https://openlineage.io/docs/spec/facets/dataset-facets/column_lineage_facet/)**　[已识别](../src/lineage/exchange.ts#L196)字段级直接来源及筛选、连接等六类间接影响。还需读取 `columnLineage.dataset` 中影响整个数据集的条件，保留直接传递、转换、聚合的区别以及上报的说明和脱敏标记。
- [ ] **14　缺失｜[手工补录表和字段关系](https://docs.open-metadata.org/v2.1.x/how-to-guides/data-lineage/manual)**　对动态 SQL、外部脚本等解析盲区，允许本地补录来源和说明，标明人工依据，支持撤销。刷新后若与自动解析冲突，保留双方依据供核对。
- [ ] **15　缺失｜[报表和调度任务详情](https://docs.open-metadata.org/v2.1.x/how-to-guides/data-lineage/explore)**　[当前模型](../src/lineage/model.ts#L22)已有作业和数据集。需要追到具体仪表盘时，再支持导入报表、图表、负责人和对应任务链接。可先从本地文件接入。

## 修复前的本地复现与验收标准

运行 `npm test -- 'lineage.*\.spec\.ts' --workers=3`，现有 106 项测试全部通过。另对[解析器](../src/lineage/analyze.ts)、[字段图](../src/lineage/fields.ts)、[影响清单](../src/lineage/impact.ts)、[引用匹配](../src/lineage/references.ts)和[快照与事件导入](../src/lineage/exchange.ts)做了以下独立验证。涉及目录时使用模拟列清单，未连接真实数据库，SQL 仅作解析输入。除特别说明外，SQL 样例均在 MySQL 和 PostgreSQL 两种方言复现。

| 对应项 | 验证输入 | 修复前结果 | 建议验收标准 |
| --- | --- | --- | --- |
| 01 | `src` 和 `dest` 均只有普通整数列 `(a, b)`，分析 `INSERT INTO dest SELECT b, a FROM src; SELECT a FROM dest;` | 有省略列名提示，但最终 `a` 的已确认上游含 `src.a` | 显式或可靠核定的顺序应得 `src.b → dest.a`，未知顺序就标待定 |
| 02 | `INSERT INTO staging(amount) SELECT amount FROM batch_a; DELETE FROM staging; INSERT INTO staging(amount) SELECT amount FROM batch_b; SELECT amount FROM staging;` | 无告警，最终值仍追到两批。换成 `TRUNCATE TABLE staging` 时提示跳过，旧值也仍在 | 在可确认清空且顺序执行的前提下，最终值只追到 `batch_b`。去掉清空语句后能追到两批 |
| 03 | `WITH paid AS (SELECT amount FROM orders WHERE status='paid') SELECT COUNT(*) AS n FROM paid` | 从 `orders.status` 查下游只到 `paid.amount`，未到 `n`。同层筛选可到 `n` | `status` 间接影响 `n`，`amount` 不作为计数的直接来源 |
| 03 | PostgreSQL `SELECT SUM(amount) FILTER (WHERE status=1) AS paid FROM orders` | `status` 与 `amount` 都连成聚合取值 | `amount` 提供值，`status` 决定参与聚合的行 |
| 04 | 提供 `orders(amount, status)`，分析 `WITH a AS (SELECT * FROM orders), b AS (SELECT * FROM a) SELECT amount FROM b` | 只展开到 `a`，`b.*` 和最终结果待定 | 能从结果逐层返回 `orders.amount` |
| 05 | `SELECT SUM(amount) AS revenue FROM orders WHERE status='paid'`，仅把 `'paid'` 改为 `'refunded'` | 对比快照新增 0、移除 0。另测同键 `JOIN` 改为 `LEFT JOIN` 也无差异 | 能指出筛选常量或连接方式改变，仍显示依赖列未变 |
| 06 | 用 `orders.amount` 查本地引用，分别提供 `SELECT amount FROM orders` 和 `INSERT INTO orders(amount) SELECT amount FROM new_orders` | 只命中读取语句 | 改名预检分别列出读者和写入者，保留现有只看下游的选项 |
| 12、13 | 同一次运行在 `START` 上报输入、`COMPLETE` 上报输出。再用一条完整事件，将筛选依赖单放在 `columnLineage.dataset` | 前者丢失输入，后者缺少筛选影响。两次运行写同一输出列时只能看到合并后的来源 | 能按单次运行查上下游，保留数据集级条件，也能切到多次运行汇总 |
