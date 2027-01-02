# DBX 的列拖动、行列多选和列头操作

**拖列头时，落点决定操作。** 拖到表格里[只移动这一列][drag]。拖到 SQL 编辑器、WHERE 或 ORDER BY，可以[一次插入多个已选列名][field-drag]。

**比较几条记录时，先选行号，再在选中行的单元格上右键「隐藏相同数值列」。** DBX 会[比较选中记录][compare]，隐藏值都相同的字段。再按 `Tab` [转置][transpose-pr]，就能把几笔订单并排核对。

2027-01-02 调研。按 [Helios 的桌面客户端定位](adr/0001-independent-desktop-client.md)，DBX 指 [t8y2/dbx v0.6.86][release]，与本机安装版本一致。以下聚焦 MySQL、PostgreSQL 的表数据页和查询结果页，主线新增功能单列。依据[中文手册][manual]、上游截图、固定版本源码及本地测试。没有启动 DBX 客户端或连接业务数据库。

## 先看三种操作

| 目标 | 操作 | 效果 |
| --- | --- | --- |
| 把金额和订单号放到一起 | 拖金额列头到订单号旁边，靠近网格左右边缘会[自动滚动][header-drag] | [预览插入位置][drag-pr]，松手后只改显示顺序。选中多列也只移被拖的那一列 |
| 用两列拼查询 | 按住 `⌘` 依次点金额、地区，再从其中一列拖到 SQL 编辑器 | [按选择顺序插入列名][field-drag]。若改用右键「复制选中列名」，则按[表格显示顺序][copy]输出 |
| 对比订单 2 和 6 | 点第 2 行行号，按住 `⌘` 点第 6 行行号。在任一选中行的数据格上右键，隐藏相同值列 | [逐列比较这两行][matches]。例如地区、状态相同，订单号、金额不同，就留下订单号和金额。右键列头会切换选区 |

macOS 下用 `⌘`，Windows 或 Linux 用 `Ctrl`。上游演示可直接看[拖动列头][drag-img]、[拖行号多选][rows-img]、[字段筛选面板][fields-img]、[列头右键菜单][tools-img]和[本地值筛选][filter-img]。截图来自不同时间的合并记录，其中右键菜单图开启了「将字段表头工具移至右键菜单」。

## 拖到哪里，是否保存

| 落点 | 选中多列时的行为 | 是否执行 SQL |
| --- | --- | --- |
| 网格内部 | [仅移动源列][move]，隐藏列仍留在布局里。拖动预览时相邻列让位 | 只改本地布局 |
| 查询的 SQL 编辑器 | 被拖列属于已选列时带上整组，否则只带这一列。按[编辑器设置][editor]分隔，[默认用逗号][comma] | 插入编辑区，等待用户执行 |
| 表数据页的 [WHERE 或 ORDER BY 输入框][where-input] | 在[光标处插入或替换选中的文字][condition]，多列用逗号连接，[按数据库方言引用名称][quote] | 只生成[条件草稿][where-img]。[拖入 WHERE][where-pr] 后仍要补运算符和值 |
| 编辑器和网格以外 | [无效落点、窗口失焦或指针取消][drop]会结束拖动 | 不重排，不插入 |

例如列顺序是 `id, region, amount, status`，先点 `amount` 再按住 `⌘` 点 `region`。在默认分隔符下，拖到 SQL 编辑器得到 `amount,region`，右键复制选中列名并选逗号、不加引号，得到 `region,amount`。如果把 `amount` 拖到表格最左侧，新顺序为 `amount, id, region, status`，原来两个字段仍选中。DBX 会[按字段重新定位选区][remap]。若原来框的是连续的两列单元格，重排将两列拆开，DBX 会清空该矩形，避免把中间插进来的字段算进去。

**表数据页默认临时调整。** [默认设置][default]关闭「拖动表头后确认保存」。拖完要长期保留，可到「字段筛选」点[保存列顺序][save-popup]。打开开关后，每次从表头拖动会先询问。从「字段筛选」列表拖动排序手柄时，表数据页会[弹窗确认][order-confirm]。列表有搜索词时需要先清空搜索才能拖动。[保存与确认逻辑][save]会重新核对表和列是否发生变化。

**查询结果页直接记住布局。** 布局依据[连接、库、模式、来源、查询和列信息][scope]区分。没有绑定表名的简单查询只改顶层 WHERE 条件值时，可沿用旧布局。换列或改排序表达式可能得到另一份布局。同名列用[来源列名或结果名加出现次序][keys]区分。表数据另有[按表共享的本地顺序][storage]，数据库已有列的相对顺序改变时，旧顺序会失效。

