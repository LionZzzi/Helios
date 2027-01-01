# 跨库与跨连接复制表和数据

调研日期为 2027-01-01。对照 [Navicat Premium 18 桌面版][nav]、[DBeaver Community 26.3.1][release] 和 [DataGrip 2026.3][dg]。核对了三家的官方手册和界面截图，另外追踪了 DBeaver 源码和 JetBrains 的公开问题记录。未连接实际数据库做端到端测试。下文把产品行为、能核实的执行细节和 Helios 建议分开。

## 同一张表，在三款工具里怎么复制

假设要把开发连接的 `shop.orders` 复制到测试连接，也可能只向已有的 `orders_archive` 写入数据。三家都能直接选另一个连接，无需用户手工导出再导入。开始前要先确认同名表的处理方式，以及主键、索引、外键是否在复制范围内。

| 要做的事 | [Navicat][nav] | [DBeaver][db] | [DataGrip][dg] |
| --- | --- | --- | --- |
| 同连接，换库或模式 | 拖到目标库或模式，走直接复制 | 选表 → Export Data → Database | 拖到目标模式，或 F5 后选模式 |
| 跨连接，新建表并带数据 | 拖到另一连接，进入「数据传输」 | 在 Tables mapping 顶部换目标容器，填新表名 | 在 Import 里换数据源下的 Schema，填新表名 |
| 只要表结构 | 拖放选「仅结构」，或传输时关闭「创建记录」 | 核对并单独执行目标 DDL，随后退出向导 | 用 SQL Generator 生成建表脚本，在目标端核对后执行 |
| 只把行加到已有表 | 关闭「创建表」，保留「创建记录」 | 选择 Existing，核对缺列、清空和冲突选项 | 在 Table 里明确选已有表，再核对列映射 |
| 调整一张表的列 | 左侧选表，右侧切到高级 | 展开表或点 Customise，比对两端类型 | 选左侧映射子节点，按目标列选择来源 |
| 重点看哪张图 | [字段选择][nv-fields] · [表与记录选项][nv-options] | [表映射][db-map] · [装载设置][db-load] | [源表节点][dg-source] · [目标节点][dg-map] |

