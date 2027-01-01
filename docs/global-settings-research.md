# Navicat、DBeaver、DataGrip 和 DBX 的全局设置怎么做

**在订单表把行数改成 50，再打开客户表，也会变成 50 吗？** 这取决于控件把值存在哪一层。[Navicat 的表内齿轮][n-bar]只改订单表。[DBeaver 的结果栏][d-inline]在有数据源时会写入当前连接，客户表也可能跟着变。[DataGrip][g-limit]还把每页显示行数与一次预取行数分开。[DBX 的分页菜单][x-menu]让用户明确选择「仅本次」「设为默认」或「设为此表的默认值」。

调研日期为 2027-01-01，以桌面端、macOS 为主。按 [Helios 的架构记录](adr/0001-independent-desktop-client.md)，DBX 指 [t8y2/dbx 0.6.86][x-version]。另核对了 [Navicat Premium 18][n-mac]、[DBeaver Community 26.3.1][d-rel] 和 [DataGrip 2026.3][g-main]。下文区分官方手册与截图、公开源码和本地验证。运行了 DBX 的分页函数和 Helios 的一条界面用例，未并排实测四款桌面客户端。Navicat 的内部实现和 DataGrip 专有数据库模块只写公开资料能确认的部分。

## 四个入口，八张界面图

| 产品 | 从哪里打开 | 如何找到选项 | 官方或项目原图 |
| --- | --- | --- | --- |
| Navicat | [Mac 应用菜单 → 设置][n-mac]，[⌘,][n-keys]。[Windows 工具 → 选项][n-win] | [按功能选分类][n-article]。要调当前表，可直接用[数据编辑器导航栏][n-bar] | [记录][n-rec-img] · [编辑器][n-edit-img]，两张均为 2023 年 Windows 示例 |
| DBeaver | [Window → Preferences][d-data]。[Mac ⌘,，Windows / GTK Ctrl+Alt+S][d-keys] | 左上过滤树，右上切换全局和指定连接。还可从[单元格右键菜单][d-format]进入相同页面 | [全局格式][d-img] · [连接格式][d-con-img] |
| DataGrip | [Mac 应用菜单、Windows / Linux 文件菜单 → Settings][g-main]。[Mac ⌘,][g-keys]，其他默认 Ctrl+Alt+S | [左上搜索][g-dialog]过滤分类，右侧突出匹配项，顶部显示路径。项目专用项有图标 | [数据编辑器][g-img] · [搜索页大小][g-find-img] |
| DBX | [工具栏齿轮][x-toolbar]或[可改的快捷键][x-key]。[Mac ⌘,，Windows / Linux Ctrl+,][x-mod] | [工作区标签][x-page]，分类与正文分开滚动，正文顶部[跨分类搜索][x-results] | [编辑器预览][x-editor-img] · [SQL 格式化][x-format-img]，来自上游的界面样例 |

两处版本差异值得留意。Navicat 旧图中日期格式在 Records 里，18 版 Windows [单列「格式」][n-format]。DBX 图中能看到「安全」，该提交的[分类定义][x-nav]只在 Web 端加入它。

## 哪些功能放在设置里

| 产品 | 编写与执行 SQL | 防止误操作 | 复用或迁移偏好 |
| --- | --- | --- | --- |
| Navicat | [代码洞察力][n-insight]可在打开连接时更新补全信息，也可在查询窗口手动刷新 | [常规][n-general]可要求删除对象时二次确认、保存前预览 SQL | [个人云账户][n-cloud]可同步表配置、连接配置、收藏和配色 |
| DBeaver | [SQL Processing][d-sql]可选脚本结束、逐句、每 N 条提交或不自动提交 | [Confirmations][d-confirm]管理断开或重连时遇到未结束事务的提示 | [Data Formats][d-format]可建命名方案。新方案从格式化器的内置默认值起步 |
| DataGrip | [Query Execution][g-exec]可分别指定光标处、空白处和选中 SQL 的执行范围 | [执行前警告][g-exec]可提示缺少 WHERE 的 UPDATE 或 DELETE。连接只读在[数据源选项][g-readonly]里单独设置 | [Keymap][g-map]从预设派生副本，[Backup and Sync][g-sync]跨设备同步 |
| DBX | [编辑器][x-execute]可以选执行全部或光标所在语句，并设置新编辑器的默认事务模式 | 打开[危险操作确认][x-danger]后才出现交互式 DDL 拦截开关。[适用范围说明][x-guard]明确排除了文件导入、数据传输等入口 | 可[导出应用偏好][x-share]或只[导出 SQL 格式化规则][x-formatter] |

