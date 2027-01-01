# SQL 编辑器如何识别、填写和执行参数

调研日期为 2027-01-01。范围是桌面查询页里手写 SQL 后点击执行，不含存储过程专用窗口、表格写入和报表参数。核对了 [DBeaver Community 26.3.1][db-release] 源码、[DataGrip 2026.3][dg-run] 和 [Navicat Premium 18][nav-mac] 手册。没有运行这三款桌面客户端。文末的数据库实测只针对 Helios 使用的 SQLx 0.9.1。

**同样弹窗填参数，输入框里填的可能是 SQL 片段，也可能是一个值。** DBeaver 的普通查询把输入写进 SQL，DataGrip 的用户参数也支持整段替换。Navicat 把是否给输入加引号做成了一个选项。驱动绑定则把 SQL 和带类型的值分开传递，参数只能占据数据值的位置。后者可以从 [SQLx 的接口约定][sx-query]、[MySQL 的限制][my-prepare]和 [PostgreSQL 的协议][pg-flow]核实。

## 同一条查询，三个弹窗怎么填

要按姓名查客户，值为 `O'Reilly`。下表假设占位符在引号外，DataGrip 已启用 `${name}` 规则。

| 工具 | 在编辑器中写 | 在弹窗中填 | 可以确认的行为 |
| --- | --- | --- | --- |
| [DBeaver][db-dialog] | `WHERE name = :name` | `'O''Reilly'` | 普通路径按原样[拼入文本][db-fill]。未输入任何字符时写入 `NULL`，空字符串要输入 `''` |
| [DataGrip][dg-run] | `WHERE name = ${name}` | `'O''Reilly'` | 参数可以是 [SQL 字面量][dg-string]，也能[展开为多项][dg-array]。是否合并同名项由规则决定 |
| [Navicat][nav-win] | `WHERE name = [$name]` | 普通模式填 `O'Reilly`，Raw Mode 填 `'O''Reilly'` | [手册][nav-en]确认 Raw Mode 不加引号。对含单引号的值，普通模式的转义细节仍需逐驱动验证 |

以 SQLx 为对照，MySQL 写 `WHERE name = ?`，PostgreSQL 写 `WHERE name = $1`，都绑定原值 `O'Reilly`。如果把外层单引号也交给 `.bind()`，引号会成为数据的一部分。界面收集一个值，驱动可能需要[按出现次数绑定多次][sx-query]。

## DBeaver　普通查询把值写入 SQL，Firebird 执行块单独绑定

[官方截图][db-dialog]里，用户在 Bind parameter(s) 窗口给第一个参数填了 `*`，下方预览随即显示 `SELECT *`。[Community 26.3.1][db-release] 的普通查询会[把输入直接写入 SQL][db-fill]。仅凭窗口名称无法断定驱动如何绑定。以下追踪提交 `52a2454` 的桌面编辑器和通用 JDBC 路径，不含[原生客户端执行][db-run]。

### 哪些地方会被认作参数

「首选项 → 编辑器 → SQL 编辑器 → [SQL Processing][db-settings]」可改标记和开关。[源码默认][db-defaults]开启命名参数和变量，关闭匿名参数，也跳过 DDL 和 `$$…$$` 块内的参数。[默认标记][db-symbols]分别是 `:` 和 `?`。解析时还会[合并方言提供的前缀][db-prefix]，如 [PostgreSQL 的 `$`][db-pg]。

[解析入口][db-start]优先采用数据源提供的专用解析器，否则用 `DefaultSQLQueryParameterParser`。每处占位符都对应一个 [`SQLQueryParameter`][db-token]，记录原名、处理后的名称、序号、相对位置和长度。同名项指向前一个匹配项，因而界面可以合并输入，同时保留全部替换位置。