**保存列顺序不会改数据库表结构。** 这里说的是数据网格。[表结构编辑器][structure]则会[按引擎能力][physical]处理调序。例如 [MySQL 支持物理调序，PostgreSQL 使用本地顺序][mysql-pg]。

## 行、列和单元格怎么选

| 起点 | 单击或拖动 | Shift | ⌘ / Ctrl |
| --- | --- | --- | --- |
| [行号][row-select] | 单击选一行，沿行号拖动选连续多行，靠近边缘[自动滚动][scroll] | 从起始行选到目标行，再点近处可缩回 | 点一行切换选中状态。按住拖动时，[从未选中的行开始就追加一段，从选中的行开始就移除一段][row-range] |
| [列名][col-select] | [单击选整列][filter-click]，横拖改变顺序 | 从上次点击列扩一段，和已有列选择合并 | 逐列添加或取消，可选不相邻列 |
| [数据格][cell-select] | 单击聚焦，拖选矩形 | 从起点扩选到目标格 | 逐格添加或取消 |

- **行列选择会互相切换。** 选完行再点列头，会清除行选择。要取第 2 至 4 行的金额和件数，直接框这六格。点网格[左上角][corner]或按 [⌘A / Ctrl+A][all]会选中当前网格的数据格。空结果也可以多选列名，此时单元格数为零。
- **右键命中位置影响后续操作。** 在[已选行号][row-menu]或[选中行的单元格][cell-menu]上右键保留多行。同样，[右键已选列头][col-menu]保留多列，右键组外列头改为选中该列。即便一个矩形覆盖所有行，[它也不等于显式多选列头][explicit]。
- **多行复制与比较。** 普通复制按[显示顺序和可见列][extract]取数据，可[导出所选行][row-export]或[生成截图][snapshot]。选多行后用[默认快捷键 Tab][tab]转置，也可[双击行号][row-numbers]切换视图，[仅选中模式][transpose]只看这些记录，「高亮选中」保留其他记录。只点行号不会出现[选区求和](grid-aggregation-research.md)，核对金额应选数值格。
- **可编辑时还有行级操作。** [克隆为新行、回滚行修改、标记删除和恢复][row-actions]都受可编辑性限制。删除已有记录先[记入待保存变更][pending]。**注意 [Delete 和 Backspace 的行为][delete]。** 选整行时会请求删行，选列或单元格时会尝试把可写格设为 NULL。
- **刷新后的选择有边界。** 网格[替换结果时先清选区][refresh]。有快照时才会恢复，优先[按主键识别行][capture]，缺少可用主键时校验列结构并尝试[按整行内容匹配][restore]。不要假定多选能跨页累积。

## 列头有哪些实用功能

| 入口 | 可以做什么 | 作用范围与限制 |
| --- | --- | --- |
| [悬停列头][tip] | 查看类型、来源、注释、索引等，复制列名或注释 | 取决于驱动返回的元数据。列头有格式化、筛选和高亮状态标识 |
| [列边缘与列宽设置][width] | 拖边缘改宽，双击自适应，批量设为指定像素，清除记忆宽度 | 批量可选「匹配的可见列」或「选中列」。[手动宽度按列保存][width-store] |
| [字段筛选][fields] | 按[名称、来源名或注释搜索][search]，切换显隐、反选、只显示匹配项、显示全部 | 弹层的[「显示选中」][only]取当前搜索匹配的字段。另有[定位列][jump]，可显示隐藏列并高亮 |
| [右键隐藏][hide] | 隐藏当前列、批量隐藏选中列、隐藏相同数值列 | 至少留一列。相同值比较也适用于文本。视图选项可[自动隐藏][nulls]全 NULL 或仅含 NULL 和空串的列，0、false 和空格保留 |
| [右键冻结][freeze-menu] | 「冻结到此列」固定左侧连续列，「冻结选中列」可把不相邻的列移到左侧 | 可追加冻结。多选时「冻结当前列」也会处理选中组。[局部解冻][freeze]把解除的列移至末尾，全部解冻有快照时恢复原序 |
| [排序按钮][sort-button] | 选择升序、降序或清除，Shift 点按钮快速切换方向 | [本地排序和数据库排序][sort]分开。后者重新查询，查询结果须能[可靠改写来源 SQL][sort-result] |
| [列头下拉][tools] | 本地值筛选可搜索、多选、按频数看值、找重复或唯一值 | 本地只处理已加载数据。表数据页满足条件时可[查数据库候选值][server]并用 WHERE 重查。查询结果页可选[点列名直接打开本地筛选][filter-pr] |
| [格式化][format]和[高亮][highlight] | 数字、日期、JSON 路径、掩码、枚举显示等。可多列高亮重复值或 NULL | 格式化针对命中列，依赖来源信息，只改显示。重复值按[每列分别统计][duplicate]，排除 NULL |
| [右键复制与详情][col-copy] | 列名、注释、元数据、列详情。多列可选[逗号、换行、制表符、引号][name-format]等 | 「[全部列名][all-names]」包含手动隐藏列，排除内部辅助列。多列元数据按显示顺序输出。普通 `⌘C` 复制的是数据 |
| [导出选中列][col-export] | CSV、XLSX、JSON、Markdown、HTML、SQL、TXT，可按条件生成 UPDATE 脚本 | 需要明确的列目标。所选列也可[生成截图][snapshot] |
| [复制列定义 SQL][ddl] | 可复制列的 ALTER SQL，符合条件的查询结果还可复制 ADD 片段 | 依赖可识别的来源列。这一步只复制文本。发布版的[网格删除列开关][drop-off]处于[关闭状态][drop-guard] |
| [批量修改所选][bulk] | 填相同值，生成空串、NULL、时间、UUID、雪花 ID、递增 ID，或[从指定列开始粘贴新行][paste] | 只处理[选区中的可写单元格][write]，通常形成待保存修改。整列选择对应当前网格中的可选行 |