## 改行数时，哪些页面会跟着变

| 产品 | 全局页控制什么 | 从业务界面修改时的范围与生效时机 |
| --- | --- | --- |
| Navicat | [设置 → 记录 → 限制记录][n-records]控制每页行数，网格和外键选择窗口都会用到 | 表内设置[只作用于该表][n-bar]，再次打开仍用表内设置。后来修改全局值，只影响[尚无单独设置的表或集合][n-limit] |
| DBeaver | [编辑器 → 数据编辑器][d-data]里的 ResultSet fetch size 控制分段取数，[内置值 200][d-default]。自动取下一段、使用 SQL 限制读取另有开关 | 结果栏改值会[保存到当前数据源][d-inline]，同一连接的其他结果视图可读到。取下一段时[重新求值][d-next]，视图已有显式分段值时[优先用它][d-read] |
| DataGrip | [Database → Data Editor and Viewer][g-limit]中，Limit page size to 控制一页显示几行，Result set prefetch size 控制一批从数据库取几行 | [示例图][g-img]中每页 500、预取 100。分页工具栏也能改页大小。已有表格可用 [Reload Page][g-reload]应用变更。未找到说明该快捷修改是否跨重启保留到单表的官方依据 |
| DBX | [数据 → 打开表默认每页行数、查询结果默认每页行数][x-size-ui]分别配置，源码[初始值均为 100][x-sizes]，另有[结果行数上限][x-warning] | [仅本次][x-change]回到第一页并重新请求。[设为默认][x-patch]按场景更新打开表或查询结果的默认值。能识别具体表时才有[单表保存与恢复继承][x-table-ui] |

**比较行数设置时，要区分每页显示、每次读取和累计保留。** 以 [DBX 的服务端分页][x-cap]为例，程序可以[限制单次请求量，同时保留偏移量][x-offset]。即使限制每次最多取 1,000 行，下一页仍然可以从第 1,001 行开始。

## Navicat　用任务分类组织设置，在表内保留例外

- **分类与表单。** [Windows 编辑器旧图][n-edit-img]左侧是一层分类，右侧将复选框、依赖开关的阈值、字体下拉框和语法色块分组，页内有 Default，底部是 OK 和 Cancel。[当时的日期格式示例][n-date]支持查看输出样例、点 OK 后到表格核对。18 版 macOS 手册没有说明整个窗口的搜索、撤销和落盘机制，这些细节不从旧图外推。
- **按任务拆开相关选项。** macOS [常规][n-general]管系统配色、对象树、删除二次确认和保存前预览 SQL。[选项卡][n-tabs]管启动时恢复上次标签或指定标签组。[代码洞察力][n-insight]管补全、悬停延迟和诊断，[编辑器][n-editor]管字体、折行、高亮和大文件阈值。对象列表、脚本和网格可以[分别选字体][n-font]。
- **设置会改变操作流程。** [记录][n-records]把自动开始事务和自动应用单条修改列为两个开关。前者决定是否自动开启事务。后者决定移到下一行时是否应用本行的编辑，关掉后可以跨多行编辑再[统一点应用][n-grid]。导航树里是否列出表的字段和索引要[重开库或模式][n-general]才更新。
- **能保存和迁移什么。** [自动恢复][n-recover]分别控制查询、模型、BI 工作区的定时保存，[日志][n-log]另设路径、文件数量和大小。[个人同步][n-cloud]列出表配置、连接配置、收藏和配色。[迁移手册][n-migrate]说明 `.ncx` 里存放连接配置，未承诺备份整套首选项。

