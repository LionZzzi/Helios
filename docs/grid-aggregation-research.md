# DBeaver 和 DBX 的选区求和、平均值与分组聚合

**核对框选金额，用 DBX 底栏或 DBeaver「计算」。按地区汇总金额，用 DBeaver「分组」或在 DBX 写 `GROUP BY`。** 如果只想把框中的几笔按地区汇总，本次核查的两个桌面版都未找到直接入口。[DBeaver 分组][d-group]会重新查询数据库，[DBX 图表分组][x-chart]会把各地区画成不同系列。

调研日期为 2027-01-02。按 [Helios 的桌面客户端决策](adr/0001-independent-desktop-client.md)，对照 [DBeaver Community 26.3.1][d-rel] 和 [t8y2/dbx v0.6.86][x-rel]，聚焦 MySQL、PostgreSQL。核对了手册、上游截图和发布版源码，直接运行了两边的统计函数，并在隔离数据库里验证下文 SQL。没有启动两款桌面客户端做端到端测试。

## 从哪里操作

| 想得到的结果 | DBeaver | DBX |
| --- | --- | --- |
| 框选金额，马上看总和和均值 | 右侧 [Panels → 计算（Calc）][d-calc-img]，首次用 Add 加入 Sum、Average。改选后自动刷新 | 选中单元格，底栏 [Σ 默认显示求和][x-bar-img]。点开可看平均值，顶部选项能把它设为常显值 |
| 同时选金额和件数，各算一份 | 在计算面板打开[按列分组][d-local]，每个字段下各列出一套指标 | [全部选中值一起算][x-sum]。要分别核对，逐列选取 |
| 按地区看订单数、金额合计和平均金额 | 打开右侧 Panels → 分组，把地区列头[拖进面板][d-drag-img]，保留 `COUNT(*)`，[添加 `SUM(amount)` 和 `AVG(amount)`][d-func-img] | [图表的按列分组][x-chart-img]保留每笔明细。要每个地区一行，可运行下方 SQL |
| 只看哪些地区出现最多 | 在[分组面板][d-group]对地区计数排序，可只看重复组 | 查询结果的[字段统计][x-stat-img]列出样本里最常见的十个非空值、次数和占比 |
| 复制统计结果 | 计算面板右键[复制值或复制全部][d-copy]，分列时全部复制会带列名 | 展开[选区统计][x-pop-img]，点任意指标行[复制该项显示值][x-footer] |

## 同一批订单，为什么会得到 30、36 或 60

假设原查询返回四行，按下表顺序只加载了前三行。先选 `amount` 的前三格，再把选区向右扩一列。最后单独执行按地区分组的 SQL。

| 行 | 地区 region | 金额 amount | 件数 qty |
| --- | --- | ---: | ---: |
| 1 | 华东 | 10 | 1 |
| 2 | 华东 | NULL | 2 |
| 3 | 华南 | 20 | 3 |
| 4（尚未加载） | 华东 | 50 | 4 |

- **选中金额三格**得到 **30**，均值为 **15**。两款工具都跳过 NULL，按 `(10 + 20) / 2` 计算均值。[DBeaver 的 Count][d-count] 是 3，[DBX 的「单元格数」][x-sum]是 3，「数值计数」是 2。
- **合并六格**得到 **36**，均值为 **7.2**。其中有五个数字，件数也加进了金额。DBeaver [切到按列计算][d-local]后，金额为 30、均值 15，件数为 6、均值 2。这里没有按华东、华南拆行。
- **数据库按地区分组**时，若输入包含全部四行，华东的金额为 **60**，均值为 **30**。它有三笔订单、两笔有金额。华南的金额与均值均为 20。DBeaver 用[原结果的 SQL][d-parent]生成分组查询，选中哪几格不会自动变成过滤条件。

下例可直接在 MySQL 或 PostgreSQL 运行，无需建表。要先看明细，可以单独执行括号里的 `UNION ALL` 查询，末尾加 `ORDER BY qty` 固定行序。

```sql
SELECT region, COUNT(*) AS n_rows, COUNT(amount) AS n_amount,
       SUM(amount) AS total, AVG(amount) AS mean_amount
FROM (
  SELECT '华东' AS region, 10 AS amount, 1 AS qty
  UNION ALL SELECT '华东', NULL, 2
  UNION ALL SELECT '华南', 20, 3
  UNION ALL SELECT '华东', 50, 4
) AS src
GROUP BY region
ORDER BY region;
```