**找不到列头工具时**，先看「设置 → 数据」。默认[收起字段表头工具][defaults]，格式化和本地筛选放在下拉菜单里。也可以把排序、格式化和按值筛选[移入右键菜单][tools-pr]。

**冻结方向有一处出入。** [手册][manual]提到左右冻结，核查版本的网格按[左侧可见列数量][left]固定，没找到独立的右侧固定入口。

**有一类批量修改会直接写库。** MySQL 表数据页在[单个可写源列、没有待保存修改等条件][conditional]下，可选择「修改条件匹配的全部行」。必须提供 WHERE，可预查匹配数量，[确认 SQL 后执行][update]。影响范围可能超过当前页，和默认的「仅修改所选单元格」分开。

## 主线比 0.6.86 多了什么

截至调研时的 [`fd4d837` 快照][main]，以下功能已在主线源码中出现，未计入上面的发布版清单。

- **拖动填充递增 ID。** 可编辑数值列的连续选区以末格整数为起点，从[右下角手柄][handle]向下拖，下一行从原值加一开始。若范围内有只读行或快速录入草稿，[整段取消][increment]。发布版已有菜单生成递增 ID。
- **列头快捷筛选。** 表数据页可从列头右键[新增条件][add-rule]，预填列名、聚焦值输入框。部分查询结果能从[本地筛选生成 SQL 草稿][draft]。
- **数据质量报告。** 符合条件的表数据页也可从[右键菜单打开报告][report]。发布版的[字段统计][stats]入口在查询结果工具栏。

## 对 Helios 的建议

Helios `8ee106a` 已有[列宽调整](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L369-L378)和[单格、单行复制](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L379-L395)。当时表数据页[点列头会排序](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L247-L259)，网格只保存[一个行列坐标](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L73-L108)。建议按以下顺序推进。

1. **先统一行、列和单元格选择。** 将排序留给独立按钮，列名负责选择，边缘负责列宽。复制、导出和[选区统计](grid-aggregation-research.md)共用一份选区。先验收拖选 2 至 4 行、追加第 6 行、扣除 3 至 4 行，最后只复制 2 和 6。
2. **接着做列重排和记录对比。** 单独保存显示顺序，用原始列索引取值。选中金额后把它拖到最前，复制、求和、编辑仍指向金额。加上冻结、隐藏相同值列、显示全部和重置顺序，就能处理宽表对比。
3. **再加列级工具。** 优先做复制选中列名、拖入 SQL、按值筛选、格式化和重复值高亮。界面上分清「筛选已加载行」与「查询数据库」。批量写入另列范围、影响行数和预览，避免把选区扩大到数据库匹配行。

可参考 DBX 对鼠标轻微抖动的处理。[列头按钮、输入框和调宽手柄][buttons]不启动调序，列头横向或纵向移动[超过 5 像素][drop]才开始拖动。[行号和数据格][threshold]的拖动距离阈值为 12 像素。切换窗口时[结束拖选，保留最后一个有效范围][blur]，避免回到窗口后鼠标仍在扩选。

## Helios 的 P0 和 P1 交付计划