| 写法 | 如何识别和取值 |
| --- | --- |
| `:id` | 按方言识别[字符串、带引号的标识符和注释][db-rules]，其中的 `:id` 不会触发提问。解析器还[检查前一个字符][db-mark]，避免把 `x::int` 中的 `:int` 当参数。[同名位置][db-dup]按去掉前缀后的名字精确比较，弹窗[只列一行][db-preview]，修改时[同步各处][db-edit]。 |
| `?` | [匿名参数][db-quoted]按位置分别填。[官方测试][db-test]中 `SELECT '?', ? -- ?` 只取中间一个。默认解析器根据[首个有效词及块标记][db-scan]判断范围，除 DDL 和美元引号块外，还会[跳过方言判定为过程调用的匿名参数][db-skip]。 |
| `${city}` | 开启变量后，解析器在整条查询上[再做一次正则匹配][db-vars]，包括[字符串和注释][db-vars-test]。即使关掉 SQL 参数，变量仍可生效。未赋值的变量也可能[进入同一弹窗][db-provider]。 |
| `@set city = Shanghai` | [客户端命令][db-commands]先[展开右边已有的变量引用并保存文本][db-set]。后续可用 [`${city}` 或 `:city`][db-use] 取值。未加引号的[变量名按大写查找][db-case]，与弹窗合并同名项的规则有别。 |

```sql
@set city = Shanghai
SELECT :id, :id, ?, ?, '${city}', ':id';
```

按源码推演，以脚本方式执行、开启匿名参数、[隐藏已赋值项][db-prompt]且没有预设 `id` 时，上例只需填三个值。给 `:id` 填 `7`，两个 `?` 依次填 `10`、`20`，便得到 `SELECT 7, 7, 10, 20, 'Shanghai', ':id'`。城市名的引号来自模板。

### 何时提问，哪些值会保留

- **按当前语句提问。** [执行语句][db-entry]取光标下的 SQL 或整段选区，多句选区可作为一个查询处理。执行脚本会[逐句解析参数][db-parse]，运行时[依次处理][db-loop]，在[每条 SQL 开始前][db-before]查找变量。[全部已赋值时跳过弹窗][db-provider]。新填的命名参数会[记为默认值][db-save-default]。此处只有刷新结果才读默认值，[顺序运行脚本][db-queue]时下一条同名参数仍可能再问。要跨语句自动复用，可用 `@set`。
- **按 SQL 字面量或表达式输入。** [窗口][db-columns]只有序号、名称和值，值用文本框编辑，没有单独的类型选择或 NULL 开关。[界面提示][db-hint]允许表达式，字符串要自带单引号。例如 `WHERE name = :name` 可填 `'O''Brien'`。[留空][db-fill]会写入 [`NULL`][db-null]，填 `''` 才会写入空串字面量。若模板是 `'${city}'`，留空后得到的是 `'NULL'`。[预览][db-preview]只替换标成已赋值的项，未填时可能还显示原占位符。
- **历史值可预填。** 点 [OK][db-ok] 会把改动的值按名称写入本地 [`parameter-bindings.xml`][db-registry]，键里没有连接或 SQL 标识。下次[创建弹窗][db-restore]仅为尚无值的命名项回填。编辑过的匿名项也会[按 `?` 记值][db-edit]，无法按位置恢复。[变量面板][db-panel]还能查看已赋值的参数。脚本变量则按驱动[另存][db-save-vars]为 [JSON][db-json]。
- **取消与忽略。** [Cancel][db-before] 会跳出[逐句执行的循环][db-loop]，先前语句仍可能[按脚本设置提交][db-commit]。Ignore 让同一执行上下文中的当前及后续查询[保留原文，跳过参数处理][db-context]。

### 驱动收到什么