## DBeaver　同一张表单可编辑工作区默认值或数据源覆盖值

[全局数据格式页][d-img]左边是树，右边有配置方案、地区、格式属性表和 Sample。点击右上角 Datasource settings 选连接后，[连接页][d-con-img]顶部出现带连接名的复选框和返回全局的链接。取消专用设置会[禁用整块内容][d-disable]。改格式时，[格式化器渲染样例][d-sample]，若新值无法渲染，[属性编辑器回退原值][d-check]。

1. **打开与注册。** 桌面版[命令处理器][d-handler]接受页面 ID，打开[可调整大小、非模态、可复用的窗口][d-dialog]。数据编辑器插件在 [Eclipse 扩展点][d-plugin]注册页面层级、ID、类和检索关键词，同一 `PrefPageResultSetMain` 也注册为属性页。[TargetPrefPage][d-scope]依据传入的数据源选择偏好存储，并用[同一页面 ID 双向跳转][d-jump]。
2. **保存与重置。** [窗口][d-img]有 Restore Defaults、Apply、Cancel、Apply and Close。以结果集页为例，[Apply 与 OK 共用保存路径][d-ok]。恢复默认先将[内置值填回控件][d-reset]。取消「使用此连接设置」并保存则[清除本页的一组键][d-clear]，让它们继续继承。勾选并应用时会[成组写入多个控件值][d-write]，不能假定只写手动改过的一项。
3. **取值与持久化。** 工作区 [`.prefs` 文件][d-prefs]保存键值。桌面[连接注册表][d-reg]把平台偏好传给[数据源存储][d-store]。读值先查显式项，缺省时[回到父级，父级仍为默认时还会考虑驱动默认值][d-parent]。程序从[连接 JSON][d-json] 的 `custom-properties` [读入连接偏好][d-load]，写出时[过滤与默认值一致的项][d-save]。
4. **回到具体操作。** 分段大小的键是 [`resultset.maxrows`][d-key]。结果栏改它时[直接保存到连接][d-inline]，下一段取数从[当前执行上下文的偏好][d-runtime]读取。同一个设置树里，[SQL Processing][d-sql]另管参数识别、单句超时、脚本提交频率与报错处理，[Confirmations][d-confirm]集中管断开连接等操作是否询问。

## DataGrip　搜到具体控件，同时看到它属于哪一层

- **先搜动作，再改值。** 在[设置搜索][g-find-img]里输入 `Limit page`，左树只剩相关分支，右侧其他项变暗，匹配的复选框被圈出。[Find Action][g-find] 也能找到同一选项。双击 Shift 后输入 `/` 可以按设置组查找。右侧的 [Apply、OK、Cancel][g-dialog] 分别表示应用并停留、应用并关闭、放弃未应用的修改。
- **分辨作用域。** [全局配置][g-main]对当前版本打开的项目生效，包括外观、通知、补全和插件。项目设置有图标，存入项目的 [`.idea` 目录][g-project]。为新项目设默认值与修改已有项目是两个入口。以 [SQL 方言][g-dialect]为例，普通 SQL 文件可以按文件或目录、项目、全局逐级取值。绑定数据源的控制台还受所附数据源或模式约束。
- **沿工作流程拆页。** [Database 分支][g-db]把[执行哪一段 SQL][g-exec]、[识别哪些参数][g-param]、[运行后打开哪个输出窗口][g-output]和[数据网格怎么显示][g-limit]分开。快捷键在 [Keymap][g-map]，修改预设会生成可编辑副本。
- **保存与恢复。** [Backup and Sync][g-sync] 可跨设备同步，手动 ZIP 导出可选 IDE 配置，项目级设置不随包导出。整套[还原出厂设置][g-main]先备份配置，再重启。这个动作和丢弃本次草稿的影响范围不同。
- **能核实的实现。** IntelliJ Platform 用 [`applicationConfigurable` 和 `projectConfigurable`][g-guide] 注册设置页。官方 [Configurable 示例][g-code]把界面与已保存状态分开，`isModified()` 比较差异，`apply()` 写入状态，`reset()` 把当前状态填回表单。[PersistentStateComponent][g-state] 提供加载和保存接口。这能解释平台支持的实现方式，不能断言 DataGrip 每个专有选项都使用示例中的类或文件。