在 MySQL 8.4.13 和 PostgreSQL 18.7 上得到相同的数值。若在内层最后加 `ORDER BY qty LIMIT 3`，华东变成两笔、合计 10、均值 10。对完整四行在外层加 `HAVING COUNT(*) > 1`，只剩华东。只取第 2 行时，行数为 1，有金额的行数为 0，合计和均值都为 `NULL`。可对照 [MySQL 聚合函数][my-agg]和 [PostgreSQL 聚合函数][pg-agg]。

**客户端只取前三行和 SQL 写了 `LIMIT 3` 会有不同结果。** 前者控制[网格加载进度][d-fetch]，后者直接改变上例内层查询的结果。要让数据库只算手选的几笔，需要用能唯一定位这些记录的条件限定输入，例如订单主键。不要直接把网格行号当主键。

## DBeaver 的计算与分组

**计算面板跟随选区。** 在表或查询结果中拖选，也可配合 `Ctrl`、`Shift` 点选。[面板][d-calc]默认启用 Count 和 Count Distinct，可再添加空值数、求和、平均值、最小值、最大值、中位数、众数，共[九项][d-functions]。工具会[记住函数、顺序和分列开关][d-settings]。底部状态栏还可单独显示[选中行、列、格数][d-status]。

- [选区变化][d-refresh]时，面板直接遍历选中的坐标，从当前结果模型取值。合并时把所有值交给同一组函数，分列时按[字段分别收集][d-local]。每个函数单独累计[实际接受的值数][d-denom]，没有接受任何值就留空。
- [求和][d-sum]和[均值][d-avg]都尝试[把数字文本转为数字][d-num]，再用双精度浮点数累加。即使切换「数字/字符串聚合」，这两项仍会接受 `"10.00"`。开关会影响最小、最大等[比较类函数][d-max]。Count Distinct 用[原值集合][d-distinct]，普通 Java `null` 可占一种，另有[空值数][d-nulls]。

**[分组面板（Grouping）][d-group]重新查询数据库。** 该入口要求[方言支持 GROUP BY][d-support]。从表头的类型图标拖入一列或多列，按组合值分组。默认[统计行数][d-init]，可在「编辑分组列」里设置列和[聚合函数][d-dialog]，还可排序、只看重复组、查看行数占比，或在左上角[查看生成的 SQL][d-query-img]。

[拖入新列][d-drop]会触发重算。若方言支持子查询，[SQL 生成器][d-gen]会把不含顶层 CTE 的自定义查询包在 `FROM (…) src` 内。对直接浏览的表，生成器会尝试替换查询输出列并移除原排序。「只看重复」会追加 [`HAVING` 条件][d-having]。随后客户端[另发 SQL 并分批读取分组结果][d-execute]。复杂查询要核对生成的 SQL，特别是原有过滤条件和行数限制。未写回数据库的本地编辑也不会随选区传入。

## DBX 有三种统计入口

**底栏选区统计。** [数据表格手册][x-doc]概述了选择摘要。选中单格即可看到统计，拖动框选，`Shift` 扩展，`⌘ / Ctrl` [增减离散格][x-drag]，也可以[选一列或多列][x-col]、[全选][x-all]。开启[点击结果列名打开筛选][x-header]后，直接点列名会进入筛选。[点行号选行][x-row]会清除单元格选区。要对一行中的金额求和，可直接框选需要的格子。

- [底栏只常显一个指标][x-pref]，可跨表和重启保留。展开后有[九项][x-list]，包括求和、平均值、中位数、最小值、最大值、数值计数、数值去重、单元格数和行数。上游[截图][x-pop-img]中有八项，后来[增加了中位数][x-median]。[拖动中][x-when]用省略号代替待算值并禁用复制，松手再计算。
- [选区][x-pick]读取[显示行和可见列][x-source]，会反映[本地筛选和待提交的编辑][x-model]。整列覆盖当前网格已加载的可选行，包含滚出屏幕的部分。[离散格按坐标逐行收集][x-sparse]。实测选中 A1 的 1、C1 的 3、B3 的 NULL，得到 3 格、2 行、2 个数、合计 4、均值 2，空隙里的值没有混进来。
- 普通关系型网格接受[有限数字和能转成有限数字的非空文本][x-accept]，跳过空白、NULL、布尔值和普通文字。[可解析的十进制文本][x-exact]用整数系数和小数位数表示，对齐后相加。均值的计算精度取 `max(12, 最多小数位数 + 4)`，[舍入后去尾零][x-round]。如果驱动传入的数字已经丢失精度，统计时无法还原。

**查询结果 → 数据表 → 字段统计。** 可查单列填充率、NULL 数、非空原值去重、频次前十、数值极值或文本平均长度。[取样][x-stat]从已加载结果的首行开始，最多 10,000 行，宽表按约 50 万格缩减。实测 100 列、10,001 行取前 5,000 行。这里取[本地筛选和编辑前的值][x-stat-pr]，跳过隐藏、脱敏、截断或过大的列。这项取样限制仅适用于字段统计。用它能看到华东出现几次，无法同时得到华东的金额合计。