两个阶段共用一套行列坐标。选区记录当前页或缓存中的行位置、结果返回时的列序号。列布局负责决定显示哪些字段以及显示顺序。这样两个同名列可以独立移动、复制和统计。实际操作见 [README](../README.md#选区统计与列布局)。

| 优先级 | 交付内容 | 验收场景 |
| --- | --- | --- |
| P0 | 行列多选、矩形框选、键盘扩选、区域复制 | 拖选 2 至 4 行，追加 6，移除 3 至 4 后只复制 2 和 6。带列名复制与屏幕顺序一致 |
| P0 | 列拖动、排序按钮、选区统计 | 拖动金额列后，求和、复制、编辑仍对应原字段。选中已加载的 1,000 行，再加载一批，原统计保持不变 |
| P1 | 列头菜单、冻结、隐藏、列布局记忆 | 冻结两列，隐藏第三列，重开后保留布局。另一条 SQL 即使列名相同也独立保存。可一键重置 |
| P1 | 多行差异对比、隐藏相同值列 | 并排核对不相邻记录，切换差异字段与全部可见字段。关闭窗口保留选区，隐藏相同值列不改变行数 |

[网格交互测试](../tests/grid-interactions.spec.ts)覆盖表数据和查询结果，[分批读取测试](../tests/query-results.spec.ts)核对本地缓存和统计范围。本次保留原有的整行粘贴、结果导出和数据写入流程。按值筛选已加载行、多列排序、格式化、拖入 SQL 和批量编辑留作后续工作。

## DBX 验证范围

在发布版和主线快照上，分别用 Vitest 运行 22 个上游测试文件，每版 236 项通过，涵盖[列拖动][test-drag]、[选区][test-select]、[列布局保存][test-storage]、[右键菜单][test-menu]和[向编辑器插入引用][test-drop]等。另用 Vue 和模拟 DOM 对两版各跑 10 个场景，覆盖行号拖选增减、Shift 缩回、空结果选列、重排后选区、临时与保存布局、冻结与解冻、简单 WHERE 变化、相同值和空值判断、方言引用及不同拖放落点。菜单显隐及数据库操作依据源码核对，没有执行写入。

[add-rule]: https://github.com/t8y2/dbx/blob/fd4d8374b065c2954545968728d469631a312ac1/apps/desktop/src/components/grid/DataGrid.vue#L9620-L9651
[all]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L13754-L13765
[all-names]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnNameCopy.ts#L44-L64
[blur]: https://github.com/t8y2/dbx/pull/6596
[bulk]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L12857-L12924
[buttons]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnLayout.ts#L750-L775
[capture]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridSelectionPersistence.ts#L94-L113
[cell-menu]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L15042-L15059
[cell-select]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L675-L701
[col-copy]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L14883-L14961
[col-export]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L17139-L17170
[col-menu]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L14868-L14877
[col-select]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L236-L273
[comma]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/stores/settingsStore.ts#L1882
[compare]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L3789-L3805
[condition]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridConditionEditor.vue#L666-L681
[conditional]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L12541-L12585
[copy]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L14883-L14915
[corner]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L18453-L18464
[ddl]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L14969-L15036
[default]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/stores/settingsStore.ts#L1812-L1816
[defaults]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/stores/settingsStore.ts#L1767-L1769
[delete]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L13641-L13659
[draft]: https://github.com/t8y2/dbx/blob/fd4d8374b065c2954545968728d469631a312ac1/apps/desktop/src/components/grid/DataGrid.vue#L9548-L9582
[drag]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnLayout.ts#L903-L928
[drag-img]: https://github.com/user-attachments/assets/3bfb681a-ebee-4a6e-a850-9acb024f3c7e
[drag-pr]: https://github.com/t8y2/dbx/pull/6077
[drop]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnLayout.ts#L960-L1017
[drop-guard]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridDropColumn.ts#L33-L35
[drop-off]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L6602-L6609
[duplicate]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnHighlight.ts#L104-L139
[editor]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/editor/useQueryEditorTableDrop.ts#L49-L68
[explicit]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L722-L731
[extract]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridExtractor.ts#L255-L268
[field-drag]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L3807-L3857
[fields]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridColumnLayoutPopover.vue#L350-L401
[fields-img]: https://github.com/user-attachments/assets/b3316459-bd52-4c2b-bdea-91b27899b0af
[filter-click]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L3910-L3920
[filter-img]: https://raw.githubusercontent.com/ThugKd/dbx/af1882e42947b1466c67af4a89fb2f6689ef4d0e/17869-zh-filter.png
[filter-pr]: https://github.com/t8y2/dbx/pull/17899
[format]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/columnFormatter.ts#L125-L154
[freeze]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnLayout.ts#L378-L455
[freeze-menu]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L17363-L17389
[handle]: https://github.com/t8y2/dbx/blob/fd4d8374b065c2954545968728d469631a312ac1/apps/desktop/src/components/grid/DataGrid.vue#L20009-L20011
[header-drag]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnLayout.ts#L847-L875
[hide]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridContextMenu.ts#L243-L270
[highlight]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L16829-L16872
[increment]: https://github.com/t8y2/dbx/blob/fd4d8374b065c2954545968728d469631a312ac1/apps/desktop/src/components/grid/DataGrid.vue#L13017-L13112
[jump]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L3431-L3461
[keys]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnOrder.ts#L1-L32
[left]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnLayout.ts#L157-L163
[main]: https://github.com/t8y2/dbx/tree/fd4d8374b065c2954545968728d469631a312ac1
[manual]: https://dbxio.com/cn/docs/data-grid
[matches]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnVisibility.ts#L213-L237
[move]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnOrder.ts#L35-L58
[mysql-pg]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/table/tableStructureCapabilities.ts#L72-L146
[name-format]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnNameCopy.ts#L6-L28
[nulls]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnVisibility.ts#L143-L186
[only]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridColumnLayoutPopover.vue#L472-L480
[order-confirm]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L20155-L20164
[paste]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L17260-L17275
[pending]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridEditor.ts#L1904-L1984
[physical]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/table/tableStructureCapabilities.ts#L484-L492
[quote]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/editor/queryEditorTableDrop.ts#L329-L348
[refresh]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L14837-L14861
[release]: https://github.com/t8y2/dbx/releases/tag/v0.6.86
[remap]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L275-L316
[report]: https://github.com/t8y2/dbx/blob/fd4d8374b065c2954545968728d469631a312ac1/apps/desktop/src/components/grid/DataGrid.vue#L18080-L18083
[restore]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridSelectionPersistence.ts#L168-L210
[row-actions]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L17488-L17542
[row-export]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L17108-L17137
[row-menu]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L15232-L15241
[row-numbers]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L19248-L19255
[row-range]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L421-L447
[row-select]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L505-L548
[rows-img]: https://github.com/user-attachments/assets/f1f5ef7f-bfbb-44c5-ac4b-ca826406eeb9
[save]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L3649-L3695
[save-popup]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridColumnLayoutPopover.vue#L449-L469
[scope]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnLayoutStorage.ts#L78-L103
[scroll]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L575-L613
[search]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnLookup.ts#L57-L82
[server]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridColumnFilters.ts#L328-L425
[snapshot]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L17610-L17634
[sort]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridContextMenu.ts#L413-L427
[sort-button]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L18528-L18558
[sort-result]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridActions.ts#L856-L1007
[stats]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L5878-L5881
[storage]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnLayoutStorage.ts#L174-L204
[structure]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/structure/TableStructureEditor.vue#L5673-L5717
[tab]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/editor/shortcutRegistry.ts#L923-L927
[test-drag]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/packages/app-tests/dataGridColumnHeaderInteraction.test.ts
[test-drop]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/packages/app-tests/queryEditorTableDrop.test.ts
[test-menu]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/packages/app-tests/dataGridContextMenu.test.ts
[test-select]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/packages/app-tests/dataGridSelection.test.ts
[test-storage]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/__tests__/dataGrid/dataGridColumnLayoutStorage.spec.ts#L1-L40
[threshold]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L32-L40
[tip]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridColumnHeader.vue#L103-L162
[tools]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridColumnFilterPopover.vue#L69-L157
[tools-img]: https://raw.githubusercontent.com/ThugKd/dbx/1b4e18957af6abbd3deae41ed3f1e2cbeab70bc6/7271-column-header-context.png
[tools-pr]: https://github.com/t8y2/dbx/pull/17664
[transpose]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L14204-L14244
[transpose-pr]: https://github.com/t8y2/dbx/pull/11514
[update]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L12598-L12691
[where-img]: https://raw.githubusercontent.com/ThugKd/dbx/990d2acdbf521a3adcf62c84d13728611f77c817/4055-where-column-draft.png
[where-input]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridQueryControls.vue#L115-L131
[where-pr]: https://github.com/t8y2/dbx/pull/17670
[width]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridColumnLayoutPopover.vue#L427-L448
[width-store]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/dataGridColumnWidthState.ts#L266-L327
[write]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L12374-L12415
