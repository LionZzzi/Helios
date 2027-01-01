# ER 图的功能与界面实现调研

调研日期为 2027-01-01。按 [Helios 的桌面客户端决策](adr/0001-independent-desktop-client.md)，DBX 指 [t8y2/dbx，提交 ca137aa][x-version]。对照 [Navicat 18 macOS 桌面版][nav]、[DBeaver Community 26.3.1][db-rel] 和 [DataGrip 2026.3][dg]。核对了四家的官方手册与截图，并追踪 DBeaver、DBX 的公开源码。没有运行四款客户端做实机对测。Navicat 和 DataGrip 的实现说明限于官方披露的行为、插件和文件格式。

**以「从订单表找出该怎么连客户表」为例。** 从表打开时，先看它引用谁、谁引用它。点一条线，同时高亮两端的字段，核对约束名、列对和基数，再复制这条关系的 JOIN。整库浏览和手动补充关系沿用同一张图。[已有血缘图](../GLOSSARY.md#血缘分析)解释字段的来源和计算过程，ER 图依据数据库结构解释哪些列可以关联。

## 四种入口和读图方式

| 产品与官方截图 | 从哪里打开 | 对 Helios 最有用的交互 |
| --- | --- | --- |
| [Navicat][nav-img] | [对象窗格切换为 ER 图表][nav] | 保留库或模式上下文，双击表直接进入表设计器。刷新和重新生成布局分开 |
| [DBeaver][db-img] | [表、视图或模式的 Diagram 页][db] | [选列高亮相关键和连线，选线反查两端的表和键列][db-use] |
| [DataGrip][dg-find] | [数据库资源管理器 → 图表 → 显示图表][dg] | 按名称定位，回车选中。可从对象树拖表进图，[列注释按需显示][dg-comments] |
| [DBX][x-img] | [从对象树进入关系图][x-doc] | 在[工具栏][x-toolbar]切换关联表与全部表，搜索、看数量、复制 JOIN 和导出 |

## Navicat　看图时保留表操作入口

[主窗口截图][nav-img]中，表名在蓝色标题栏，主键有钥匙图标，列名旁以浅色显示类型。折线旁标外键名，右下角概览图用矩形框出当前视区，底部工具栏留下大部分空间给画布。[手册][nav]把空格临时平移、缩放、只排列所选表、全屏预览和 PNG 导出放在同一个对象视图里。

**编辑动作要单独识别。** [新建关系][nav]要求先选工具，再把子表字段拖到父表。关系线的菜单提供设计或删除外键。图表文件保存在连接设置位置，扩展名为 [`.nmodel`][nav-file]。另一个[模型图表编辑器][nav-model]有模型属性和 Crow’s Foot、IDEF1X、UML 等表示法，不能据此认定对象窗格也有全部建模选项。

## DBeaver　选中一条关系就能核对两端

[官方截图][db-img]将画布、右侧工具和表清单、底部工具栏分开。主键单列在表名下方，类型和可空性靠右。可以对全图或单表切换[全部字段、主外键、仅主键、仅表名][db-use]。图上支持搜索表列、保留布局和打开[概览图][db]。[自定义图][db-custom]能拖入其他连接的现有表、写注释和建立虚拟外键，操作只影响图。真正改结构的[编辑模式][db-edit]需 Enterprise 或 Ultimate，可先审阅 SQL。

- **取数与恢复。** [单表加载器][db-fetch]先收集本表和外键目标，再加入引用本表的对象。[嵌入式编辑器][db-save]重读元数据后恢复保存的图，缺少已保存状态才请求自动布局。
- **渲染与选择。** 编辑器使用 [Eclipse GEF 和 Draw2D][db-editor]，[表卡][db-card]把主键和其他列分组。[自动排列][db-layout]计算表的位置，[连线路由][db-route]决定路径，[关系选择逻辑][db-edge]另行管理高亮。默认走最短路径，[正交连线][db-use]有版本限制，不能把所有官网截图都当作社区版默认效果。

## DataGrip　搜索定位和字段显隐互不干扰

[图表插件][dg]随 DataGrip 捆绑。可按数据源、模式或表生成图。按 `Ctrl+F` 后，[查找窗口][dg-find]浮在图上，输入 `fi` 可看到 `film`、`film_actor`、`film_category` 等候选，选中对象在原图中描边。图很密时还可按住 `Alt` 局部放大。[图表设置][dg-controls]分别控制主键列、非主键列、添加对象后是否重排、布局后是否适应窗口。

[注释示例][dg-comments]把备注放在字段名和类型之间，用较淡的颜色显示。图可以[保存为内部 UML 文件或 PNG，也可复制为 Mermaid 等格式][dg]。[外键元数据][dg-fk]还服务于 JOIN 补全和数据导航。[虚拟外键][dg-virtual]可从 JOIN 保存或按规则配置，存入数据源对应的外部 XML 文件。

## DBX　从紧凑表卡到关系详情

[官方截图][x-img]中，连接、库、搜索和两种图表模式位于顶部，后面紧跟表数和关系数。表头显示字段总数，行内左侧标键、右侧放类型。截图和当前代码有差异，折叠规则以[使用文档][x-doc]为准。超过十列的表默认展示前十列，展开不改变关系或结构导出。指定表模式可追加表，保留既有布局，支持撤销和重开恢复。

- **范围与搜索。** [加载分支][x-load]区分聚焦和全图。[聚焦加载器][x-expand]沿出向外键逐层查找，按模式与表名去重。与 DBeaver 双向查找的差别是，从客户表出发，单靠这段遍历找不到只引用客户的订单表。DBX [搜索条件][x-filter]覆盖模式、表、列、类型和外键，并按[筛选后可见的表重建关系][x-search]。
- **画布与布局。** [大对话框][x-scope]中，[表结构图][x-flow]用 Vue Flow、自定义[表卡][x-card]和小地图，工程 ER 图用 SVG 线连接矩形实体、椭圆属性和菱形关系。表结构图先[恢复位置][x-restore]，没有可用位置时把[互相连通的表放在一起][x-ltr]做[初始排列][x-start]。点击[自动布局][x-arrange]会调用 [ELK 分层布局][x-elk]重新排布可见内容。
- **关系线与操作。** [路径计算][x-edge]单独处理自引用，比较已有折点与实时避障路径。[线条组件][x-hit]在细线上叠加 28 像素宽的透明交互区，两端标基数。[点线][x-click]打开[右侧详情][x-side]，用[文字区分数据库外键、自定义关系与推断关系][x-kind]。工具栏能按[筛选后的关系][x-sql]生成 [JOIN][x-join]，也能[导出 SVG、PNG、JSON、DBML 和 Mermaid][x-export]。

## Helios 的设计取舍与验收示例

从[对象树](../src/components/Sidebar.vue)打开[Helios 的 ER 图](../src/components/ErDiagram.vue)时，图会显示在数据库工作区的[独立标签页](../src/components/WorkspaceTabs.vue)，与 SQL 查询、表数据和表结构共用连接树。它与血缘分析共用[平移、指针缩放和键盘操作](../src/lineage/viewport.ts)及[小地图](../src/components/OverviewMap.vue)。[画布](../src/components/ErCanvas.vue)用 HTML 按钮呈现表和字段，在底层 SVG 绘制有透明点击区的折线。表卡移动时按当前坐标重新计算端点。未新增第三方图形依赖。

![Helios 示例，选择订单与客户的关联](screenshots/helios-er.png)

1. **先定位，再缩小范围。** 从表看双向一层，从库或模式可展开全部表。查找表名或字段名会定位并高亮，未显示的表会加入画布。「聚焦关联表」缩小范围。刷新保留手动位置，「自动布局」重新排列，「适应画布」只调整视野。参考 [DataGrip 的定位][dg-find]、[DBeaver 的加载顺序][db-save]和 [Navicat 的工具栏][nav]。
2. **一条约束计为一条关系。** 字段视图按每对列连线，仅表名视图将同一约束合并为一条线。在同一连接和库内，按模式、表和约束区分关系。若订单用 `(tenant_id, customer_id)` 引用客户的 `(tenant_id, id)`，点线须同时高亮两对字段，复制的 JOIN 也须包含两个等式。若账单地址和收货地址各有一条外键，两条线应能分别选择。MySQL 按[约束内序号][my-fk]配对并读取[更新与删除规则][my-rule]。PostgreSQL 用 [`conkey` 与 `confkey`][pg-fk]的同一下标配对，约束名本身不保证唯一。
3. **用完整键判断基数。** 例如明细表的主键是 `(order_id, line_no)`，仅 `order_id` 引用订单时，一张订单仍能有多条明细。只有外键列覆盖某个完整唯一键时，才有依据把匹配的子表记录上限标为一。参考 [DBX 的唯一键检查][x-rel]。注意 [MySQL 函数索引项][my-idx]、[旧式非唯一引用][my-ref]、[PostgreSQL 部分索引与包含列][pg-idx]及[复合外键的 MATCH FULL 空值规则][pg-rule]。无法核实的基数应标明待确认。
4. **把图上的操作和改库分开。** 借鉴 [DBeaver 自定义图][db-custom]和 [DataGrip 虚拟外键][dg-virtual]，本地关系用虚线和文字标明来源，不自动把同名列当作外键。复制 SQL 只生成文本。没有外键的表仍可看字段，已知的跨库和列映射缺失会提示。目录本身未返回的对象无法计数。

## 实现与核对

- [标签管理](../src/work.ts)按连接、库、模式、表或命名图区分打开目标。重复打开同一目标会激活原页，切换标签保留画布和选择。对象树可[拖入同库表](../src/er/drag.ts)，图内的[选表菜单](../src/components/ErPicker.vue)用于批量调整和检索。专注模式仅在当前标签收起两侧面板。
- [目录读取](../src-tauri/src/db/catalog.rs)分三次批量读取字段、唯一索引和外键，范围为一个数据库。[工作区状态](../src/er/useDiagram.ts)绑定连接和数据库，切换目标后会忽略迟到的响应。PG 模式是当前数据库内的显示过滤条件，跨模式关系可以从表详情展开。
- 在隔离的 MySQL 8.4 实例中，把子表的 SELECT 权限限制到复合外键的第一列。实测 `KEY_COLUMN_USAGE` 仅返回这列，直接拼接会漏掉第二个等式。[关系组装](../src/er/model.ts)通过[被引用索引名][my-rule]与[索引的完整列序][my-idx]核对，无法确认的关系不生成 JOIN。PostgreSQL 只考虑有效、无条件、非表达式的唯一索引，并按 [`indnkeyatts`][pg-idx] 排除 INCLUDE 列。
- [分层布局和布线](../src/er/layout.ts)从每组连接最多的表出发，向两侧放置父表、子表，单独处理环和自引用。导出使用[同一份几何坐标](../src/er/svg.ts)。[本机存储](../src/er/storage.ts)只保留用户添加的关系、注释与主动保存的视图，每个范围和命名图独立保存，库级视图沿用原有存储位置。完整目录随标签关闭或断开连接释放。
- [专项测试](../tests/er-diagram.spec.ts)覆盖复合外键、局部授权、跨模式同名表、并行外键、循环、自定义关系、布局、导出、多标签隔离、断线恢复和对象树拖放。[数据库集成用例](../src-tauri/src/connection_tests.rs)中的 `er_diagram_catalog` 在隔离的 MySQL 8.4 和 PostgreSQL 18 实例上核对了目录取值和字段顺序。

[nav]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/main_window.html#object-pane
[nav-img]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/images/ERDiagram.png
[nav-file]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/con_adv_settings.html
[nav-model]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/model_diagram.html
[db-rel]: https://github.com/dbeaver/dbeaver/releases/tag/26.3.1
[db]: https://dbeaver.com/docs/dbeaver/ER-Diagrams/
[db-img]: https://dbeaver.com/docs/dbeaver/images/erd/entity-relation-diagrams-overview.png
[db-use]: https://dbeaver.com/docs/dbeaver/How-to-use-Diagrams/
[db-custom]: https://dbeaver.com/docs/dbeaver/Custom-Diagrams/
[db-edit]: https://dbeaver.com/docs/dbeaver/Edit-mode/
[dg]: https://www.jetbrains.com/zh-cn/help/datagrip/creating-diagrams.html
[dg-find]: https://resources.jetbrains.com/help/img/idea/2026.3/db_diagrams_find_element.png
[dg-comments]: https://resources.jetbrains.com/help/img/idea/2026.3/db_enable_column_comments.png
[dg-controls]: https://www.jetbrains.com/help/datagrip/diagrams.html
[dg-fk]: https://www.jetbrains.com/help/datagrip/foreign-keys.html
[dg-virtual]: https://www.jetbrains.com/help/datagrip/virtual-foreign-keys.html
[x-version]: https://github.com/t8y2/dbx/tree/ca137aa7e50afaee5ac77ae99884bb5e2247589c
[x-doc]: https://dbxio.com/cn/docs/schema-browser
[x-img]: https://dl.dbxio.com/assets/screenshot-er.png
[my-fk]: https://dev.mysql.com/doc/refman/8.4/en/information-schema-key-column-usage-table.html
[my-rule]: https://dev.mysql.com/doc/refman/8.4/en/information-schema-referential-constraints-table.html
[my-ref]: https://dev.mysql.com/doc/refman/8.4/en/create-table-foreign-keys.html
[my-idx]: https://dev.mysql.com/doc/refman/8.4/en/information-schema-statistics-table.html
[pg-fk]: https://www.postgresql.org/docs/current/catalog-pg-constraint.html
[pg-rule]: https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-FK
[pg-idx]: https://www.postgresql.org/docs/current/catalog-pg-index.html
[db-fetch]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.erd/src/org/jkiss/dbeaver/model/erd/ERDUtils.java#L211-L238
[db-editor]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.erd/src/org/jkiss/dbeaver/ui/editors/erd/editor/ERDEditorPart.java#L22-L40
[db-card]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.erd/src/org/jkiss/dbeaver/ui/editors/erd/figures/EntityFigure.java#L271-L287
[db-route]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.erd/src/org/jkiss/dbeaver/ui/editors/erd/part/DiagramPart.java#L124-L140
[db-layout]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.erd/src/org/jkiss/dbeaver/ui/editors/erd/layout/GraphLayoutAuto.java#L59-L66
[db-save]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.erd/src/org/jkiss/dbeaver/ui/editors/erd/editor/ERDEditorEmbedded.java#L253-L288
[db-edge]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.erd/src/org/jkiss/dbeaver/ui/editors/erd/part/AssociationPart.java#L317-L372
[x-toolbar]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/DiagramToolbar.vue#L94-L231
[x-export]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/DiagramToolbar.vue#L71-L85
[x-filter]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/diagram/erDiagram.ts#L303-L314
[x-search]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L519-L530
[x-join]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/diagram/erDiagram.ts#L371-L402
[x-sql]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L596
[x-kind]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/DiagramInspector.vue#L580-L615
[x-card]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/TableNode.vue#L83-L132
[x-flow]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L2625-L2688
[x-side]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L2690-L2731
[x-expand]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/diagram/diagramMetadataLoader.ts#L60-L91
[x-load]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L1737-L1757
[x-restore]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L1831-L1855
[x-start]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L1903-L1932
[x-ltr]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/diagram/ltr-auto-layout.ts#L39-L89
[x-arrange]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L690-L721
[x-elk]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/diagram/elk-layout.ts#L239-L260
[x-edge]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/RelationshipEdge.vue#L35-L77
[x-hit]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/RelationshipEdge.vue#L131-L201
[x-click]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L409-L423
[x-scope]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/components/diagram/SchemaDiagramDialog.vue#L2497-L2516
[x-rel]: https://github.com/t8y2/dbx/blob/ca137aa7e50afaee5ac77ae99884bb5e2247589c/apps/desktop/src/lib/diagram/erDiagram.ts#L136-L173