**查询结果 → 图表 → 按列分组。** 折线图和柱状图可[另选一列][x-chart-choice]拆成多个系列，[组数乘 Y 列数最多 24][x-groups]。实测同组同一 X 的 10 和 20 仍是[两个点][x-points]。要画合计 30，应先聚合再画图。核查发布版的网格、字段统计和图表后，未见类似 DBeaver Grouping 的分组键和聚合函数配置面板。

## 空值、去重和精度实测

用 Java 编译该版本的 [DBeaver 计数、求和及均值函数][d-agg-src]，按[面板的分母规则][d-denom]传入计数。用 Node 直接运行 DBX 的[选区逻辑][x-pick]、[统计函数][x-sum]和[格式化函数][x-format]。以下引号表示文本，NULL 在函数测试中传入 `null`。浮点值列出格式化前的结果，界面可能会舍入。

| 输入 | DBeaver 计算 | DBX 选区统计 |
| --- | --- | --- |
| `10, 10, NULL, NULL, "10.00"` | Count 5，原值去重 3。合计 30，均值 10 | 5 格，3 个数，数值去重 1。合计 30，均值 10 |
| `10, "10.00", 0, NULL, "", "abc", false` | 合计 20，均值 6.666666666666667，分母 3 | 同样是 3 个数，合计 20，均值 6.666666666667 |
| `NULL, "", "abc"` | 无数值，合计和均值留空 | 数值计数 0，合计 0，均值显示「—」 |
| 十进制 0.10 和 0.20 | 合计 `0.30000000000000004` | 合计 `0.3` |
| `"10000000000000001", "1"` | 合计 `10000000000000000` | 合计 `10000000000000002` |

最后一行用 `DECIMAL(20,0)` 在上述两个数据库复核，合计均为 `10000000000000002`。对账时要同时确认**范围、平均值分母和数字精度**。尤其是 DBX 的「求和 0」，要结合数值计数才能判断选区里有没有数字。

## 给 Helios 的建议