## DBX　在工作区标签页中预览和应用设置

[主窗口][x-page]用 `v-if` 控制设置标签页是否打开，用 `v-show` 切换可见性，切回查询仍保留设置草稿。[打开时][x-open]默认定位到外观，也可指定类别和小节。工具栏上若有 [MCP 更新提示][x-badge]，点齿轮会直接进入 MCP。[宽窗][x-layout]左侧列出[外观、编辑器、SQL 格式化、导航、数据、快捷键等类别][x-nav]，窄窗改为顶部横排。搜索框位于内容区上方。

- **从关键词找到控件。** [搜索索引][x-index]先排除当前不可见的项目，再匹配本地化的标题、说明、分类名和关键词。输入「查询超时」，在[按类别分组的结果][x-results]中用[方向键和回车][x-keyboard]选中[编辑器下的条目][x-target]，页面会[切换分类、滚动到目标并短暂高亮][x-highlight]。
- **分清预览与保存。** 编辑器用[只读的 SQL 示例][x-preview]预览[草稿中的字体、字号和行高][x-font]。[常规页脚][x-footer]提供关闭、应用、应用并关闭。[应用][x-apply]保留当前页，「应用并关闭」在保存成功后关页，报错时显示提示并留在原页。带着未应用的草稿关闭时可选[继续编辑或放弃更改][x-discard]。[恢复默认][x-reset]按当前类别改写草稿，「关于我们」页另有[恢复所有默认设置][x-reset-all]。界面配色的行为不同，悬停选项可[临时预览][x-hover]，选定后就[应用配色][x-palette]并[单独保存][x-appearance]，放弃编辑器草稿不会撤销选定的配色。
- **只拦截相关更改。** 启用行数限制后，若查询结果上限小于每页行数，[输入框旁提示错误][x-warning]。只有本次改过相关字段才会[因此禁用「应用」][x-validate]，已有冲突不妨碍单独调整字号。若从结果表格修改默认每页行数，设置页会[只刷新还没改过的字段][x-refresh]，保留正在编辑的值。
- **保存与跨窗口同步。** 设置页[逐项比较编辑器草稿与原值][x-diff]，由 [Pinia 设置仓库][x-store]将改动[排队保存][x-queue]。桌面端 [Rust 命令][x-rust]加锁，收到变更字段时先与已有值合并。在 [SQLite 文件 `dbx.db`][x-db] 中以 [`editor_settings`][x-key-db] 为键，将 [JSON 写入 `app_state` 表][x-storage]，再广播给[监听设置事件的窗口][x-window]。
- **在连接里也能改全局值。** 「编辑器」中的[查询超时][x-timeout]针对读语句，以秒计，0 表示不限。编辑非插件连接时可选[「全局」或「当前连接」][x-scope]。若把「全局」从 60 秒改成 120 秒再保存，[连接编辑器会写回全局值][x-writeback]，并与[设置页][x-propagate]一样[更新所有选择继承该值的连接配置][x-inherit]。已单独设为 30 秒的连接保持原值。[空闲自动断开][x-idle]还会提示已连接的会话要重连后才生效。
- **迁移设置。** [通用导出][x-share]构造带版本号的 JSON，按白名单放入编辑器、外观和部分桌面偏好，[排除连接、SQL 库和 AI 配置][x-fields]。[SQL 格式化页][x-formatter]还有独立的导入、导出和方言预览。

### 实测 DBX 如何记住一个表的例外

在 Node 中运行上述提交的 [`tableOpenPageLimit` 和 `saveTableOpenPageSize`][x-table]，用内存 Map 模拟 localStorage。每一步都重新按表查值，A、B 是两个连接，库名均为 `shop`。数字是测试输入与返回的每页行数，未连接数据库。

