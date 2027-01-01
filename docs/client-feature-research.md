# Helios 下一步值得做什么

**如果下一版只做一件事，建议让用户固定一次查询结果，改完 SQL 后能和新结果并排核对。** 四款客户端都能保留上次结果。Helios 还可以把有差异的行和两次 SQL 的筛选、连接、聚合变化放在一起，让用户从「报表少了两位客户」追到「付款条件从 ON 移到了 WHERE」。

调研于 2027-01-01，按 [Helios 的桌面定位](adr/0001-independent-desktop-client.md)优先考虑 MySQL、PostgreSQL 的日常开发和排障。以 Helios `ad58d24` 为基线，对照 [Navicat Premium 18 macOS 手册](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/index.html)、[DBeaver Community 26.3.1](https://dbeaver.io/2026/12/20/dbeaver-26-3-1/)及在线文档、[DataGrip 2026.3 帮助](https://www.jetbrains.com/help/datagrip/viewing-query-results.html)、[DBX v0.6.86](https://github.com/t8y2/dbx/releases/tag/v0.6.86) 和注明提交的后续源码。未并排实测四款桌面软件。文中的优先级是产品判断，没有使用用户行为统计。

## 建议排期

前三项都能在不写入业务数据的情况下交付。它们分别省去重跑旧 SQL、手工拼分页文件、复制外键再写查询这三类操作。固定结果还为第 4 项的自动对比提供基础。

下表 14 项按重复操作、可复用程度和错误恢复成本排序。工作量为相对估计，「小」主要改界面或复用本地数据，「中」涉及多处状态或后端读数逻辑，「大」通常要处理批量写入、双方言 DDL 或复杂对象匹配。

| 顺序 | 用户要完成的事 | Helios 已有的基础 | 首版交付及验收 | 工作量 |
| --- | --- | --- | --- | --- |
| P0 · 1 | 改 SQL 后保留上次结果 | [分批缓存](../src/queryResults.ts) | 固定一份只读结果，显示原 SQL、目标、时间和读取范围。第二次执行失败时仍能查看第一份 | 中 |
| P0 · 2 | 把筛出来的订单全部交给同事 | [表筛选](../src/components/DataGrid.vue#L204-L232)、[整表流式导出](../src-tauri/src/db/export.rs#L32-L71) | 分开显示「当前页」和「全部匹配行」。匹配 8,000 行、每页 100 行时，两个文件分别有 100 和 8,000 条数据，均排除草稿 | 中 |
| P0 · 3 | 从一笔订单找到客户，再反查该客户的订单 | [ER 图的双向关系和复合键](../src/er/model.ts) | 外键单元格打开只读侧栏，支持正查和反查。返回时保留筛选、位置与待提交变更 | 中 |
| P1 · 4 | 看出两次查询少了哪些行、改了哪些条件 | 第 1 项、[血缘快照对比](../src/lineage/exchange.ts#L13-L72) | 先按共同列比较并保留重复次数，再让用户选唯一键查看哪些单元格有变化。旁边列出条件变化 | 中到大 |
| P1 · 5 | 从结果里查找、框选、求和、带列名复制 | [网格与虚拟窗口](../src/components/DataGrid.vue)、[复制结果](../src/queryResults.ts#L133-L152) | 查找覆盖已加载但滚出视口的行。选中 3×4 个单元格只复制该区域，明确空值数量。粘贴先生成可整批撤销的草稿 | 中 |
| P1 · 6 | 写 SQL 时直接看字段和纠错 | [查询作用域](../src/sql/scope.ts)、[补全元数据](../src/sql/metadata.ts) | 悬停显示类型与注释，按键跳到定义。别名、CTE 同名或目录不全时，区分歧义与未核实 | 中 |
| P1 · 7 | 从 CSV 或已完成的查询向已有表追加数据 | [传输映射](../src/transfer/model.ts)、[预览与确认](../src/components/TransferReview.vue) | 首先支持 UTF-8 CSV/TSV，映射可保存。错误指向文件记录与列，取消后仍报告已提交量。再接完整查询结果 | 大 |
| P1 · 8 | 只分享允许公开的列和值 | [网格复制](../src/components/DataGrid.vue#L379-L395)、[导出](../src/components/ExportGrid.vue) | 先做排除列和遮蔽预览，同一规则覆盖网格、详情、剪贴板与文件。只在明确选择后输出原值 | 中 |
| P1 · 9 | 发布前核对测试库与生产库 | [表结构编辑](../src/structure.ts)、[变更影响预检](../src/lineage/preflight.ts) | 先为同一引擎的两张表生成只读差异报告，变化列可查下游和本地引用。缺权限或缺定义显示「未核实」 | 大 |
| P2 · 10 | 反复打开同一组列与筛选条件 | [单表设置](../src/preferences.ts)、[筛选条](../src/components/GridFilter.vue) | 按表保存有名称的筛选、可见列与排序。重开先核对字段，缺列时让人修正，避免退化为全表读取 | 小到中 |
| P2 · 11 | 找回改坏但没执行过的 SQL | [草稿与执行历史](../src/work.ts) | 保存有限次本机修订，可对照、恢复为副本，关闭本机恢复时一起清除 | 中 |
| P2 · 12 | 快速找出哪个标签还开着事务 | [独占事务会话](adr/0003-query-sessions.md)、[监控占位](../src/components/ModuleRail.vue) | 先列本机未结束事务、持续时间和所属标签，点击返回原页处理。服务器阻塞链单独做 | 小到中 |
| P2 · 13 | 空白建表并维护约束 | [字段与索引草稿](../src/structure.ts) | 从空表设计生成建表 SQL，再补复合主键、外键级联规则、CHECK，复用查询页审阅 | 大 |
| P2 · 14 | 把库结构和字段来源交给新同事 | [ER 关系](../src/er/model.ts)、[字段血缘](../src/lineage/fields.ts) | 选表导出 Markdown 数据字典，含字段、备注、键、可核实的上下游和覆盖范围，默认不带样例行 | 中 |

若主要服务分析师，可将第 5、7 项提前到第 3 项之前。若主要服务生产运维，优先做第 9、12 项，并单独评估[原生备份与恢复](https://dbeaver.com/docs/dbeaver/Backup-Restore/)。当前 [PostgreSQL 结构导出](../README.md#L102-L103)缺少部分独立索引、分区定义和依赖顺序，不能用来承诺完整恢复。

## 首选场景　为什么少了两位客户

我用三位客户和三笔订单做了一个小实验。客户 1 有两笔已付订单，客户 2 只有一笔待付订单，客户 3 没有订单。问题是统计**每位客户**的已付订单数。

```sql
SELECT c.id AS customer_id, COUNT(o.id) AS paid_count
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'paid'
GROUP BY c.id
ORDER BY c.id
```

只把最后一个连接条件 `AND o.status = 'paid'` 改成 `WHERE o.status = 'paid'`，其他内容保持不变。

| 客户 | 原查询 | 改后 | 对比应显示 |
| --- | --- | --- | --- |
| 1 | 2 | 2 | 相同 |
| 2 | 0 | 缺行 | 仅原结果有 |
| 3 | 0 | 缺行 | 仅原结果有 |

这里的区别是「有一行，统计为 0」和「没有这一行」。外连接先按 `ON` 匹配，`WHERE` 再筛选连接后的行。[PostgreSQL 手册有同类示例](https://www.postgresql.org/docs/current/queries-table-expressions.html#QUERIES-JOIN)。

**已验证的部分。** 上表行值来自 SQLite 内存库中的合成数据。另将两条 SQL 分别交给 Helios 的 [MySQL 和 PostgreSQL 静态分析](../src/lineage/analyze.ts)，再用[字段图](../src/lineage/fields.ts)与[快照比较](../src/lineage/exchange.ts#L55-L72)。两种方言都报告移除 `JOIN · orders.status → 查询结果`、新增 `WHERE · orders.status → 查询结果`。没有连真实 MySQL 或 PostgreSQL 实例，Helios 也尚未把上述两类结果合在同一界面。

**建议交互。** 在「结果 1」右侧点图钉，重新运行后点「与固定结果比较」。先显示「原 3 行 · 现 1 行 · 仅原结果 2 行」。选中客户 2，旁边可切到「SQL 变化」和「血缘变化」定位 `orders.status`。实际数据和参数也可能变动，界面只列出可核对的变化，不自动断言少行的原因。

## 前三项怎么实现

### 1　固定结果，保留上下文

- **首版每个查询页固定一份。** 在执行时记下连接、库、模式、SQL 模板和时间。固定时冻结已加载的行数，缺少后续批次就标明「部分结果」。用户也可先获取全部再固定。只在当前工作区保留，关闭标签或断开连接时清理。参数值不随快照另存。
- **把结果与读取连接分开。** 现在[重新执行前和失败后都会清理结果](../src/components/Query.vue#L350-L398)。[一次读完的小结果可能没有 resultId](../src-tauri/src/db/editor/results.rs#L332-L350)，直接保留行即可。大结果可单独保留对[分块缓存](../src-tauri/src/db/editor/cache.rs#L5-L35)的只读引用和截止行号，同时结束原读取，避免一直占用连接。现有的 [`close_result`](../src-tauri/src/db/editor/results.rs#L458-L466) 会移除原结果，需先保留引用再释放。验收时覆盖重跑出错、取消、切库和晚到的批次。
- **区分「相同值」与「同一条记录」。** 没选键时按勾选列逐行比较，保留重复次数，行序变化不算增删。选键后先检查两侧是否有空键或重复键，再按键展开差异。Helios 的[单元格是字符串或 NULL](../src/types.ts#L55-L78)，需区分空串、数据库空值与文本 `NULL`。任一侧未读完且没有发现差异时，只显示「已比较部分未见差异」。大结果建议先限制参与比较的行数和字节数，超限提示缩小范围。

### 2　导出时让范围一目了然

| 入口 | 读取方式 | 首版行为 |
| --- | --- | --- |
| 表页 → 当前页 | 读[网格已加载值](../src/components/ExportGrid.vue#L18-L47) | 保留现有行为，显示行列数，不带草稿 |
| 表页 → 全部匹配行 | 从数据库重新读取 | 与[表分页](../src-tauri/src/db.rs#L578-L616)共用已应用的筛选、排序和字段校验，去掉分页限制，复用[整表流式写文件](../src-tauri/src/db/export.rs#L32-L72)。筛选失效就停止，不退回整表 |
| 查询结果 → 已加载行 | 读[本次执行缓存](../src-tauri/src/db/editor/results.rs#L430-L456)或内存中的行 | 显示「已加载 500 行，尚未读完」。要全部时沿用原结果流续取。流已过期则提示需重新执行，不静默重跑 SQL |

筛选导出的验收用静态数据。真实数据库在浏览和导出之间可能变化，文件以实际写出行数为准。继续使用[临时文件写完再替换](../src-tauri/src/files.rs#L105-L171)，失败或取消时保留原文件。

### 3　用外键查记录

先在有明确来源的表数据页提供入口。按[完整外键列对](../src/er/model.ts)生成带绑定值的只读查询，使用原记录值。假设订单用 `(tenant_id, customer_id)` 引用客户，必须同时匹配两个字段。任一值为空、权限只允许读到一半列对或当前键有未提交修改时，都提示原因。多个外键指向同一张表时按约束名区分，反查结果分页。首版不使用按列名猜测的关系，后续可把本机虚拟关系单独标出，由用户主动选择。

## 同一件事，四款工具各怎么做

| 场景 | Navicat Premium | DBeaver | DataGrip | DBX 发布版 |
| --- | --- | --- | --- | --- |
| 保留上次查询 | [图钉把结果移到左侧，悬停显示执行时间和 SQL](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/query_results.html#pin) | [右键固定，解除前不会被后一次查询覆盖](https://dbeaver.com/docs/dbeaver/SQL-Execution/#pinning) | [固定标签、编辑器内上下查看、选择另一结果比较](https://www.jetbrains.com/help/datagrip/viewing-query-results.html) | [点击固定可配置，切换到已固定结果不会取消固定](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/tabs/resultRunPin.ts#L1-L14) |
| 查外键对应的记录 | [编辑时搜索参考表里的候选值](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_rdbms.html#edit-record) | [侧栏正查父记录、反查子记录](https://dbeaver.com/docs/dbeaver/References-Panel/) | [选中单个或多个值后跳到相关行](https://www.jetbrains.com/help/datagrip/foreign-keys.html) | [单元格预览，可打开目标表](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L16212-L16265) |
| 执行前发现字段问题 | [错误下划线、悬停元数据、跳转定义](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/query_editor.html#error-detect) | [别名分析和读取真实目录校验分开设置](https://dbeaver.com/docs/dbeaver/SQL-Code-Editor/) | [悬停看说明](https://www.jetbrains.com/help/datagrip/viewing-reference-information.html)，[跳到定义](https://www.jetbrains.com/help/datagrip/code-editor-navigation.html)，[预览修复建议](https://www.jetbrains.com/help/datagrip/intention-actions.html) | [本地轻量诊断与完整诊断分档](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/i18n/locales/zh-CN.ts#L12208-L12209) |
| 把文件写入表 | [从文件拖入，按名称或顺序映射列](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/import_wizard.html#mapping) | [分别设置分隔符、引号和 NULL 标记](https://dbeaver.com/docs/dbeaver/Data-import/) | [在同一棵树里切换源文件设置与目标映射](https://www.jetbrains.com/help/datagrip/import-data.html) | [将列对应关系保存成模板](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/import/TableImportDialog.vue#L1376-L1413) |

这些操作的范围有区别。例如选外键值侧重**录入**，反查客户的全部订单侧重**排障**。Helios 先做只读排障，已有的[按主键提交与查询结果只读规则](adr/0002-table-editing.md)可以保持不变。

## Navicat　把一次操作保存成下次能复用的配置

1. **把多条查询的结果命名。** [官方示例图](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/images/queryNameResult.png)用语句前的注释把两份结果命名为「记录」和「部门」。Helios 现在[按序号显示结果](../src/components/Query.vue#L704-L735)。可以先支持双击标签重命名，再支持识别语句前的专用注释。执行历史仍保留原 SQL。
2. **区分结构差异和行差异。** [结构同步](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/structure_sync.html#comparison-result)先选对象，左右对照 DDL，再看部署脚本。[数据同步](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_sync.html)另选键、字段和两端筛选条件，可逐行取舍。Helios 可以先对比同类型库的列、默认值、主键和索引，选择差异后查看目标库受影响的视图与 SQL。将来能生成变更时，删除默认不勾选，改名需用户确认。
3. **保存传输任务。** [导出向导](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/export_wizard.html#profile)和[数据传输](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_transfer.html)可存配置，[自动运行](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/automation.html)可组合多个服务器的配置。Helios 先保存方向、对象、选列与映射。每次手动重跑重新读取目标结构、展示变更、确认生产写入。密码、参数值和上次确认状态不进入模板。
4. **共享结构和数据分两条路。** [数据字典](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_dictionary.html)允许选对象、排序、套模板并预览。[数据脱敏](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_masking.html#methods)可以在传输中处理，也可以直接修改现有表。Helios 的首选是导出带来源说明的字典，分享业务数据则在输出时按列处理，保留源表原值。

## DBeaver　让用户看清查了哪些数据、改了哪些记录

1. **导出前明确范围。** [导出向导](https://dbeaver.com/docs/dbeaver/Data-export/)把已经读取的行、选中行、选中列分别列出。已读取模式无需再发查询。Helios 可以把「读本机缓存」和「重新从数据库读取匹配记录」直接写进按钮旁的说明，避免同一个「全部」有几种含义。
2. **先在侧栏看一眼。** [官方反查截图](https://dbeaver.com/docs/dbeaver/images/ug/references-panel-references.png)左边选艺术家，右边按外键列出专辑，旁边有单独的打开按钮。对 Helios 而言，建议保留原表草稿，通过侧栏查阅与未改动键值关联的记录。
3. **复用同一个网格选区。** [结果内查找](https://dbeaver.com/docs/dbeaver/Data-Search/)、[选区计数与求和](https://dbeaver.com/docs/dbeaver/Calc-Panel/)、[带标题复制、Markdown、SQL、批量粘贴与提交脚本预览](https://dbeaver.com/docs/dbeaver/Data-Viewing-and-Editing/)可分步交付。先做只读选区，再在可编辑的表页把粘贴内容暂存为草稿，区分空串、NULL、DEFAULT。[可保存的筛选和多列排序](https://dbeaver.com/docs/dbeaver/Data-Filters/)适合另存为单表视图。
4. **分清自己占的事务和服务器上的锁。** [待提交事务](https://dbeaver.com/docs/dbeaver/Pending-Transactions/)列出当前客户端会话尚未结束的事务，[查询管理器](https://dbeaver.com/docs/dbeaver/Query-Manager/)区分用户 SQL、目录读取与事务事件。[会话管理器](https://dbeaver.com/docs/dbeaver/Session-Manager-Guide/)覆盖 MySQL 和 PostgreSQL，[锁管理文档](https://dbeaver.com/docs/dbeaver/Lock-Manager/)列有 PostgreSQL。Helios 可先提供本机事务列表，再按引擎与权限提供只读等待关系。表格待提交草稿应单列，避免被误当成已持有锁的事务。
5. **把建表和约束放在同一套编辑器。** 可参考[空白建表](https://dbeaver.com/docs/dbeaver/New-Table-Creation/)、[主键、唯一键和 CHECK](https://dbeaver.com/docs/dbeaver/Implementing-Constraints/)、[外键属性](https://dbeaver.com/docs/dbeaver/Utilizing-Foreign-Keys/)。在 Helios 的 ER 图里添加虚拟关系时保持本地语义，另设「生成外键草稿」才进入数据库结构编辑。

**版本边界。** [简单结构比较](https://dbeaver.com/docs/dbeaver/Simple-Structure-Compare/)可以生成差异报告，[保存任务](https://dbeaver.com/docs/dbeaver/Task-Management/)可用于手动重复执行。官方将[模式比较及迁移脚本](https://dbeaver.com/docs/dbeaver/Schema-compare/)、[表数据比较](https://dbeaver.com/docs/dbeaver/Data-compare/)和[定时调度](https://dbeaver.com/docs/dbeaver/Task-Scheduler/)列为 Enterprise、Ultimate 功能。

## DataGrip　让修改前后都能核对

1. **从结果回到生成它的 SQL。** [查询结果窗口](https://www.jetbrains.com/help/datagrip/viewing-query-results.html)可以查看原语句并选择另一份结果作比较。[表内容比较图](https://resources.jetbrains.com/help/img/idea/2026.3/db_compare_table_contents.png)同时标出整行差异和单元格差异。[比较说明](https://www.jetbrains.com/help/datagrip/compare-data.html)提醒比较范围会受取数限制影响。Helios 首版建议严格匹配，并显示两侧实际参与比较的行列数。
2. **把改名预检变成可逐条选择的建议。** [改名窗口](https://www.jetbrains.com/help/datagrip/rename-dialog-for-a-table-or-column.html)和[示例图](https://resources.jetbrains.com/help/img/idea/2026.3/db_rename_dialog_column.png)把查找范围、注释字符串、文本匹配与 DDL 预览分开。Helios 已能[找到受影响的本地 SQL](../src/lineage/preflight.ts)。下一步只对能解析到原字段的引用给出修改前后对照，生成新草稿，保留原收藏和历史。
3. **离线审阅结构。** [DDL 数据源](https://www.jetbrains.com/help/datagrip/ddl-data-sources.html)可把 SQL 文件中的对象用于编辑器和关系图，[结构比较](https://www.jetbrains.com/help/datagrip/schema-comparison-and-migration.html)可选择变更并预览迁移脚本。Helios 的[当前脚本内建表补全](../src/sql/localTables.ts)可以扩展为用户选定的一组 DDL 文件，供离线查字段和血缘。解析不完整的对象保留警告。
4. **找回从未运行的修改。** [本地历史](https://www.jetbrains.com/help/datagrip/local-history.html)可以按时间核对差异、恢复部分内容。Helios 已能恢复重启前的草稿，适合先在整段替换、载入文件、格式化前保留少量版本，恢复时开新标签。
5. **在写入确认时突出具体风险。** [查询执行设置](https://www.jetbrains.com/help/datagrip/query-execution.html)可以提醒缺少 WHERE 的 UPDATE、DELETE。建议在 Helios [现有写入确认框](../src/components/Query.vue#L341-L354)内突出高风险语句及所在行，保留原有生产保护。
6. **核对优化前后的计划。** 在 Helios [已有的执行计划](../src/executionPlan.ts)上参考 [DataGrip 火焰图](https://www.jetbrains.com/help/datagrip/query-execution-plan.html)和 [DBeaver 高成本路径](https://dbeaver.com/docs/dbeaver/Query-Execution-Plan/)，给同一条查询保存优化前后两份计划，分开看估算成本和实测耗时。

## DBX　从查询结果追查关联记录、核对差异

对照 [v0.6.86 发布版](https://github.com/t8y2/dbx/releases/tag/v0.6.86)和[后续源码 ca137aa](https://github.com/t8y2/dbx/commit/ca137aa7e50afaee5ac77ae99884bb5e2247589c)。从[两个提交间的变更](https://github.com/t8y2/dbx/compare/v0.6.86...ca137aa7e50afaee5ac77ae99884bb5e2247589c)看，跨查询页对比和撤销上次保存仅在后续源码中确认。

1. **改写 SQL 后核对结果。** DBX 可[固定结果标签](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/tabs/resultRunPin.ts#L1-L14)或[将 SQL 和结果快照归档](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/query/queryResultArchive.ts#L103-L155)，[跨页对比](https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/i18n/locales/zh-CN.ts#L3090-L3095)只对已加载的原始行按所选同名列[统计匹配和两侧独有的行数](https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/query/queryTabComparison.ts#L50-L84)，忽略行序和本地筛选，重复行分别计数。[实现](https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/query/queryTabComparison.ts#L17-L59)还会过滤重名列和受遮蔽的列，限制两侧总行数、单元格数与字符串总长度。Helios [重新执行时会清空旧结果](../src/components/Query.vue#L354-L377)，建议先保留一份只读快照，标明两侧已加载行数和截断状态，避免把局部一致当成全量一致。
2. **从订单查客户。** DBX 可从外键单元格[预览被引用的记录或打开目标表](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L16212-L16265)，[复合外键](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridForeignKeyNavigation.ts#L86-L113)须包含全部关联列，任一值为 `NULL` 就不跳转。Helios 可在[单元格详情](../src/components/DataGrid.vue#L919-L928)加「查看关联记录」，按真实外键取数，保留订单页筛选和滚动位置。
3. **执行前标出拼错的列。** DBX [默认只在本地查重名结果列](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/i18n/locales/zh-CN.ts#L12208-L12209)，开启完整诊断才会[标记未知表、别名和列](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/sql/semantic/diagnostics.ts#L306-L364)。Helios 可复用[补全目录](../src/components/Query.vue#L188-L204)，先提示当前语句中可核实的问题，目录不全时不报错。
4. **复制和导出时保留脱敏效果。** DBX 可[按列保留首尾字符](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/columnFormatter.ts#L764-L770)，[复制单元格](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridExport.ts#L1036-L1047)或[导出 CSV、JSON 等文件时](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/i18n/locales/zh-CN.ts#L12334-L12335)可使用格式化文本。Helios 可让网格、详情、[复制结果](../src/queryResults.ts#L133-L144)与[导出](../src/components/ExportGrid.vue#L40-L47)共用遮蔽规则，导出前预览样例，另行确认才输出原值。
5. **复用列映射。** DBX 将文件导入已有表时可[保存并套用列映射模板](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/import/TableImportDialog.vue#L1376-L1413)，也能[把查询结果写入表，遇到不完整结果则中止](https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/transfer/QueryResultTransferDialog.vue#L352-L373)。Helios 可在[整表传输](../README.md#L105-L112)中增加 CSV、TSV 和已完整读取的查询结果作为来源，先支持追加，复用列预览和生产确认。
6. **纠正已提交的误改。** DBX 后续源码在[当前标签保留逆向 SQL](https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/i18n/locales/zh-CN.ts#L4305-L4324)，执行前[再次确认并检查并发变更](https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/composables/useDataGridEditor.ts#L3375-L3429)。Helios 若考虑这一步，建议先限定为有主键表最近一批 `UPDATE`，复用[原值校验](../src-tauri/src/edits.rs#L69-L110)核对提交后的字段值，冲突即停止，确认框应注明这是一次新写入。涉及触发器或无法核实提交后状态时不提供快捷逆向操作。

## 哪些先放一放

| 功能 | 先交付什么 | 什么时候再扩大范围 |
| --- | --- | --- |
| 一键双向数据同步 | 显示范围、键映射、逐行差异和建议脚本 | 能验证冲突、删除方向、部分提交与失败恢复后，再考虑批量执行 |
| 后台定时写入 | 先保存映射，手动重跑并重新确认 | 有重复任务需求，且已有运行记录、取消、失败定位与重复写入保护 |
| 直接修改联表结果 | 能确认原表与完整主键时跳回表数据页 | 现有[表格编辑约束](adr/0002-table-editing.md)明确要求查询结果只读。若要放宽，需重新评估行定位与并发修改风险 |
| 全套监控大盘 | 先显示本机事务及其所属标签 | 用户确实需要追查其他会话时，再按引擎补权限检测、会话与阻塞关系 |

## 如何核对 Helios 现状

本轮在 `ad58d24` 上用 Playwright 运行了 10 个已有用例，10 个通过。覆盖[分批取数、完整缓存导出、重跑关闭旧结果](../tests/query-results.spec.ts#L79-L129)、[表格导出和详情](../tests/database-workspace.spec.ts#L447)、[ER 双向关系](../tests/er-diagram.spec.ts#L147)与[残缺复合键](../tests/er-diagram.spec.ts#L377)、[外键补全](../tests/sql-completion.spec.ts#L55)、[结构影响预检](../tests/lineage-preflight.spec.ts#L3)、[参数与历史](../tests/query-parameters.spec.ts#L123)、[实测计划确认](../tests/analyze-plan.spec.ts#L127)及[跨连接传输与生产保护](../tests/transfer.spec.ts#L190)。界面用例使用 WebKit 和模拟的桌面接口，另有纯逻辑用例。它们用于核实现状，新增功能的验收条件仍待实现后验证。

[旧版 DBeaver 清单](dbeaver-gap-checklist.md)的基线是 `111eb93`。其中 01 分批取数、10 跨库传输、11 执行参数、16 ER 图、26 实测计划已有相应实现。第 10 项还可以增加文件和查询结果作为来源，第 11 项的单条语句参数绑定与脚本变量是两种需求。原清单中的缺失数量不宜直接用于当前排期。