**交付进度**　[网格 P0 和 P1](dbx-grid-research.md#helios-的-p0-和-p1-交付计划)已实现选区统计。底栏给出跨列合计，点击查看各列明细。选区按当前页或选中时已加载的行计算，含暂存值。下文第二、三步是后续分组功能的建议。

Helios `8ee106a` 的[共用网格](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L55-L108)当时只保存一个选中坐标，点击行号可选整行。建议把[差距清单第 29 项](dbeaver-gap-checklist.md#L68)分三步交付。

1. **先做选区统计。** 表数据页和查询结果共用框选、扩选和离散选择。沿用[底栏](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L762-L802)，选中金额时显示 **Σ 30　均值 15　数值 2 / 3 格**。展开可看 NULL 数、去重、极值、中位数以及复制结果。跨列时默认分列，允许手动合并，避免金额混入件数。无数值时显示「—」。利用[原始文本和列类型](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/types.ts#L55-L70)保留十进制精度，默认不把文本列中的编号、邮编自动当成数字。
2. **再做仅对所选行的分组。** 用户选中前三行的金额，在「分组统计」中选地区作为分组列、金额作为计算列。按行号去重，每行只取一次地区和金额，允许地区列在选框外。明确显示「选中 3 行」，华东应为 2 笔、1 笔有金额、合计 10。切换到「已加载行」时另标范围。大选区从[结果缓存](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/queryResults.ts#L114-L130)分块读取，不能只算[已渲染的行](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/resultWindow.ts#L83-L111)。[待提交值](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src/components/DataGrid.vue#L175-L180)参与本地统计时明确提示。
3. **数据库分组单独执行。** 提供「按原查询分组」并预览 SQL。表数据页保留筛选，去掉界面分页。查询结果保留执行时的 SQL、参数和显式 `LIMIT`，可参考[现有总行数查询](https://github.com/LionZzzi/Helios/blob/8ee106acf11e77979697c47be925844bf03434a9/src-tauri/src/db/editor/results.rs#L405-L428)。标明会重查数据库、可取消，无法可靠改写时让用户查看并编辑 SQL。验收时，同一组数据从选中三行切到完整四行，华东合计应从 10 变成 60。

[d-agg-src]: https://github.com/dbeaver/dbeaver/tree/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate
[d-avg]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionAvg.java#L22-L48
[d-calc]: https://dbeaver.com/docs/dbeaver/Calc-Panel/
[d-calc-img]: https://dbeaver.com/docs/dbeaver/images/ug/Aggregate-panel.png
[d-copy]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/aggregate/AggregateColumnsPanel.java#L471-L515
[d-count]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionCount.java#L22-L35
[d-denom]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/aggregate/AggregateColumnsPanel.java#L287-L319
[d-dialog]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/grouping/GroupingConfigDialog.java#L293-L336
[d-distinct]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionCountDistinct.java#L25-L43
[d-drag-img]: https://dbeaver.com/docs/dbeaver/images/ug/Grouping-drag-n-drop.png
[d-drop]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/grouping/GroupingResultsDecorator.java#L194-L213
[d-execute]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/grouping/GroupingDataContainer.java#L109-L162
[d-fetch]: https://dbeaver.com/docs/dbeaver/Navigation/
[d-func-img]: https://dbeaver.com/docs/dbeaver/images/ug/Grouping-new-function.png
[d-functions]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/plugin.xml#L89-L99
[d-gen]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/SQLGroupingQueryGenerator.java#L105-L164
[d-group]: https://dbeaver.com/docs/dbeaver/Grouping-Panel/
[d-having]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/SQLGroupingQueryGenerator.java#L166-L185
[d-init]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/grouping/GroupingResultsContainer.java#L75-L89
[d-local]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/aggregate/AggregateColumnsPanel.java#L223-L264
[d-max]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionMax.java#L22-L41
[d-nulls]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionCountNulls.java#L21-L35
[d-num]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionNumeric.java#L24-L56
[d-parent]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/grouping/GroupingResultsContainer.java#L211-L247
[d-query-img]: https://dbeaver.com/docs/dbeaver/images/ug/Query-in-the-grouping-panel.png
[d-refresh]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/aggregate/AggregateColumnsPanel.java#L98-L106
[d-rel]: https://github.com/dbeaver/dbeaver/releases/tag/26.3.1
[d-settings]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/panel/aggregate/AggregateColumnsPanel.java#L131-L183
[d-status]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/ResultSetStatListener.java#L80-L91
[d-sum]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/data/aggregate/FunctionSum.java#L22-L45
[d-support]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.data/src/org/jkiss/dbeaver/ui/controls/resultset/ResultSetContextImpl.java#L60-L67
[my-agg]: https://dev.mysql.com/doc/refman/8.4/en/aggregate-functions.html
[pg-agg]: https://www.postgresql.org/docs/18/functions-aggregate.html
[x-accept]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/gridSelection.ts#L127-L147
[x-all]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L13754-L13765
[x-bar-img]: https://github.com/user-attachments/assets/4734a7d2-d3c2-4427-b7a4-8fb95607b6f7
[x-chart]: https://github.com/t8y2/dbx/pull/16347
[x-chart-choice]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/chart/QueryChart.vue#L117-L130
[x-chart-img]: https://raw.githubusercontent.com/ThugKd/dbx/ba783c92d7a61b688b0d40ddf70f9663b0e9982c/grouped-bars.png
[x-col]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L236-L273
[x-doc]: https://dbxio.com/cn/docs/data-grid
[x-drag]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L668-L701
[x-exact]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/gridSelection.ts#L154-L191
[x-footer]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridPagination.vue#L181-L234
[x-format]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/gridSelection.ts#L287-L306
[x-groups]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/chartData.ts#L117-L166
[x-header]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L3910-L3920
[x-list]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGridPagination.vue#L123-L145
[x-median]: https://github.com/t8y2/dbx/pull/16186
[x-model]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L6980-L7034
[x-pick]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L94-L115
[x-points]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/chartData.ts#L255-L267
[x-pop-img]: https://github.com/user-attachments/assets/243abcd9-8977-498a-9e45-e1e6ba163385
[x-pref]: https://github.com/t8y2/dbx/pull/13951
[x-rel]: https://github.com/t8y2/dbx/releases/tag/v0.6.86
[x-round]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/gridSelection.ts#L207-L228
[x-row]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L523-L546
[x-source]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L7503-L7510
[x-sparse]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/composables/useDataGridSelection.ts#L809-L834
[x-stat]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/resultColumnStatistics.ts#L7-L68
[x-stat-img]: https://raw.githubusercontent.com/ThugKd/dbx/437c94b62389ad73ac88a8e7888762a549f365ce/final-region.png
[x-stat-pr]: https://github.com/t8y2/dbx/pull/16927
[x-sum]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/lib/dataGrid/gridSelection.ts#L231-L270
[x-when]: https://github.com/t8y2/dbx/blob/9969a1d3c8dc77cd998a944e8b902832c2fd2c60/apps/desktop/src/components/grid/DataGrid.vue#L8093-L8129