| 操作 | A · public.orders | B · public.orders | A · archive.orders |
| --- | ---: | ---: | ---: |
| 全局设为 500 | 500 | 500 | 500 |
| 只给 A · public.orders 保存 50 | 50 | 500 | 500 |
| 全局改为 200 | 50 | 200 | 200 |
| 移除 A · public.orders 的专用设置 | 200 | 200 | 200 |

原因在于[单表键][x-table]包含连接、数据库、目录、模式和表名。[打开表时][x-read]优先读取该键，缺失才用全局值。「使用全局默认值」会[移除键][x-unset]。若只把 200 写回单表，下次全局调到 500 时，这个表仍会停在 200。另核对了[默认值变更函数][x-patch]，查询与打开表分别写 `pageSize` 和 `tableOpenPageSize`。提高查询上限还要在[分页菜单][x-menu]另行确认。

## 对 Helios 的建议

以下建议基于改动前的 Helios。当前实现见[使用说明](../README.md#全局设置)、[全局设置页面](../src/components/SettingsPage.vue)、[本机偏好](../src/preferences.ts)与[界面用例](../tests/preferences.spec.ts)。

### 先确定哪些状态适合进全局设置

| 现有控件 | 代码实际行为 | 建议保留的边界 |
| --- | --- | --- |
| [顶栏明暗切换](../src/App.vue#L304-L320) | [工作区](../src/work.ts#L251)更新页面样式，[桌面窗口](../src/App.vue#L144-L150)跟随 | 全局外观。顶栏继续快捷切换，设置页显示相同值 |
| [查询结果栏](../src/components/ResultControls.vue#L70-L101) | 直接修改[共享状态](../src/preferences.ts#L33-L38)，默认每批 500，启用自动加载。[首次查询](../src/components/Query.vue#L362-L372)和[后续读取](../src/queryResults.ts#L67-L82)都取当前值 | 全局查询默认值。保留现有快捷修改，标「所有查询 · 下次获取生效」。如增加「仅本次」，只覆盖这个结果流 |
| [表数据页](../src/components/DataGrid.vue#L67-L72) | 页大小初始 100，修改时[回第一页，未提交编辑时阻止重载](../src/components/DataGrid.vue#L260-L272) | 单独设「打开表时每页行数」，仅新开的表读取。保留当前页临时选择 |
| [历史与草稿](../src/components/Library.vue#L48-L70) | 关闭保留时会移除[磁盘上的工作区快照和历史键](../src/work.ts#L174-L238) | 全局偏好。关掉前说明删除范围，确认应用后再执行，预览和取消不删除内容 |
| [SQL 参数规则](../src/components/ParameterRules.vue#L6-L31) | [每个查询页](../src/components/Query.vue#L98-L106)各有一份规则 | 设置页如提供默认规则，只初始化新查询。已开标签沿用当前识别方式 |
| [连接表单](../src/components/Connection.vue) | [Rust 连接配置](../src-tauri/src/main.rs#L26-L55)含证书、超时、只读及生产保护 | 超时可做「继承」与「当前连接」。凭据、只读和生产保护仍归连接，恢复全局偏好不改这些值 |

本次运行了 [WebKit 分批读取用例](../tests/query-results.spec.ts#L112-L128)，使用[模拟桌面命令](../tests/session.ts)。已加载 500 行时调到 100，再滚动会显示 600 行。关闭自动加载并重新执行，首批为 100 行。用例通过。实际查询还受 [Rust 取数范围](../src-tauri/src/db/editor/results.rs#L140-L146)和[字节预算](../src-tauri/src/db/editor/results.rs#L236-L253)限制。

### 一个可实施的首版

1. **用单个设置标签承载常用项。** 顶栏齿轮和 macOS 的 `⌘,` 回到同一页，断开数据库也能用。先按「外观」「SQL 编辑器」「数据与结果」「历史与恢复」分组。沿用 [DBX 的标签方式][x-page]，从查询底栏、历史面板跳入同一设置项。搜索「行数」时分别显示「打开表时每页行数」和「查询结果每批行数」，附类别和生效时机，选中后像 [DataGrip][g-find-img] 一样高亮控件。
2. **让用户看到当前值从哪来。** 借鉴 [DBeaver 的双向跳转][d-jump]，例如连接表单显示「继承全局 · 60 秒」和「修改全局设置」链接。选择「当前连接」才启用输入框。恢复继承时移除覆盖值。继承与数值分开存，避免和 [0 表示不限时][x-idle]混淆。迁移旧连接时保留已明确保存的值。
3. **设置页单独编辑草稿。** 每个设置项定义稳定的键、类别、搜索词、默认值、允许范围和生效时机。打开时保留原值与草稿。应用时检查改动和关联约束，只写入改动项，成功后更新原值。底栏快捷修改只刷新未编辑字段，同一项两边都改过则提示选择。界面预览与[本机偏好的保存逻辑](../src/preferences.ts#L155-L175)分开，避免点取消时已经写盘。
4. **把三种恢复动作写清楚。** 「取消」丢弃上次应用以来的草稿，「恢复本页默认」只回填本类内置值，「使用全局默认值」移除当前对象的覆盖。首版可复用现有 `helios.*` 键。将来支持导入导出时，仿照 [DBX 的白名单][x-fields]只迁移偏好。连接、凭据、SQL 历史和工作区内容不随设置包移动。

[g-readonly]: https://www.jetbrains.com/help/datagrip/configuring-database-connections.html
[x-execute]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L9878-L9938
[x-danger]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L10478-L10510
[x-guard]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/i18n/locales/zh-CN.ts#L12430-L12434
[n-mac]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html
[n-win]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/win_manual/options_settings.html
[n-keys]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/hot_keys.html#common
[n-article]: https://www.navicat.com/en/company/aboutus/blog/2383-configuring-editor-settings-in-navicat.html
[n-date]: https://www.navicat.com/en/company/aboutus/blog/2373-formatting-dates-and-times-in-navicat
[n-rec-img]: https://www.navicat.com/link/Blog/Image/2023/20231201/date_and_time_display_formats_on_the_records_screen.jpg
[n-edit-img]: https://www.navicat.com/link/Blog/Image/2023/20231229/editor_screen.jpg
[n-font]: https://www.navicat.com.cn/support/help/%E5%A6%82%E4%BD%95%E5%B0%86%E5%AD%97%E4%BD%93%E6%A0%B7%E5%BC%8F%E6%88%96%E5%A4%A7%E5%B0%8F%E8%B0%83%E6%95%B4%E4%B8%BA%E6%88%91%E5%96%9C%E6%AC%A2%E7%9A%84%E8%AE%BE%E7%BD%AE%EF%BC%9F
[n-limit]: https://help.navicat.com/hc/en-us/articles/218283987-How-to-set-the-number-of-records-or-documents-displayed-per-page-in-Table-or-Collection-Viewer
[n-format]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/win_manual/options_settings.html#format
[n-bar]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_rdbms.html#navigation-bar
[n-grid]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/data_rdbms.html#grid-view
[n-general]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#general
[n-tabs]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#tabs
[n-insight]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#code-insight
[n-editor]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#editor
[n-records]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#records
[n-recover]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#auto-recovery
[n-log]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/options_settings.html#logging
[n-cloud]: https://www.navicat.com.cn/navicat-18-highlights
[n-migrate]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/migration.html
[d-rel]: https://github.com/dbeaver/dbeaver/releases/tag/26.3.1
[d-data]: https://dbeaver.com/docs/dbeaver/Data-Editor-preferences/
[d-format]: https://dbeaver.com/docs/dbeaver/Managing-Data-Formats/
[d-img]: https://dbeaver.com/docs/dbeaver/images/ug/DataFormatting_Preferences.png
[d-con-img]: https://dbeaver.com/docs/dbeaver/images/ug/DataFormatting_DatasourceSsettings_Workflow.png
[d-prefs]: https://dbeaver.com/docs/dbeaver/Admin-Manage-Preferences/
[d-json]: https://dbeaver.com/docs/dbeaver/Data-Sources-Json-Reference/
[d-sql]: https://dbeaver.com/docs/dbeaver/SQL-Execution/
[d-confirm]: https://dbeaver.com/docs/dbeaver/Configure-Confirmations/
[d-keys]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.app.standalone/plugin.xml#L377-L380
[d-handler]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.app.standalone/src/org/jkiss/dbeaver/ui/app/standalone/actions/PreferencesHandler.java#L31-L42
[d-dialog]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui/src/org/jkiss/dbeaver/ui/dialogs/WizardDialogModeless.java#L30-L86
[d-plugin]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/plugin.xml#L1535-L1575
[d-scope]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/preferences/TargetPrefPage.java#L153-L216
[d-disable]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/preferences/TargetPrefPage.java#L234-L264
[d-jump]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/preferences/TargetPrefPage.java#L285-L315
[d-ok]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.navigator/src/org/jkiss/dbeaver/ui/preferences/TargetPrefPage.java#L318-L335
[d-sample]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/editors/data/preferences/PrefPageDataFormat.java#L355-L393
[d-check]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/editors/data/preferences/PrefPageDataFormat.java#L608-L625
[d-reset]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/editors/data/preferences/PrefPageResultSetMain.java#L412-L430
[d-clear]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/editors/data/preferences/PrefPageResultSetMain.java#L380-L409
[d-write]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/editors/data/preferences/PrefPageResultSetMain.java#L332-L377
[d-reg]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.registry/src/org/jkiss/dbeaver/registry/DataSourceRegistry.java#L90-L102
[d-store]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.registry/src/org/jkiss/dbeaver/registry/DataSourcePreferenceStore.java#L45-L74
[d-parent]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/impl/preferences/SimplePreferenceStore.java#L170-L201
[d-save]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.registry/src/org/jkiss/dbeaver/registry/DataSourceSerializerModern.java#L1315-L1330
[d-load]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.registry/src/org/jkiss/dbeaver/registry/DataSourceSerializerModern.java#L817-L823
[d-key]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/ModelPreferences.java#L237-L243
[d-default]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/ModelPreferences.java#L359-L376
[d-inline]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/ResultSetViewer.java#L2203-L2229
[d-runtime]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/ResultSetViewer.java#L841-L847
[d-next]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/ResultSetViewer.java#L4492-L4531
[d-read]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/ResultSetViewer.java#L4615-L4630
[g-main]: https://www.jetbrains.com/help/datagrip/configuring-project-and-ide-settings.html
[g-dialog]: https://www.jetbrains.com/help/datagrip/settings-preferences-dialog.html
[g-keys]: https://www.jetbrains.com/help/datagrip/reference-keymap-mac-default.html
[g-limit]: https://www.jetbrains.com/help/datagrip/settings-tools-database-data-views.html
[g-reload]: https://www.jetbrains.com/help/datagrip/data-editor-and-viewer.html
[g-find]: https://www.jetbrains.com/help/datagrip/search-in-ide.html
[g-project]: https://www.jetbrains.com/help/datagrip/configure-project-settings.html
[g-dialect]: https://www.jetbrains.com/help/datagrip/settings-languages-sql-dialects.html
[g-db]: https://www.jetbrains.com/help/datagrip/settings-tools-database.html
[g-exec]: https://www.jetbrains.com/help/datagrip/query-execution.html
[g-param]: https://www.jetbrains.com/help/datagrip/settings-tools-database-user-parameters.html
[g-output]: https://www.jetbrains.com/help/datagrip/output-and-results.html
[g-map]: https://www.jetbrains.com/help/datagrip/configuring-keyboard-and-mouse-shortcuts.html
[g-sync]: https://www.jetbrains.com/help/datagrip/sharing-your-ide-settings.html
[g-img]: https://resources.jetbrains.com/help/img/idea/2026.3/db_settings_database_data_editor_and_viewer.png
[g-find-img]: https://resources.jetbrains.com/help/img/idea/2026.3/db_speed_search_in_settings.png
[g-guide]: https://plugins.jetbrains.com/docs/intellij/settings-guide.html
[g-code]: https://plugins.jetbrains.com/docs/intellij/settings-tutorial.html
[g-state]: https://plugins.jetbrains.com/docs/intellij/persisting-state-of-components.html
[x-version]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/package.json#L1-L5
[x-editor-img]: https://raw.githubusercontent.com/t8y2/dbx/ca137aa7e50afaee5ac77ae99884bb5e2247589c/docs/screenshots/issue-9749-settings-keep-explicit-transaction.png
[x-format-img]: https://raw.githubusercontent.com/t8y2/dbx/ca137aa7e50afaee5ac77ae99884bb5e2247589c/.github/pr-assets/14995-settings-layout.png
[x-formatter]: https://dbxio.com/cn/docs/sql-formatter
[x-size-ui]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L12384-L12415
[x-sizes]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/stores/settingsStore.ts#L1752-L1758
[x-menu]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/grid/DataGridPagination.vue#L264-L328
[x-change]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/grid/DataGrid.vue#L5301-L5332
[x-patch]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/dataGrid/dataGridPageSizePreference.ts#L20-L38
[x-table-ui]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/grid/DataGrid.vue#L20528-L20547
[x-table]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/table/tableOpenPageLimit.ts#L6-L36
[x-read]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/composables/useSidebarDataOpenRuntime.ts#L399-L430
[x-unset]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/grid/DataGrid.vue#L5334-L5348
[x-cap]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/dataGrid/queryResultRowLimit.ts#L65-L83
[x-offset]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/dataGrid/queryResultRowLimit.ts#L40-L47
[x-share]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/settings/settingsTransfer.ts#L135-L165
[x-fields]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/settings/settingsTransfer.ts#L26-L59
[x-toolbar]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/layout/AppToolbar.vue#L1340-L1358
[x-key]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/editor/shortcutRegistry.ts#L617-L622
[x-mod]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/editor/shortcutDisplay.ts#L84-L90
[x-page]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/App.vue#L6460-L6517
[x-open]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/App.vue#L1744-L1752
[x-badge]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/App.vue#L6387-L6398
[x-layout]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L9645-L9677
[x-nav]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L4555-L4576
[x-index]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/settings/settingsSearch.ts#L1193-L1220
[x-results]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L9687-L9723
[x-target]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/settings/settingsSearch.ts#L168-L172
[x-highlight]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L4747-L4785
[x-keyboard]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L4788-L4812
[x-preview]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L9595-L9615
[x-font]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L9251-L9265
[x-footer]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L16385-L16404
[x-apply]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L3319-L3354
[x-discard]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L16518-L16534
[x-reset]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L3378-L3396
[x-reset-all]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L16491-L16505
[x-hover]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L10732-L10752
[x-palette]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/composables/useTheme.ts#L182-L202
[x-appearance]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/app/appAppearance.ts#L165-L173
[x-warning]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L12523-L12545
[x-validate]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L3180-L3203
[x-refresh]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L1746-L1768
[x-diff]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/settings/editorSettingsDraft.ts#L350-L370
[x-store]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/stores/settingsStore.ts#L3008-L3044
[x-queue]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/stores/settingsStore.ts#L3070-L3109
[x-rust]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/src-tauri/src/commands/app_settings.rs#L556-L584
[x-db]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/crates/dbx-core/src/persistence/storage.rs#L341-L346
[x-key-db]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/crates/dbx-core/src/persistence/storage.rs#L80-L84
[x-storage]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/crates/dbx-core/src/persistence/storage.rs#L6603-L6668
[x-window]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/composables/useWindowSettingsSync.ts#L8-L30
[x-timeout]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L9991-L10031
[x-scope]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/connection/ConnectionDialog.vue#L11596-L11623
[x-writeback]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/connection/ConnectionDialog.vue#L7456-L7488
[x-propagate]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/editor/EditorSettingsDialog.vue#L3238-L3285
[x-inherit]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/stores/connectionStore.ts#L8469-L8493
[x-idle]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/i18n/locales/zh-CN.ts#L2605-L2626