**先分清复制的对象。** 复制结构会创建数据库对象，复制数据会向表写入行，复制选区只涉及网格中的内容。依据主键比较两端差异再更新或删除，属于数据同步。可对照 [Navicat 对传输与同步的区分](https://help.navicat.com/hc/en-us/articles/65707663257241-What-is-the-difference-between-Data-Transfer-and-Data-Synchronization)、[DBeaver 单元格粘贴](https://dbeaver.com/docs/dbeaver/Data-Viewing-and-Editing/#copying-and-pasting-cells)和 [DataGrip 复制选区](https://www.jetbrains.com/zh-cn/help/datagrip/export-data.html)。

## Navicat　拖放先确定去向，复杂任务进入向导

1. **从对象列表拖表。** 选一张或多张表，拖回原列表或拖向导航树中的库或模式。快捷菜单可选「仅结构」或「结构和数据」。[拖放说明](https://help.navicat.com/hc/en-us/articles/217791738-Can-I-copy-tables-or-collections-by-drag-and-drop)提到跨服务器会开向导，[macOS 手册][nav]和 [Windows 手册][nav-win]把分界写得更明确，同一连接直接复制，跨连接弹出传输窗口。[17 版手册](https://www.navicat.com/manual/pdf_manual/en/navicat_17/win_manual/navicat_en.pdf#page=227)也有相同说明。这里的「直接」描述交互，尚无依据确定使用哪条 SQL。
2. **核对方向。** 也可从「工具 → 数据传输」进入。[首屏][nv-target]左右并排放源和目标的连接、库或模式，中间可以交换，两端名称在顶部用箭头再显示一次。目标可选连接或文件。Premium 支持在不同数据库类型之间传表和数据，具体能力受[产品版本](https://www.navicat.com/en/products/navicat-premium-feature-matrix)和[引擎组合](https://help.navicat.com/hc/en-us/articles/65707927271321-Can-I-transfer-data-between-different-database-types)限制。
3. **区分全局选项和逐表设置。** [选项窗口][nv-options]分「表选项」「记录选项」和其他选项。[对象页][nv-fields]左侧用复选框决定传哪些表，选中行决定右侧正在编辑哪一张表。自动模式沿用设置，高级模式可改目标名、选择和重命名列、[按条件筛行或按字段区间分组][nv-rows]。这里的 SQL 预览展示取数查询。确认对象摘要后开始，可[保存配置复用][nav-mode]。
4. **看结果日志。** [官方 MySQL → PostgreSQL 示例][nv-log]里，7 个对象、2,127 行已处理、2,127 行已传输，仍有 1 个错误。建索引时名称 `country` 和已有关系冲突，任务终止。仅凭这张图不能断定已传输的行是否已提交。界面需要把行数、结构步骤和最终结果分开。

**能核实的执行选项。** [手册][nav-opt]按源端和目标端列出可用能力。某些组合可从 `SHOW CREATE TABLE` 取结构，选择索引、外键、自增、检查约束和触发器，写入时可用多值 `INSERT` 并限制单条语句大小。全表模式未启用每批行数时，手册描述的是该表数据按一个事务发送。自定义记录集可以逐组使用事务。[这些选项][nav-mode]不能证明跨表和建表操作整体可回滚，也不能确定中间数据是否落盘。

**同名风险。** 已有表上关闭建表、保留记录即可追加。勾选「创建前删除目标对象」会删掉已有对象。支持 `REPLACE` 的组合还可能先删掉冲突行再插入。三者影响范围不同。[官方选项说明][nav-opt]列出了各自的条件。快捷键粘贴的[网格说明](https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_rdbms.html#edit-record)不足以推断对象树粘贴整表的行为。

## DBeaver　把迁移拆成映射、读取和写入

**入口有两个方向。** 从源端选一张或多张表，右键 [Export Data][db-menu] → [Database][db-target]。也能从[查询结果][db]发起。从目标端可右键可写表，选 [Import Data][import-action] → [Table][db-transfer]，再[选来源表][import-source]。两条路径复用 [Data Transfer 向导][transfer-action]。

| 界面 | 用户在这里决定什么 |
| --- | --- |
| [Tables mapping][db-map] | 顶部选目标容器，中央展开表和列。改 Target 决定去向，Mapping 图标反映结果。新名字为 Create，已有可写表为 Existing，取消勾选为 Skip。选中已有表后勾选重建才会进入 Recreate，并[要求确认][drop-confirm]。 |
| [Customise][db-columns] | 并排比较源列、源类型、目标列、目标类型，支持跳过列或按[常量、表达式等转换][db-transform]。可看 [Target DDL 或 Full DDL][show-ddl]。有权限时点 Execute 并确认会[当场执行结构变更][run-ddl]。只要结构可在此完成，随后关闭向导。 |
| [Extraction settings][db-read] | 设独立读取连接、是否统计总行数、并发、每次抓取量、一次查询或分段查询。 |
| [Data load settings][db-load] | 设自生成列是否传值、冲突处理、是否清空原数据、批次和事务。清空会[另行确认][truncate-confirm]。清空保留表定义，重建会丢失原表对象。 |
| [Confirm][db-confirm] | 逐表核对源、目标与动作，下方对照读取和写入参数。可[保存任务、后台运行][db-finish]。 |

**一个容易漏掉的细节。** 选 Existing 只确定目标表已存在。某个源列在目标缺失时，列级操作可能被标为 [Create][map-attr]，仍然会[生成结构变更][ddl-check]。要严格只追加，应把缺失列[跳过或重新映射][skip-cols]，核对 DDL 为空，并确保没有启用清空或替换。

### 从源码看数据怎么走

以下链接固定到 [Community 26.3.1][release] 对应的提交 `52a2454`，只描述该版公开的通用数据库路径。

1. **构造目标。** [调度器][job-schedule]先初始化目标对象，再分派后台作业。用户指定的[目标类型优先][target-type]。自动映射在条件满足时保留同类数据源的完整类型，异构时尝试[方言转换器、同名类型和兼容类型][map-type]。目标对象管理器据此[构建表、列、注释等 DDL][build-ddl]。
2. **从源读取。** [传输作业][job]让源端 [DatabaseTransferProducer][produce] 调用 `readData`，支持一次查询或分段查询。普通 JDBC 表生成 [SELECT][read-sql]，把结果[按行交给接收端][row-callback]。
3. **转换并写入。** [DatabaseTransferConsumer][consume] 按列映射提取和转换值，累积成批次后，用[目标会话][target-session]执行[普通或多值 INSERT][insert-sql]。在这条通用路径中，未见同库时自动切换到 `INSERT … SELECT` 的分支。
4. **可选的原生装载。** 目标支持且启用 [Bulk load][bulk] 时可走另一条路径。PostgreSQL 的实现先在[客户端生成临时 CSV][pg-file]，结束时用 JDBC CopyManager 将文件送入 [COPY … FROM STDIN][pg-copy]，自行处理提交并尝试清理文件。用户无需手工导文件，客户端仍可能把数据写到磁盘。
5. **读取与提交的粒度。** [源端默认][source-defaults]只发起一次查询，抓取量设为 10,000 行。若改用分段查询，初始段长为 100,000 行。[目标端默认][target-defaults]开启事务，每 10,000 行提交一次。多值插入默认关闭，开启时初始值为每组 500 行。抓取量、单条 SQL 的行数和事务行数要分开看，实际行为还受[保存的偏好][saved-defaults]和[驱动支持][batch]影响。
6. **失败和取消。** DDL [独立执行和提交][ddl-commit]。普通写入出错可[停止、重试或忽略][insert-errors]，批量失败时选择忽略，可能跳过多行。取消时[跳过尾批][commit]，目标会话清理时[回滚未提交事务][rollback]。已创建的表和已提交批次可能保留。

### 为什么对象树粘贴和迁移得到的结构可能不同

- **对象树复制粘贴**传递[节点引用][copy-node]。[粘贴动作][paste-node]把原对象交给[目标对象管理器][paste-manager]。例如，MySQL 试图复制[可见列][my-cols]及[索引、约束、能解析的外键][my-keys]。PostgreSQL 的普通表复制构造器也处理[列][pg-cols]和[约束][pg-constraints]，但[外键复制代码被注释][pg-keys]。这条路径没有复制数据行的步骤。拖放取决于[目标节点是否接受][drop-node]，本版未找到将表拖到另一库目录即可启动数据迁移的通用实现。
- **传输向导**按映射重建目标结构。[官方截图][db-map]中的主外键迁移是[商业版选项][db-constraints]，可对照 [Enterprise 26.2 发布说明](https://dbeaver.com/dbeaver-enterprise-26-2/)。社区版[默认设置类][db-plugin]的[额外结构及后置 DDL 为空][no-extra]。常规生成失败并[获确认回退][fallback]到普通 SQL 时，要[完整映射行标识列][pk-sql]才尝试生成主键。这些列还可能来自[唯一键或唯一索引][identifier]。不要据截图推断社区版自动保留主外键、索引和触发器。

## DataGrip　表和查询结果共用一个导入窗口

- **入口。** 对象树选一张或多张表，右键「导入/导出 → 将表复制到」，单表可用 [F5][dg-table]。也可把表拖到[原模式另建副本][dg-backup]、其他库或模式。查询结果工具栏有 [Copy to Database][dg-query]。2026.3 曾出现拖放打不开窗口的问题，[DBE-27759](https://youtrack.jetbrains.com/issue/DBE-27759) 标记修复版本为 2026.3.1，受影响时可走右键菜单。
- **一个窗口，两种选中状态。** [选源表][dg-source]时左上树高亮父节点，右上展示来源，底部预览源数据。[选映射][dg-map]时高亮子节点，右侧换成目标 Schema、Table、列对应关系，底部可切换数据和建表 DDL。图中 `actor` 从 PostgreSQL 写到 SQLite 的 `actor_new`，旁边标出 New。另一个源表 `category` 有自己的目标名。与 DBeaver 的横向源目标列表相比，这种布局能在同一处逐表核对样例。
- **目标决定写入方式。** Schema 可来自另一数据源，表名可以新建，也可选择已有表追加。目标列排在前面，给它选源列，支持自动匹配和手工调整。[映射设置][dg-options]还提供写错误文件、转换失败时填 NULL，以及条件适用时的禁用索引和触发器并锁表。将无法转换的值填为 NULL 是有损处理。已有同名表时应核对选中的具体对象，[不能假设总会自动追加](https://youtrack.jetbrains.com/issue/DBE-25866)。
- **建表与结构保真。** [DDL Preview][dg-preview]支持检查和编辑建表语句，无法据此推断整个数据写入脚本都可编辑。仅复制结构走 [SQL Generator][dg-structure]。JetBrains 分别跟踪了[主外键与索引](https://youtrack.jetbrains.com/issue/DBE-4516)和[默认值、注释及其他属性](https://youtrack.jetbrains.com/issue/DBE-5944)的保留问题。对结构要求严格时，可先用 DDL 在目标端建表，核对后再选已有表写入。
- **能核实到哪里。** 表、文件和查询结果共用[导入映射模型][dg-dialog]，支持[跨引擎复制、多表和追加](https://blog.jetbrains.com/datagrip/2022/02/11/datagrip-2022-1-eap-has-started/)。历史工单 [DBE-16440](https://youtrack.jetbrains.com/issue/DBE-16440) 的 PostgreSQL → Redshift 调用栈可见 JDBC 查询参与读取。该个案无法确定当前所有驱动的写入 SQL、是否落盘、批次大小、事务边界或同库优化。

## 同一连接可以直接在服务器上复制吗

这里讨论数据库能力和 Helios 的实现选择。判断依据是**同一个有权读写的数据库会话能否同时访问两张表**。连接树把两个库放在一起，不足以回答这个问题。

| 场景 | 可行路径 | 需要额外检查 |
| --- | --- | --- |
| MySQL 同一实例，跨库 | 当前身份能读写两端时，用[库名限定的表名](https://dev.mysql.com/doc/refman/8.4/en/create-table.html)建表，再 [INSERT … SELECT](https://dev.mysql.com/doc/refman/8.4/en/insert-select.html) | [CREATE TABLE … LIKE](https://dev.mysql.com/doc/refman/8.4/en/create-table-like.html) 保留列和索引，但不保留外键。普通建表会[隐式提交](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html) |
| PostgreSQL 同一数据库，跨模式 | 可以在一条连接里使用 `schema.table`，按需组合 [LIKE INCLUDING …](https://www.postgresql.org/docs/current/sql-createtable.html) 和 [INSERT … SELECT](https://www.postgresql.org/docs/current/sql-insert.html) | `INCLUDING ALL` 只覆盖 LIKE 支持的选项。外键需另处理，复制 `nextval` 默认值可能让新旧表共用一个序列 |
| PostgreSQL 同一实例，跨数据库 | 常规连接一次访问[一个数据库](https://www.postgresql.org/docs/current/ddl-schemas.html)，默认分开连接读取、写入 | 即使连接配置相同也不能直接跨库引用。另配的跨库扩展不在本次假设内 |
| 不同连接或不同引擎 | 分别以源、目标身份打开会话，客户端按列转换后分批写入。可参考 [DBeaver 读取][produce]和[写入][consume] | 同地址也可能代表不同身份和权限。异构时还要生成目标方言的 DDL，提前发现无法等价转换的列 |

下面以 MySQL 同实例的两个现有库为例，假设源表只有三个普通可写列。新建表并带数据时执行两句，只要结构时执行第一句，目标表已存在且列兼容时可仅执行第二句追加。这是数据库语法示例，未采集三款客户端发出的 SQL。

```sql
CREATE TABLE qa.orders_copy LIKE shop.orders;
INSERT INTO qa.orders_copy (id, customer_id, amount)
SELECT id, customer_id, amount FROM shop.orders;
```

跨引擎时，即使列名和类型名相同也要检查取值范围。比如 [MySQL 的 BIGINT UNSIGNED](https://dev.mysql.com/doc/refman/8.4/en/integer-types.html) 可达 `2^64 − 1`，[PostgreSQL 的 bigint](https://www.postgresql.org/docs/current/datatype-numeric.html) 上限为 `2^63 − 1`。若需覆盖整个数值范围，可提议 `numeric(20,0)` 并单独检查非负约束、自增和外键列。不能把 `bigint` 标成无损转换。

## 给 Helios 的建议

对应[现有差距清单第 10 项](dbeaver-gap-checklist.md#L27)。以下为设计建议，尚未实现。

### 交互

1. **以「复制表到…」作为主入口。** 放在[对象树导出操作](../src/components/Sidebar.vue#L957)旁。拖到库或模式时预填目标，拖到表时预选「追加」，放手只打开预览。对象树默认整表。后续从网格或查询结果发起时，明确区分整表、所有匹配行、已加载行与选中行。
2. **单表只需选去向和动作。** 固定展示源和目标的连接、库、模式、表名及目标环境。提供「新建表并复制数据」「仅新建结构」「追加到已有表」三个动作。重名时推荐可用的新名字，让用户主动选择追加。只追加时禁止自动加列、清空或删表。只读目标禁用，生产目标执行前再确认。
3. **需要处理差异时展开同一窗口。** 多表、跨引擎或列不兼容时，显示左侧表清单和每表动作，右侧映射，底部数据样例与目标 SQL。把缺失必填列、精度损失和被跳过的索引、外键、生成列列明。阻断无法安全写入的映射，允许只跳过有问题的表。

```text
复制表到…                                           2 张表
开发 · MySQL / shop    →    测试 · PostgreSQL / qa / public

源表          目标表            动作            检查结果
orders        orders_copy       新建并复制       1 列需确认
customers     customers         追加            兼容

orders  ›  列映射     数据预览     目标 DDL     未复制的对象
源列与类型                       目标列与类型
id       bigint unsigned    →   id       numeric(20,0)   确认范围
amount   decimal(12,2)      →   amount   numeric(12,2)

不会清空或删除目标表                    [取消]  [预览复制操作]
```

### 执行

- **两端分别绑定。** 复用[按数据库获取连接池](../src-tauri/src/main.rs#L123)的能力，让 Rust 端持有源和目标标识，重新检查[目标只读和生产保护](../src-tauri/src/main.rs#L194)。拒绝源目标指向同一张表，避免借用[查询页手动事务](adr/0003-query-sessions.md)。同一配置且满足上表条件时才考虑服务端执行，其余走双会话。
- **先生成计划，后搬行。** 明列将建哪些表、列、主键，如何处理身份列和生成列，哪些索引、外键、序列和触发器需另建。已支持的依赖按顺序处理，缺失依赖显式告警。现有 [PostgreSQL DDL](../src-tauri/src/db/catalog.rs#L113)只生成字段和约束摘要，不能当作完整克隆脚本。
- **把数据留在后端。** 借用[整表导出的单次流式读取](../src-tauri/src/db/export.rs#L32)，在转成[显示用字符串](../src-tauri/src/db.rs#L677)或做 [CSV 转义](../src-tauri/src/db/export.rs#L6)之前分流。按类型保留 NULL、空串、二进制和精确数值，按行数及字节数限制在途批次，目标使用参数绑定。界面只接收样例和进度。
- **把可恢复范围说清。** 按表显示建表、写入、索引和约束、校验各阶段。分别统计已读、已提交、跳过、失败。取消仅尝试回滚尚未提交的部分。连接中断且提交状态不明时标记待核对，不自动重放。索引阶段失败时优先提供补建脚本，避免再次插入已写入的数据。

**最值得验证的四个场景**是 MySQL 同连接跨库保留外键的预期、PostgreSQL 同连接跨库实际分会话、跨引擎大整数不溢出、部分提交后取消或索引失败不会被报告为整表成功。

[nav]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_transfer.html
[nav-win]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/win_manual/data_transfer.html
[nav-opt]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_transfer.html#option
[nav-mode]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_transfer.html#transfer-mode
[nv-target]: https://www.navicat.com.cn/images/Screenshot_Navicat_Mac_Bridge_Relational_NoSQL&Cloud_CN.png
[nv-fields]: https://www.navicat.com.cn/images/Screenshot_Navicat_Mac_Granular_Object&Field_Selection_CN.png
[nv-options]: https://www.navicat.com.cn/images/Screenshot_Navicat_Mac_Precision_Transfer_Rules_CN.png
[nv-rows]: https://www.navicat.com.cn/images/Screenshot_Navicat_Mac_High-Speed_Bulk_Transfer_CN.png
[nv-log]: https://www.navicat.com.cn/images/Screenshot_Navicat_Mac_Real-Time_Transfer_Logs_CN.png
[db]: https://dbeaver.com/docs/dbeaver/Data-migration/
[db-menu]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/database-navigator-export_menu.png
[db-target]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/data-transfer-export-target.png
[db-transfer]: https://dbeaver.com/docs/dbeaver/Data-transfer/
[db-map]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/data-transfer-tables-mapping.png
[db-columns]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/configure-metadata-structure.png
[db-read]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/data-transfer-extraction-settings.png
[db-load]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/data-transfer-data-load-settings.png
[db-confirm]: https://dbeaver.com/docs/dbeaver/images/dt/dt_migration/data-transfer-confirm.png
[db-transform]: https://dbeaver.com/docs/dbeaver/Data-migration/#transform-column-values
[db-constraints]: https://dbeaver.com/docs/dbeaver/Data-migration/#migrate-constraints
[db-finish]: https://dbeaver.com/docs/dbeaver/Data-migration/#step-6-confirm
[dg]: https://www.jetbrains.com/zh-cn/help/datagrip/import-data.html#import_tables
[dg-source]: https://resources.jetbrains.com/help/img/idea/2026.3/db_import_table_source.png
[dg-map]: https://resources.jetbrains.com/help/img/idea/2026.3/db_import_table_mapping.png
[dg-table]: https://www.jetbrains.com/zh-cn/help/datagrip/working-with-the-data-editor.html#copy_table_data
[dg-structure]: https://www.jetbrains.com/zh-cn/help/datagrip/working-with-the-data-editor.html#copy_table_structure
[dg-backup]: https://www.jetbrains.com/zh-cn/help/datagrip/database-explorer.html#create_a_quick_table_backup
[dg-query]: https://www.jetbrains.com/zh-cn/help/datagrip/database-output-tool-window.html
[dg-options]: https://www.jetbrains.com/zh-cn/help/datagrip/import-data.html#settings_mapping
[dg-preview]: https://www.jetbrains.com/zh-cn/help/datagrip/import-data.html#preview_mapping
[dg-dialog]: https://www.jetbrains.com/zh-cn/help/datagrip/import-data.html#import_dialogs
[release]: https://github.com/dbeaver/dbeaver/releases/tag/26.3.1
[import-action]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/handlers/DataImportHandler.java#L66-L98
[import-source]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/pages/database/DatabaseProducerPageInputObjects.java#L264-L296
[transfer-action]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/handlers/DataTransferHandler.java#L39-L65
[drop-confirm]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/pages/database/DatabaseConsumerPageMapping.java#L1046-L1071
[show-ddl]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/pages/database/ConfigureMetadataStructureDialog.java#L269-L320
[run-ddl]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/pages/database/ConfigureMetadataStructureDialog.java#L393-L431
[truncate-confirm]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer.ui/src/org/jkiss/dbeaver/tools/transfer/ui/pages/database/DatabaseConsumerPageLoadSettings.java#L444-L459
[copy-node]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/navigator/actions/NavigatorHandlerCopyAbstract.java#L121-L138
[paste-node]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/navigator/actions/NavigatorHandlerObjectCreateCopy.java#L89-L114
[paste-manager]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/navigator/actions/NavigatorHandlerObjectCreateBase.java#L143-L171
[my-cols]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.mysql/src/org/jkiss/dbeaver/ext/mysql/model/MySQLTableBase.java#L63-L76
[my-keys]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.mysql/src/org/jkiss/dbeaver/ext/mysql/model/MySQLTable.java#L196-L248
[drop-node]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/navigator/dnd/NavigatorDropTargetListener.java#L109-L120
[map-attr]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseMappingAttribute.java#L206-L269
[ddl-check]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferUtils.java#L238-L265
[skip-cols]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseMappingContainer.java#L166-L195
[target-type]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseMappingAttribute.java#L359-L375
[map-type]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/struct/DBStructUtils.java#L388-L468
[build-ddl]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferUtils.java#L535-L642
[db-plugin]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/plugin.xml#L20-L29
[no-extra]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseConsumerSettings.java#L179-L219
[fallback]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferUtils.java#L257-L277
[pk-sql]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferUtils.java#L317-L357
[identifier]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/DBUtils.java#L1381-L1430
[job-schedule]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/task/DTTaskHandlerTransfer.java#L112-L193
[job]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/DataTransferJob.java#L143-L186
[produce]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferProducer.java#L303-L335
[read-sql]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.jdbc/src/org/jkiss/dbeaver/model/impl/jdbc/struct/JDBCTable.java#L182-L195
[row-callback]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.jdbc/src/org/jkiss/dbeaver/model/impl/jdbc/struct/JDBCTable.java#L264-L282
[consume]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferConsumer.java#L418-L481
[target-session]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferConsumer.java#L630-L660
[insert-sql]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.jdbc/src/org/jkiss/dbeaver/model/impl/jdbc/struct/JDBCTable.java#L435-L460
[source-defaults]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseProducerSettings.java#L42-L51
[target-defaults]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseConsumerSettings.java#L62-L74
[saved-defaults]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseConsumerSettings.java#L343-L370
[batch]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/impl/data/ExecuteBatchImpl.java#L109-L159
[ddl-commit]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferUtils.java#L765-L777
[commit]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferConsumer.java#L586-L607
[rollback]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferConsumer.java#L681-L695
[insert-errors]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferConsumer.java#L542-L584
[bulk]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.data.transfer/src/org/jkiss/dbeaver/tools/transfer/database/DatabaseTransferConsumer.java#L307-L333
[pg-file]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.postgresql/src/org/jkiss/dbeaver/ext/postgresql/model/PostgreCopyLoader.java#L104-L130
[pg-copy]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.postgresql/src/org/jkiss/dbeaver/ext/postgresql/model/PostgreCopyLoader.java#L210-L269
[pg-cols]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.postgresql/src/org/jkiss/dbeaver/ext/postgresql/model/PostgreTableBase.java#L101-L123
[pg-constraints]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.postgresql/src/org/jkiss/dbeaver/ext/postgresql/model/PostgreTableReal.java#L83-L91
[pg-keys]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.postgresql/src/org/jkiss/dbeaver/ext/postgresql/model/PostgreTable.java#L101-L132
