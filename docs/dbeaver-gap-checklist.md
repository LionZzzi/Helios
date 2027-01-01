# Helios 与 DBeaver 功能差距清单

本清单对照 [Helios](../README.md) 的 `111eb93` 和 [DBeaver Community 26.3.1 桌面版](https://dbeaver.io/2026/12/20/dbeaver-26-3-1/)，核对日期为 2026-12-31。优先级按 MySQL 和 PostgreSQL 用户的日常开发需求排列，优先解决浏览数据、导入导出和修改表结构时需要切换工具的问题。

核对时共列出 **15 项缺失、25 项部分支持**。另有 2 项既定设计取舍和 6 组商业版或扩展能力，单独列在文末。

**核对方法**　检查 Helios 的界面代码、桌面命令、数据库实现、测试用例和设计记录，对照各项链接的官方说明。未连接真实数据库做双端实测。「缺失」指未找到用户可用的对应入口或流程。「部分」指已有基础能力，仍缺少列出的操作。能手写 SQL 完成的操作，只评估客户端能否辅助完成。每个勾选项按一个用户场景计。

## P0　建议最先补齐的 6 项

- [ ] **01　部分｜[查询结果分批读取](https://dbeaver.com/docs/dbeaver/Navigation/)**　表数据页已经能翻页。自由 SQL 每组最多保留 1,000 行，整次请求还受 512 组和约 32 MiB 限制。应能按需取下一批、查看总行数和停止读取，例如直接查看第 1,001 行。
- [ ] **02　部分｜[按筛选条件或查询导出全部结果](https://dbeaver.com/docs/dbeaver/Data-export/)**　网格只导出已加载数据，对象树能流式导出整表但忽略筛选。应能选择已加载行、所选行列、全部匹配行或[直接把查询导出到文件](https://dbeaver.com/docs/dbeaver/SQL-Execution/)。例如筛出 8,000 行、当前页 100 行时能只导出这 8,000 行。
- [ ] **03　缺失｜[CSV 导入向导](https://dbeaver.com/docs/dbeaver/Data-import/)**　可导入连接和 SQL 文件，缺少把数据文件写入表的流程。先支持编码、分隔符、表头、空值、列映射、预览和失败行定位。
- [ ] **04　部分｜[多行多列复制粘贴](https://dbeaver.com/docs/dbeaver/Data-Viewing-and-Editing/)**　目前可复制单元格或整行，整行仅能粘贴到同一表页的新增行。应能框选区域、带列名复制，从 Excel 等粘贴多行，复用现有的变更预览和确认提交。
- [ ] **05　部分｜[可视化建表](https://dbeaver.com/docs/dbeaver/New-Table-Creation/)与[约束编辑](https://dbeaver.com/docs/dbeaver/Implementing-Constraints/)**　已有表可以改名、改字段、增删普通或唯一索引。缺少从空白建表、管理复合主键、[外键及级联规则](https://dbeaver.com/docs/dbeaver/Utilizing-Foreign-Keys/)、CHECK 等操作。沿用变更 SQL 预览即可。
- [ ] **06　缺失｜[按外键双向查数据](https://dbeaver.com/docs/dbeaver/References-Panel/)**　已能看外键定义。还需从订单的客户 ID 打开对应客户，再从客户反查所有订单，返回时保留原页筛选和位置。

核对位置包括 [查询结果截断](../src-tauri/src/db/editor.rs#L145)、[结果导出](../src/components/ExportGrid.vue)、[整表导出](../src-tauri/src/db/export.rs#L32)、[文件入口](../src-tauri/src/files.rs)、[表格粘贴](../src/components/DataGrid.vue#L318) 和 [结构变更生成](../src/structure.ts#L114)。

## P1　补齐常用开发和排障流程

### 数据浏览与迁移

- [ ] **07　部分｜[结果内查找](https://dbeaver.com/docs/dbeaver/Data-Search/)和[高级筛选](https://dbeaver.com/docs/dbeaver/Data-Filters/)**　表页已有 AND 或 OR 组合条件、按值筛选和单列排序。补结果内查找、多列排序、隐藏列、保存和复用筛选条件。
- [ ] **08　部分｜[编辑撤销与变更 SQL](https://dbeaver.com/docs/dbeaver/Data-Viewing-and-Editing/)**　已有撤销删除、整批回滚和修改值预览。补逐次撤销、重做，以及提交前查看和复制整批变更 SQL。
- [ ] **09　部分｜[导出格式与选项](https://dbeaver.com/docs/dbeaver/Data-transfer/)**　数据导出已有 CSV、TSV、JSON。补 SQL INSERT、Markdown、HTML、XML、XLSX 以及编码、分隔符和 NULL 表示方式。XLSX 导出以 [26.3.1 发布说明](https://dbeaver.io/2026/12/20/dbeaver-26-3-1/) 为准。
- [ ] **10　缺失｜[跨表、跨库和跨连接迁移](https://dbeaver.com/docs/dbeaver/Data-migration/)**　需支持把多张源表或查询结果映射到目标表，选择新建或追加，校对列类型并查看写入统计。

核对位置包括 [数据页](../src/components/DataGrid.vue)、[筛选条件](../src/gridFilter.ts)、[导出入口](../src/components/ExportObjects.vue) 和 [桌面端请求类型](../src-tauri/src/db.rs#L31)。

### SQL 编辑和执行

- [ ] **11　缺失｜[执行参数与脚本变量](https://dbeaver.com/docs/dbeaver/SQL-Execution/)**　运行带 `:customer_id`、`?` 的查询时弹窗填值，支持脚本变量和变量面板。表格写入已有后端参数绑定，查询编辑器仍缺交互入口。
- [ ] **12　部分｜[可自定义的 SQL 模板](https://dbeaver.com/docs/dbeaver/SQL-Templates/)**　已有收藏和按表生成四类基础 SQL。补缩写展开、占位符跳转、按当前连接或对象填值。
- [ ] **13　部分｜[语义检查](https://dbeaver.com/docs/dbeaver/SQL-Code-Editor/)与[跳转定义](https://dbeaver.com/docs/dbeaver/SQL-Execution/)**　已有目录、列名和别名补全。补编辑时标出不存在的表列、从光标处打开对象定义。血缘工作区内的 SQL 定位继续保留。
- [ ] **14　部分｜[固定和拆分结果标签](https://dbeaver.com/docs/dbeaver/SQL-Execution/)**　一次执行能显示多组结果，再次执行会替换它们。补保留上次结果、重命名、拆出并排查看。
- [ ] **15　部分｜[脚本执行策略](https://dbeaver.com/docs/dbeaver/SQL-Execution/)**　支持选区、当前语句、完整脚本和停止。补按语句或每 N 条提交、遇错停止或继续、调用原生客户端执行脚本。

核对位置包括 [编辑器补全](../src/components/Query.vue#L155)、[执行和结果替换](../src/components/Query.vue#L277)、[SQL 库](../src/components/Library.vue) 和 [查询测试](../tests/database-workspace.spec.ts#L217)。

### 结构设计与管理

- [x] **16　已补齐｜[表关系图 ERD](https://dbeaver.com/docs/dbeaver/ER-Diagrams/)**　按表或模式展示主外键、关联列和基数，支持[自选表、虚拟关系和注释](https://dbeaver.com/docs/dbeaver/Custom-Diagrams/)。2027-01-01 已实现[同一数据库范围内的 ER 图](../README.md#er-图)，详见[调研与验证](er-diagram-research.md)。
- [ ] **17　缺失｜[简单结构对比](https://dbeaver.com/docs/dbeaver/Simple-Structure-Compare/)**　选同一数据库类型下的两个表或模式，比较列、约束和定义，输出差异报告。现有血缘快照比较的是数据来源和表达式。
- [ ] **18　部分｜[新建和删除数据库对象](https://dbeaver.com/docs/dbeaver/Basic-operations/)**　补对象树中新建数据库、模式、视图和删除表等入口，执行前展示目标、依赖和变更 SQL。
- [ ] **19　部分｜[函数、触发器和存储过程管理](https://dbeaver.com/docs/dbeaver/Incorporating-Triggers/)**　现有对象树能打开定义或属性，普通视图可修改。补例程和触发器的创建、编辑、删除流程。
- [ ] **20　部分｜[PostgreSQL 结构脚本](https://dbeaver.com/docs/dbeaver/SQL-Generation/)**　当前表 DDL 是字段与约束摘要。补独立索引、分区子表、注释、授权及依赖顺序，明确列出脚本覆盖范围。

核对位置包括 [对象菜单](../src/components/Sidebar.vue#L939)、[结构详情](../src/components/StructureDetails.vue)、[PostgreSQL DDL](../src-tauri/src/db/catalog.rs#L47)、[血缘模型](../src/lineage/model.ts) 和 [快照交换](../src/lineage/exchange.ts)。

### 备份与监控

- [ ] **21　缺失｜[原生备份与恢复](https://dbeaver.com/docs/dbeaver/Backup-Restore/)**　集成 MySQL 和 PostgreSQL 的原生工具，配置客户端路径、对象范围、备份文件、恢复目标和执行日志。现有结构导出不能作为完整备份。
- [ ] **22　缺失｜[会话管理器](https://dbeaver.com/docs/dbeaver/Session-Manager-Guide/)**　查询页能停止自己发起的查询。补按服务器查看各会话、运行 SQL、用户、状态和持续时间，再按权限提供取消或终止操作。
- [ ] **23　缺失｜[PostgreSQL 锁管理](https://dbeaver.com/docs/dbeaver/Lock-Manager/)**　列出锁、等待会话及阻塞源，能定位对应 SQL。DBeaver 官方支持列表明确列有 PostgreSQL，MySQL 同类能力可另行评估。
- [ ] **24　缺失｜[服务器监控面板](https://dbeaver.com/docs/dbeaver/Dashboards/)**　侧栏「监控」入口仍禁用。按引擎显示会话、吞吐、事务、I/O 等趋势，连接存活检测继续独立运行。

核对位置包括 [监控占位](../src/components/ModuleRail.vue#L53)、[取消查询](../src-tauri/src/db/editor.rs#L284)、[结构导出提示](../src/components/ExportObjects.vue) 和 [桌面端命令](../src-tauri/src/main.rs#L278)。

## P2　按用户群和工作量选择

### 深度查询与数据分析

- [ ] **25　部分｜[事务管理](https://dbeaver.com/docs/dbeaver/Auto-and-Manual-Commit-Modes/)**　已有手动提交、回滚和关闭确认。补设置隔离级别、写入时自动切换手动提交、跨标签查看[待提交事务](https://dbeaver.com/docs/dbeaver/Pending-Transactions/)和事务日志。
- [ ] **26　部分｜[实测执行计划](https://dbeaver.com/docs/dbeaver/Query-Execution-Plan/)**　已有估算计划树、流程图和扫描概览。按引擎支持情况增加 ANALYZE、BUFFERS、TIMING 等选项，展示实际行数与耗时。实测会执行查询，需单独确认，保留默认估算模式。
- [ ] **27　部分｜[查询管理器](https://dbeaver.com/docs/dbeaver/Query-Manager/)**　已有最近 500 条编辑器历史及搜索。补会话内查看表格读写、元数据请求、事务事件、耗时与错误，区分用户 SQL 和客户端内部 SQL。
- [ ] **28　缺失｜[跨表搜索数据值](https://dbeaver.com/docs/dbeaver/DB-Full-Text-Search/)**　已可搜索对象名、列名和备注。还需支持在指定范围内搜索实际数据值，例如定位某个订单号出现在哪几张表。
- [ ] **29　缺失｜[选区统计](https://dbeaver.com/docs/dbeaver/Calc-Panel/)和[分组聚合](https://dbeaver.com/docs/dbeaver/Grouping-Panel/)**　选中单元格即可计数、求和、求均值，选择字段后生成分组统计。区分当前选区和数据库全量统计。
- [ ] **30　部分｜[单行表单与文本视图](https://dbeaver.com/docs/dbeaver/Data-View-and-Format/)**　已有网格和单元格详情。补宽表单条记录纵向查看、纯文本结果、[按间隔刷新](https://dbeaver.com/docs/dbeaver/Data-Refresh/)。
- [ ] **31　部分｜[特殊类型查看器](https://dbeaver.com/docs/dbeaver/Value-Panel/)**　已有长文本、JSON 格式化和部分二进制值的十六进制显示。补二进制文件查看与另存、日期等专用编辑控件和[空间数据地图](https://dbeaver.com/docs/dbeaver/Working-with-Spatial-GIS-data/)。

核对位置包括 [事务执行](../src-tauri/src/db/editor.rs#L323)、[计划入口](../src/components/Query.vue#L282)、[历史记录](../src/components/Query.vue#L354)、[目录搜索](../src/treeSearch.ts) 和 [单元格解码](../src-tauri/src/db.rs#L639)。

### 管理、连接和工作区

- [ ] **32　部分｜[账号与权限管理](https://dbeaver.com/docs/dbeaver/Database-driver-PostgreSQL/)**　已有账号、成员关系及直接授权查看，可生成建用户、登录开关和表授权 SQL。补[当前账号改密](https://dbeaver.com/docs/dbeaver/Change-current-user-password/)、角色成员维护、PostgreSQL 行安全策略等入口。
- [ ] **33　缺失｜[数据库维护工具](https://dbeaver.com/docs/dbeaver/Task-Management/)**　按引擎提供表维护和统计信息收集入口，显示目标表、参数、执行输出和失败原因。
- [ ] **34　缺失｜[可保存并手动运行的任务](https://dbeaver.com/docs/dbeaver/SQL-Script-Task/)**　保存 SQL 脚本或数据传输配置，重复执行，统一展示[后台任务的进度和取消操作](https://dbeaver.com/docs/dbeaver/Background-Tasks/)。定时运行另列。
- [ ] **35　部分｜[项目与脚本目录](https://dbeaver.com/docs/dbeaver/Projects/)**　已有连接分组和 SQL 库，支持打开及另存脚本。补按项目隔离连接与脚本、挂载[外部脚本目录](https://dbeaver.com/docs/dbeaver/Script-Management/)、[跨文件搜索](https://dbeaver.com/docs/dbeaver/File-Search/)和项目打包迁移。
- [ ] **36　部分｜[连接配置迁移](https://dbeaver.com/docs/dbeaver/How-to-import-Connections-from-External-Tools/)**　目前只导入 DBX 明文 JSON 中的直连配置。建议先做 DBeaver 连接配置的非敏感字段导入、冲突预览和 Helios 配置导出，继续排除密码。
- [ ] **37　部分｜[网络配置复用](https://dbeaver.com/docs/dbeaver/Network-profiles/)与[连接初始化](https://dbeaver.com/docs/dbeaver/Configure-Connection-Initialization-Settings/)**　已有 SSH 和 TLS。补多连接共用网络配置、[手动代理](https://dbeaver.com/docs/dbeaver/Proxy-configuration/)、显式配置 PostgreSQL [PgPass](https://dbeaver.com/docs/dbeaver/Authentication-PostgreSQL-Pgpass/) 和连接初始化 SQL。
- [ ] **38　部分｜[更多数据库](https://dbeaver.io/about/)与[驱动管理](https://dbeaver.com/docs/dbeaver/Driver-Manager/)**　产品只提供 MySQL、PostgreSQL 两个连接类型。可按用户需求逐个评估 SQLite、MariaDB、SQL Server、Oracle、ClickHouse 及自定义驱动。现有 JDBC URL 解析只预填连接信息。
- [ ] **39　缺失｜[基础 AI 助手](https://dbeaver.com/docs/dbeaver/AI-Smart-Assistance/)**　社区版已有 AI 对话和自然语言生成 SQL。Helios 可选做草稿生成，允许用户控制元数据范围，保留现有 SQL 审阅流程。
- [ ] **40　部分｜[Linux 桌面发行](https://dbeaver.io/download/)**　现有发布流程面向 Apple Silicon 和 Windows x64 测试版。仍缺 Linux 安装包、密码保存和 SSH 交互验证。

核对位置包括 [权限面板](../src/components/AccessPanel.vue#L75)、[连接导入](../src/components/ImportConnections.vue#L20)、[连接模型](../src/types.ts#L3)、[桌面后端](../src-tauri/src/main.rs#L19)、[工作区](../src/work.ts)、[系统密码保存](../src-tauri/src/secrets.rs#L85) 和 [平台说明](../README.md)。

## 单独评估的设计取舍

以下两点来自既有设计记录，不计入上面的 40 项。

- **可编辑范围**　DBeaver 在部分 [可定位的查询结果](https://dbeaver.com/docs/dbeaver/Data-Editor/)中允许修改，也能配置[虚拟唯一键](https://dbeaver.com/docs/dbeaver/Virtual-Keys/)。Helios [明确限制](adr/0002-table-editing.md)自由查询结果、视图和无主键表的写入。建议先支持从可识别的查询行跳回原表，维持按真实主键提交的要求。
- **会话连续性**　Helios [默认在每次执行后释放查询会话](adr/0003-query-sessions.md)，表格提交也使用独立事务。若需要跨次保留临时表或会话变量，可另行评估显式固定会话，继续隔离表格提交。

## 商业版和扩展能力

下列功能在 Helios 中也未见对应流程。按 [DBeaver 版本说明](https://dbeaver.com/switch-to-dbeaver-pro/) 和 [扩展目录](https://dbeaver.com/docs/dbeaver/Eclipse-extensions/) 单列，不计入社区版基础清单。

- [ ] **结构与数据同步**　[Schema 差异及迁移脚本](https://dbeaver.com/docs/dbeaver/Schema-compare/)、[表数据逐行对比与同步](https://dbeaver.com/docs/dbeaver/Data-compare/)。第 17 项只输出结构报告。
- [ ] **自动化和测试数据**　[定时调度](https://dbeaver.com/docs/dbeaver/Task-Scheduler/)、组合任务、[模拟数据生成](https://dbeaver.com/docs/dbeaver/Mock-Data-Generation/)。
- [ ] **可视化开发**　[拖拽构造查询](https://dbeaver.com/docs/dbeaver/Visual-Query-Builder/)、[在 ER 图里改结构并生成 DDL](https://dbeaver.com/docs/dbeaver/Edit-mode/)、[查询结果图表](https://dbeaver.com/docs/dbeaver/Managing-Charts/)。
- [ ] **高级文件处理**　[XLSX、XML 导入及 Parquet 导出](https://dbeaver.com/docs/dbeaver/Data-transfer/)。XLSX 导出已列入第 09 项。
- [ ] **开发扩展**　[PostgreSQL 过程断点调试](https://dbeaver.com/docs/dbeaver/PGDebugger/)、[项目 Git 集成](https://dbeaver.com/docs/dbeaver/Project-team-work/)。可用性还取决于安装的扩展和服务端配置。
- [ ] **企业和团队场景**　[NoSQL、云资源发现、企业认证、外部密钥管理](https://dbeaver.com/switch-to-dbeaver-pro/)，以及[团队共享连接、脚本和权限](https://dbeaver.com/edition/)。