1. **普通查询。** [`SQLScriptContext`][db-context]筛出未标记为原生绑定的项，[`SQLUtils.fillQueryParameters`][db-fill]按偏移从后向前拼接文本，没有自动加引号或转义。倒序替换能让尚未处理的占位符继续使用原始偏移。[`SQLQueryJob`][db-job]传入 `SCRIPT`，经 [`DBUtils`][db-dispatch] 分派，通用 [JDBC 实现][db-jdbc]优先创建普通 `Statement`，执行时[传入整条查询][db-toexec]，调用驱动的 [`execute(sql)`][db-exec]。部分驱动异常会回退到 `prepareStatement`，此时 SQL 已经包含输入值。
2. **Firebird 的 `EXECUTE BLOCK`。** SQL 参数总开关开启时，[专用解析器][db-fire-parser]保留 `?`，即使匿名参数关闭也能识别，同时避开块内 `:变量`。[专用执行器][db-fire-exec]要求 `JDBCPreparedStatement`，从位置 1 开始绑定。空值和未加引号的 `NULL` 用 `setNull`，其余值用 `setString`，若有外层单引号会先去掉并还原成对单引号。[单元测试][db-fire-test]同时验证了块中的 `${increment}` 仍内联，`?` 单独传值。[普通 SELECT][db-fire-select] 仍走文本替换。

## DataGrip　用正则捕获组决定问几次

先选定要执行的语句或选区。在「Database → Query Execution → [User Parameters][dg-settings]」配置正则和适用范围。单独的 `?` 是否识别取决于数据库。规则可以限制在 SQL 文件和控制台、宿主语言中嵌入的 SQL 或指定语言内。点 Execute 时会询问参数，也可以事先点 [View Parameters][dg-run]。对话框左侧[显示占位符附近的 SQL][dg-dialog]，便于分辨多个匿名参数。

```sql
SELECT * FROM my_table WHERE a = ?x OR b = ?x;
```

- 配成 `\?\w+` 时没有捕获组，[按出现顺序分两行][dg-position]。分别填 `3` 和 `7`，输出面板显示 `a = 3 OR b = 7`。
- 配成 `\?(\w+)` 时捕获组给出名字 `x`，[同名只出现一行][dg-named]。填 `3` 后两处都用 `3`。这也适用于脚本中的[同名用户参数][dg-names]。
- [Substitute inside SQL strings][dg-settings] 单独控制 SQL 字符串内部。以 `SELECT ${column_name} FROM actor WHERE actor_id='${actor_id}'` 为例，关闭时只问列名，开启时[两项都会问][dg-inside]。后一项的引号已在模板里。

**一个 `?` 甚至可以展开成三个值。** [官方示例][dg-array]为四列写入数据，`VALUES` 中只有一个 `?` 和一个固定时间。在[同一个输入框][dg-array-img]填入一个编号和两个带引号的名字，就补齐了前三列。[JetBrains 官方回复][dg-support]也明确提到对查询文本做参数替换。这能确定编辑器的替换语义，无法确定替换后每个驱动具体调用了哪个 JDBC 方法。

## Navicat　用专用占位符和引号开关简化输入

[macOS][nav-mac] 和 [Windows][nav-win] 版手册列出的语法都是 `[$名称]`。可直接键入，也可从 [Navicat-only Syntax 的 Runtime Parameter 代码段][nav-blog]插入。执行时打开「输入参数」，18 版中文手册称 Raw Mode 为「原始数据」。

```sql
SELECT * FROM orders WHERE status = [$status];
```

按[引号规则][nav-en]推演，普通模式填 `paid`，语义相当于 `status = 'paid'`。勾选 Raw Mode 后填 `paid` 会形成 `status = paid`，SQL 解析器可能把右侧解析成列名。若要传同一个字符串，原始模式应填 `'paid'`。该例说明引号如何影响含义，未采集 Navicat 发出的报文。

据[发布记录][nav-release]，macOS 12.0.5 修复了同一参数每次出现都要填一次的问题，Windows 15.0.16 也修复了同一参数用两次就失效的问题。这些记录说明同名复用是预期行为。18 版手册没有说明跨语句作用域、大小写、空栏和 `NULL` 的区别，也没有公开普通模式是否使用驱动绑定。

## Helios 可以怎样实现

**实现进度（2027-01-01）**　单条查询的值绑定已完成。见[使用说明](../README.md#执行-sql)、[执行参数窗口](screenshots/helios-query-parameters.png)、[前端识别与预览](../src/sql/parameters.ts)、[SQLx 参数绑定](../src-tauri/src/db/editor/parameters.rs)和[结果解码](../src-tauri/src/db/editor/values.rs)。可按查询页启用 `${name}` 和 `[$name]`，只接受值。当前未实现 `@set`、脚本变量面板或任意 SQL 片段替换。[查询页测试](../tests/query-parameters.spec.ts)覆盖弹窗、确认和历史记录。[数据库集成测试](../src-tauri/src/connection_tests.rs#L35-L197)已在临时 MySQL 8.4 和 PostgreSQL 18 上通过。下文保留设计依据和改造前的对照实验。

[差距清单第 11 项](dbeaver-gap-checklist.md#L33)同时提到「执行参数」和「脚本变量」。建议把两者分开。**第一版优先支持单条 SQL 的值绑定**，借鉴 DBeaver 的同名合并和 DataGrip 的位置提示。若用户需要替换列名、表达式或 SQL 片段，再提供显式的模板模式，预览展开后的 SQL 并重新检查语句和执行目标。

### 一个输入如何映射到多个位置

```sql
SELECT id FROM tickets
WHERE (owner_id = :uid OR reviewer_id = :uid) AND status = :state;
```

界面只问两项。`uid` 选整数填 `42`，`state` 选文本填 `open`，不用 SQL 引号。后端保留三处出现位置和两个逻辑参数，按[驱动支持的标记][sx-query]生成以下条件。

| 目标 | 交给驱动的 WHERE 条件 | 绑定顺序 |
| --- | --- | --- |
| PostgreSQL | `(owner_id = $1 OR reviewer_id = $1) AND status = $2` | `[42, "open"]` |
| MySQL | `(owner_id = ? OR reviewer_id = ?) AND status = ?` | `[42, 42, "open"]` |

1. **先定执行范围。** 沿用[选区优先、否则取当前句](../src/components/Query.vue#L160-L166)和[执行全部](../src/components/Query.vue#L297-L304)的入口。按方言扫描这段文本，记录原始大小写、开始位置、长度和参数顺序。可参考[现有扫描器](../src/sql/scan.ts#L28-L100)对注释、引号和美元字符串的处理。跳过 `::`、`:=`，保留 PostgreSQL 的 [JSONB 问号运算符][pg-json]。初版建议两个引擎都支持 `:name`，MySQL 另支持匿名 `?`，PostgreSQL 支持 `$1`。同一句混用命名和原生编号时明确报错，避免编号碰撞。
2. **先收齐值，再发请求。** 显示名称、所在条件、类型、输入值和独立的 NULL 选项。未填、空串、字符串 `NULL` 和 SQL `NULL` 分开处理。取消时不提交查询、不清空旧结果。大整数和精确小数可以通过字符串传输，由 Rust 按声明类型解析并校验。`IN (:ids)` 的一个标量无法代表任意个值，需为每个元素单独生成标记，或显式支持数据库数组。表名、列名、排序方向不得当成值绑定。[MySQL 标记限制][my-prepare]和 [SQLx 示例][sx-query]解释了原因。
3. **后端只改标记。** [查询请求](../src-tauri/src/db/editor.rs#L17-L32)增加带类型的参数列表。Rust 基于原 SQL 和方言重建映射，核对参数数量、名称和编号，保留占位符以外的字节。对将要执行的 SQL 做[只读、手动事务与分析计划校验](../src-tauri/src/db/editor.rs#L86-L143)。单条带参语句用 [`query().bind()`][sx-query]，可参考[表格提交](../src-tauri/src/db.rs#L636-L655)。其中 [`AssertSqlSafe`][sx-assert] 由调用方担保 SQL，包装器本身不做转义。不带参数的脚本保留 [`raw_sql`][sx-raw]。[PostgreSQL][pg-flow] 和 [MySQL][my-prepare] 的预处理语句都只接受单条 SQL，带参多句可先提示选中单句，避免拆句改变原有事务行为。
4. **覆盖所有执行入口。** [普通执行](../src-tauri/src/db/editor.rs#L192-L244)和[分批读取](../src-tauri/src/db/editor/results.rs#L163-L198)改造前都在用 `raw_sql`。后者翻页沿用同一结果流，[独立统计](../src-tauri/src/db/editor/results.rs#L405-L424)会重新查询，需在[结果对象](../src-tauri/src/db/editor/results.rs#L321-L348)中暂存本次参数，关闭结果时释放。[执行计划](../src/components/Query.vue#L272-L296)也应复用参数。建议[执行历史](../src/work.ts#L290-L309)只记录模板，错误详情也要检查是否含值。保持[查询会话隔离](adr/0003-query-sessions.md)。

### SQLx 实测　同一个整数为什么会显示成十六进制

在两个一次性空库上，用与[项目](../src-tauri/Cargo.toml#L13)相同的 SQLx 0.9.1 独立运行 `SELECT`。分别以 `raw_sql` 内联常数、`query().bind()` 绑定整数，两次都用 `fetch_one`。对比[改造前的单元格读取逻辑](../src-tauri/src/db.rs#L684-L698)和按类型调用 `try_get` 的结果。

| 数据库 | 无参数 SQL → 原读法 | 绑定语句及参数 | 绑定后沿用原读法 | 绑定后按类型读 |
| --- | --- | --- | --- | --- |
| PostgreSQL 18.7 | `SELECT 42::int4` → `42` | `SELECT $1::int4`，`42_i32` | `\0\0\0*`，前三个字符是 NUL | `i32` → `42` |
| MySQL 8.4.13 | `SELECT CAST(42 AS SIGNED)` → `42` | `SELECT CAST(? AS SIGNED)`，`42_i64` | `0x2a00000000000000` | `i64` → `42` |

原因可在 [SQLx PostgreSQL][sx-pg] 和 [MySQL][sx-my] 执行器中看到。在这两个驱动里，`raw_sql` 返回文本格式，`query().bind()` 使用二进制格式。要让网格继续正确显示，应根据数据库列类型解码再格式化，覆盖整数、日期、精确小数、JSON 和二进制等。**只替换执行 API 会让部分成功的查询显示错误结果。**

这次还验证了两个边界。把 `O'Reilly` 重复两次，另传 `None::<String>` 和空字符串，两库按类型读回都得到 `("O'Reilly", "O'Reilly", NULL, "")`。PostgreSQL 执行 `SELECT 42 = $1`，若把 `"42"` 作为文本绑定，会得到 `42883`，即找不到 `integer = text` 运算符。输入类型同样需要保留。

### 怎样核实其他客户端的实际发送方式

只在隔离测试库使用无敏感信息的常数，分别试普通值、带引号的文本和表达式。检查同一连接的语句和参数，避免只看编辑器输出。

- **MySQL** 实测日志里有 `Prepare SELECT CAST(? AS SIGNED)`，随后是 `Execute SELECT CAST(42 AS SIGNED)`。单看后者会误判为文本拼接。[官方日志说明][my-log]确认 Execute 记录会展示已代入的值。
- **PostgreSQL** 实测裸 SQL 记录为 `statement: SELECT 42::int4`，绑定路径是 `execute sqlx_s_2: SELECT $1::int4`。还应核对 [Bind 参数记录][pg-log]。即便使用扩展协议，也应检查语句中是否仍有参数标记。[Parse 与 Bind][pg-flow]可以用来执行没有参数的 SQL。

[db-dialog]: https://dbeaver.com/docs/dbeaver/images/ug/Bind-parameters-dialog.png
[db-release]: https://github.com/dbeaver/dbeaver/releases/tag/26.3.1
[db-fill]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/sql/SQLUtils.java#L1448-L1462
[db-run]: https://dbeaver.com/docs/dbeaver/SQL-Execution/
[db-settings]: https://dbeaver.com/docs/dbeaver/SQL-Execution/#parameters-and-variables
[db-defaults]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/ModelPreferences.java#L389-L396
[db-symbols]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/sql/SQLConstants.java#L698-L699
[db-prefix]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/sql/SQLSyntaxManager.java#L194-L214
[db-pg]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.postgresql/src/org/jkiss/dbeaver/ext/postgresql/model/PostgreDialect.java#L1026-L1030
[db-rules]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/SQLRuleManager.java#L174-L227
[db-mark]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/rules/ScriptParameterRule.java#L51-L111
[db-dup]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/DefaultSQLQueryParameterParser.java#L229-L253
[db-preview]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/dialogs/SQLQueryParameterBindDialog.java#L277-L304
[db-edit]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/dialogs/SQLQueryParameterBindDialog.java#L204-L229
[db-quoted]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/sql/SQLQueryParameter.java#L67-L76
[db-test]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/test/org.jkiss.dbeaver.test.platform/src/org/jkiss/dbeaver/model/sql/parser/SQLScriptParserGenericsTest.java#L372-L391
[db-start]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/SQLScriptParser.java#L917-L921
[db-token]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/sql/SQLQueryParameter.java#L37-L65
[db-scan]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/DefaultSQLQueryParameterParser.java#L64-L116
[db-skip]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/DefaultSQLQueryParameterParser.java#L196-L227
[db-vars]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/DefaultSQLQueryParameterParser.java#L138-L187
[db-vars-test]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/test/org.jkiss.dbeaver.test.platform/src/org/jkiss/dbeaver/model/sql/parser/SQLScriptParserGenericsTest.java#L423-L466
[db-provider]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/SQLParametersProviderBase.java#L37-L64
[db-commands]: https://dbeaver.com/docs/dbeaver/Client-Side-Scripting/#general-commands
[db-set]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/commands/SQLCommandSet.java#L35-L58
[db-use]: https://dbeaver.com/docs/dbeaver/SQL-Execution/#variables
[db-case]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/SQLScriptContext.java#L448-L461
[db-prompt]: https://dbeaver.com/docs/dbeaver/SQL-Execution/#dynamic-parameters-binding
[db-entry]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/SQLEditor.java#L3062-L3093
[db-parse]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/parser/SQLScriptParser.java#L988-L995
[db-loop]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/execute/SQLQueryJob.java#L249-L267
[db-before]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/execute/SQLQueryJob.java#L509-L525
[db-save-default]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/SQLEditorParametersProvider.java#L73-L95
[db-queue]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/QueryProcessor.java#L260-L285
[db-columns]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/dialogs/SQLQueryParameterBindDialog.java#L136-L181
[db-hint]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/internal/SQLEditorMessages_zh.properties#L72-L82
[db-null]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/sql/SQLConstants.java#L24-L28
[db-ok]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/dialogs/SQLQueryParameterBindDialog.java#L314-L336
[db-registry]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/registry/SQLQueryParameterRegistry.java#L45-L121
[db-restore]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/dialogs/SQLQueryParameterBindDialog.java#L88-L99
[db-panel]: https://dbeaver.com/docs/dbeaver/Variables-panel/
[db-save-vars]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/SQLEditor.java#L2610-L2633
[db-json]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/registry/SQLVariablesRegistry.java#L262-L311
[db-commit]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/execute/SQLQueryJob.java#L313-L334
[db-context]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.sql/src/org/jkiss/dbeaver/model/sql/SQLScriptContext.java#L299-L352
[db-job]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ui.editors.sql/src/org/jkiss/dbeaver/ui/editors/sql/execute/SQLQueryJob.java#L689-L716
[db-dispatch]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model/src/org/jkiss/dbeaver/model/DBUtils.java#L1740-L1778
[db-jdbc]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.jdbc/src/org/jkiss/dbeaver/model/impl/jdbc/exec/JDBCConnectionImpl.java#L117-L183
[db-toexec]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.jdbc/src/org/jkiss/dbeaver/model/impl/jdbc/exec/JDBCStatementImpl.java#L150-L158
[db-exec]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.model.jdbc/src/org/jkiss/dbeaver/model/impl/jdbc/exec/JDBCStatementImpl.java#L349-L358
[db-fire-parser]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.firebird/src/org/jkiss/dbeaver/ext/firebird/model/FireBirdQueryParameterParser.java#L69-L101
[db-fire-exec]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/plugins/org.jkiss.dbeaver.ext.firebird/src/org/jkiss/dbeaver/ext/firebird/model/FireBirdStatementProducer.java#L35-L85
[db-fire-test]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/test/org.jkiss.dbeaver.ext.firebird.test/src/org/jkiss/dbeaver/ext/firebird/model/FireBirdStatementProducerTest.java#L76-L107
[db-fire-select]: https://github.com/dbeaver/dbeaver/blob/52a24547d728bea1eb6848795e796ed872a526f1/test/org.jkiss.dbeaver.ext.firebird.test/src/org/jkiss/dbeaver/ext/firebird/model/FireBirdQueryParameterParserTest.java#L54-L96

[dg-run]: https://www.jetbrains.com/help/datagrip/run-a-query.html#user_parameters
[dg-settings]: https://www.jetbrains.com/help/datagrip/settings-tools-database-user-parameters.html
[dg-string]: https://www.jetbrains.com/help/datagrip/store-your-queries.html#live_templates
[dg-names]: https://www.jetbrains.com/help/datagrip/run-a-query.html#naming_behavior
[dg-dialog]: https://resources.jetbrains.com/help/img/idea/2026.3/db_execute_parametrized_statement.png
[dg-position]: https://resources.jetbrains.com/help/img/idea/2026.3/db_general_user_parameter_database_output.png
[dg-named]: https://resources.jetbrains.com/help/img/idea/2026.3/db_named_user_parameter_database_output.png
[dg-inside]: https://resources.jetbrains.com/help/img/idea/2026.3/db_settings_substitute_inside_sql_strings_on.png
[dg-array]: https://www.jetbrains.com/help/datagrip/run-a-query.html#array_as_a_parameter
[dg-array-img]: https://resources.jetbrains.com/help/img/idea/2026.3/db_array_as_a_parameter.png
[dg-support]: https://intellij-support.jetbrains.com/hc/en-us/community/posts/11427389175698-How-can-I-get-or-modify-dialog-parameters-and-sql-before-real-executing

[nav-mac]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/mac_manual/query_results.html#parameters
[nav-win]: https://www.navicat.com.cn/manual/online_manual/cn/navicat_18/win_manual/query_results.html#parameters
[nav-en]: https://www.navicat.com/manual/online_manual/en/navicat_18/win_manual/query_results.html#parameters
[nav-blog]: https://www.navicat.com/en/company/aboutus/blog/2834-query-customization-using-navicat-only-syntax
[nav-release]: https://www.navicat.com/en/products/navicat-premium-release-note

[sx-query]: https://docs.rs/sqlx/0.9.1/sqlx/fn.query.html
[sx-raw]: https://docs.rs/sqlx/0.9.1/sqlx/fn.raw_sql.html
[sx-assert]: https://github.com/launchbadge/sqlx/blob/30f4eae0793ecaafbf6808623c84ff57e8001222/sqlx-core/src/sql_str.rs#L59-L89
[sx-pg]: https://github.com/launchbadge/sqlx/blob/30f4eae0793ecaafbf6808623c84ff57e8001222/sqlx-postgres/src/connection/executor.rs#L239-L301
[sx-my]: https://github.com/launchbadge/sqlx/blob/30f4eae0793ecaafbf6808623c84ff57e8001222/sqlx-mysql/src/connection/executor.rs#L121-L180
[my-prepare]: https://dev.mysql.com/doc/refman/8.4/en/prepare.html
[my-log]: https://dev.mysql.com/doc/c-api/8.4/en/c-api-prepared-statement-interface-usage.html
[pg-flow]: https://www.postgresql.org/docs/18/protocol-flow.html#PROTOCOL-FLOW-EXT-QUERY
[pg-json]: https://www.postgresql.org/docs/18/functions-json.html
[pg-log]: https://www.postgresql.org/docs/18/runtime-config-logging.html#GUC-LOG-STATEMENT
