use crate::{
    edits::{Change, Plan},
    Kind, Output, Profile,
};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{
    mysql::{MySqlConnectOptions, MySqlPoolOptions, MySqlSslMode},
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
    AssertSqlSafe, Column as _, ConnectOptions, Either, MySqlPool, PgPool, Row, TypeInfo,
};
use std::time::Duration;
mod accounts;
mod catalog;
mod editor;
mod export;
mod filter;
mod lineage;
pub(crate) mod transfer;
mod tree;
pub use editor::{Editor, Query};
use filter::Filter;

#[derive(Clone)]
pub enum Database {
    My(MySqlPool),
    Pg(PgPool),
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Request {
    Databases,
    Accounts,
    AccessMatrix {
        schema: String,
    },
    AccessSources {
        schema: String,
    },
    Grants {
        name: String,
        #[serde(default)]
        host: String,
    },
    Schemas,
    Objects {
        schema: String,
        #[serde(default)]
        group: Option<tree::Relations>,
        #[serde(default)]
        offset: u32,
    },
    FindObjects {
        term: String,
        #[serde(default)]
        offset: u32,
    },
    Browse {
        group: tree::Group,
        schema: String,
        #[serde(default, rename = "parent")]
        table: String,
        #[serde(default)]
        offset: u32,
    },
    ObjectSource {
        group: tree::Group,
        schema: String,
        name: String,
        identity: Option<String>,
    },
    Columns {
        table: Table,
        #[serde(default)]
        structure: bool,
    },
    ViewConsumers {
        table: Table,
    },
    ViewDefinition {
        table: Table,
    },
    LineageMetadata {
        table: Table,
    },
    Page {
        table: Table,
        page: u32,
        size: u32,
        sort: String,
        desc: bool,
        filter: Option<Filter>,
    },
    Query(Query),
    #[serde(rename_all = "camelCase")]
    FetchNext {
        result_id: String,
        offset: usize,
        size: usize,
    },
    #[serde(rename_all = "camelCase")]
    ReadRows {
        result_id: String,
        offset: usize,
        size: usize,
    },
    #[serde(rename_all = "camelCase")]
    CountRows {
        result_id: String,
        task: String,
    },
    #[serde(rename_all = "camelCase")]
    CloseResult {
        result_id: String,
    },
    Transaction {
        token: String,
        op: String,
        schema: Option<String>,
    },
    Catalog {
        schema: String,
    },
    JoinKeys {
        schema: String,
    },
    ErDiagram,
    Ddl {
        table: Table,
    },
    Commit {
        #[serde(default)]
        production: bool,
        table: Table,
        changes: Vec<Change>,
    },
}

#[derive(Deserialize, Serialize)]
pub struct Table {
    pub schema: String,
    pub name: String,
}

#[derive(Serialize, Default, Hash)]
pub struct Column {
    pub name: String,
    pub ty: String,
    pub pk: bool,
    pub generated: bool,
    #[serde(skip)]
    pub auto: bool,
    pub nullable: bool,
    pub default: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}

struct ObjectColumns {
    cols: Vec<Column>,
    comment: Option<String>,
    reason: String,
    is_view: bool,
    readable: bool,
    writable: bool,
}

#[derive(Serialize)]
struct LineageMetadata {
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    comment: Option<String>,
    columns: Vec<Column>,
    dependencies: Vec<Table>,
    #[serde(skip_serializing_if = "Option::is_none")]
    warning: Option<&'static str>,
}

pub type Cell = Option<String>;

#[derive(Serialize, Default)]
struct Grid {
    columns: Vec<Column>,
    rows: Vec<Vec<Cell>>,
    affected: u64,
    truncated: bool,
    sql: String,
    reason: String,
}

impl Kind {
    pub fn quote(self, name: &str) -> String {
        let q = if self == Self::Mysql { '`' } else { '"' };
        format!("{q}{}{q}", name.replace(q, &format!("{q}{q}")))
    }
    pub fn path(self, table: &Table) -> String {
        format!("{}.{}", self.quote(&table.schema), self.quote(&table.name))
    }
    // Text-protocol reads preserve vendor type representations. Encode all text
    // literals as hex, independent of quote/backslash or server SQL modes.
    fn literal(self, input: &str) -> String {
        let hex: String = input
            .as_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        match self {
            Self::Mysql => format!("CONVERT(X'{hex}' USING utf8mb4)"),
            Self::Postgres => format!("convert_from(decode('{hex}','hex'),'UTF8')"),
        }
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

impl Database {
    pub async fn open(p: &Profile, password: &str, name: &str) -> Output<Self> {
        let timeout = Duration::from_secs(p.timeout());
        let idle = Duration::from_secs(if p.idle_timeout == 0 {
            600
        } else {
            p.idle_timeout
        });
        let port = p.local_port.unwrap_or(p.port);
        match p.kind {
            Kind::Mysql => {
                let mut opts = MySqlConnectOptions::new()
                    .host(&p.host)
                    .port(port)
                    .username(&p.user)
                    .password(password)
                    .charset("utf8mb4")
                    .ssl_mode(if p.tls {
                        MySqlSslMode::VerifyIdentity
                    } else {
                        MySqlSslMode::Disabled
                    })
                    .disable_statement_logging();
                if p.local_port.is_some() {
                    opts = opts.host("127.0.0.1").tls_sni_servername(&p.host);
                }
                if p.tls {
                    if !p.ca.is_empty() {
                        opts = opts.ssl_ca(&p.ca);
                    }
                    if !p.cert.is_empty() {
                        opts = opts.ssl_client_cert(&p.cert).ssl_client_key(&p.key);
                    }
                }
                if !name.is_empty() {
                    opts = opts.database(name);
                }
                MySqlPoolOptions::new()
                    .max_connections(4)
                    .acquire_timeout(timeout)
                    .idle_timeout(idle)
                    .connect_with(opts)
                    .await
                    .map(Self::My)
                    .map_err(err)
            }
            Kind::Postgres => {
                if std::env::var("PGHOSTADDR").is_ok_and(|v| !v.is_empty()) {
                    return Err(
                        "环境变量 PGHOSTADDR 会覆盖目标主机，请清除该变量后重启 Helios".into(),
                    );
                }
                let mut opts = PgConnectOptions::new_without_pgpass()
                    .host(&p.host)
                    .port(port)
                    .username(&p.user)
                    .password(password)
                    .database(if name.is_empty() { "postgres" } else { name })
                    .ssl_mode(if p.tls {
                        PgSslMode::VerifyFull
                    } else {
                        PgSslMode::Disable
                    })
                    .disable_statement_logging();
                if p.local_port.is_some() {
                    opts = opts.hostaddr(std::net::Ipv4Addr::LOCALHOST);
                }
                if p.tls {
                    if !p.ca.is_empty() {
                        opts = opts.ssl_root_cert(&p.ca);
                    }
                    if !p.cert.is_empty() {
                        opts = opts.ssl_client_cert(&p.cert).ssl_client_key(&p.key);
                    }
                }
                PgPoolOptions::new()
                    .max_connections(4)
                    .acquire_timeout(timeout)
                    .idle_timeout(idle)
                    .connect_with(opts)
                    .await
                    .map(Self::Pg)
                    .map_err(err)
            }
        }
    }
    pub async fn close(&self) {
        match self {
            Self::My(p) => p.close().await,
            Self::Pg(p) => p.close().await,
        }
    }
    fn kind(&self) -> Kind {
        match self {
            Self::My(_) => Kind::Mysql,
            Self::Pg(_) => Kind::Postgres,
        }
    }

    async fn read(&self, sql: String, limit: usize) -> Output<Grid> {
        let mut result = Grid {
            sql: sql.clone(),
            ..Grid::default()
        };
        macro_rules! collect {
            ($pool:expr,$cell:ident) => {{
                let mut rows = sqlx::raw_sql(AssertSqlSafe(sql)).fetch($pool);
                while let Some(row) = rows.try_next().await.map_err(err)? {
                    if result.rows.len() >= limit {
                        result.truncated = true;
                        break;
                    }
                    result.rows.push(
                        (0..row.len())
                            .map(|i| $cell(&row, i))
                            .collect::<Output<_>>()?,
                    );
                }
            }};
        }
        match self {
            Self::My(p) => collect!(p, mysql_cell),
            Self::Pg(p) => collect!(p, pg_cell),
        }
        Ok(result)
    }

    async fn columns(&self, table: &Table, with_comments: bool) -> Output<ObjectColumns> {
        let k = self.kind();
        let schema = k.literal(&table.schema);
        let name = k.literal(&table.name);
        // MySQL reports "VIEW" as a synthetic table comment. Avoid fetching
        // potentially large comments on data and DDL requests.
        let comments = match (k, with_comments) {
            (_, false) => "",
            (Kind::Mysql, true) => ", c.column_comment, CASE WHEN t.table_type='BASE TABLE' THEN t.table_comment END",
            (Kind::Postgres, true) => ", pg_catalog.col_description(t.oid,a.attnum),
                 CASE WHEN row_number() OVER (ORDER BY a.attnum)=1 THEN pg_catalog.obj_description(t.oid,'pg_class') END",
        };
        let sql = match k {
            Kind::Mysql => format!(
                "SELECT c.column_name,c.column_type,c.column_key='PRI',
                 c.extra LIKE '%auto_increment%' OR c.extra LIKE '%VIRTUAL GENERATED%' OR c.extra LIKE '%STORED GENERATED%',
                 c.is_nullable='YES',c.column_default,t.table_type='BASE TABLE' AND t.engine='InnoDB',
                 t.table_type IN ('VIEW','SYSTEM VIEW'), FIND_IN_SET('select',c.privileges)>0,
                 c.extra LIKE '%auto_increment%'{comments}
                 FROM information_schema.columns c JOIN information_schema.tables t
                 ON BINARY t.table_schema=BINARY c.table_schema AND BINARY t.table_name=BINARY c.table_name
                 WHERE BINARY c.table_schema=BINARY {schema} AND BINARY c.table_name=BINARY {name} ORDER BY c.ordinal_position"),
            Kind::Postgres => format!(
                "SELECT a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),
                 EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pk WHERE pk.conrelid=t.oid AND pk.contype='p' AND a.attnum=ANY(pk.conkey)),
                 a.attidentity <> '' OR a.attgenerated <> '', NOT a.attnotnull,
                 pg_catalog.pg_get_expr(d.adbin,d.adrelid), t.relkind IN ('r','p'), t.relkind IN ('v','m'),
                 t.relkind IN ('r','p','f','v','m') AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                 AND pg_catalog.has_column_privilege(t.oid,a.attnum,'SELECT'), a.attidentity <> ''{comments}
                 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class t ON t.oid=a.attrelid
                 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
                 WHERE a.attnum>0 AND NOT a.attisdropped AND n.nspname={schema} AND t.relname={name} ORDER BY a.attnum")
        };
        let result = self.read(sql, 4096).await?;
        let comment = result
            .rows
            .first()
            .and_then(|row| read_comment(row.get(11)));
        let mut cols = vec![];
        let mut writable = true;
        let mut is_view = false;
        let mut readable = true;
        for row in result.rows {
            let yes = |i: usize| matches!(row[i].as_deref(), Some("1" | "t" | "true"));
            writable &= yes(6);
            is_view = yes(7);
            readable &= yes(8);
            cols.push(Column {
                name: row[0].clone().unwrap_or_default(),
                ty: row[1].clone().unwrap_or_default(),
                pk: yes(2),
                generated: yes(3),
                nullable: yes(4),
                default: row[5].clone(),
                auto: yes(9),
                comment: read_comment(row.get(10)),
            });
        }
        if cols.is_empty() {
            return Err("对象不存在或无权查看字段，请刷新连接树".into());
        }
        let reason = if !writable {
            "视图或不支持事务的表，仅可浏览"
        } else if !cols.iter().any(|c| c.pk) {
            "表没有主键，仅可浏览"
        } else if k == Kind::Mysql
            && cols.iter().any(|c| {
                let s = c.ty.to_lowercase();
                [
                    "binary",
                    "varbinary",
                    "blob",
                    "tinyblob",
                    "mediumblob",
                    "longblob",
                    "bit",
                    "geometry",
                    "multi",
                    "point",
                    "polygon",
                    "linestring",
                ]
                .iter()
                .any(|t| s.starts_with(t))
            })
        {
            "含二进制或空间字段，仅可浏览"
        } else {
            ""
        };
        Ok(ObjectColumns {
            cols,
            comment,
            reason: reason.to_owned(),
            is_view,
            readable,
            writable,
        })
    }

    async fn lineage_metadata(&self, table: &Table) -> Output<LineageMetadata> {
        let info = self.columns(table, true).await?;
        if !info.readable {
            return Err("对象不存在或无权查看字段，请刷新连接树".into());
        }
        let mut metadata = LineageMetadata {
            kind: if info.is_view { "view" } else { "table" },
            comment: info.comment,
            columns: info.cols,
            dependencies: vec![],
            warning: None,
        };
        if info.is_view {
            metadata.set_dependencies(self.kind(), self.view_dependencies(table).await);
        }
        Ok(metadata)
    }

    async fn view_dependencies(
        &self,
        table: &Table,
    ) -> sqlx::Result<Vec<(String, Option<String>)>> {
        match self {
            Self::My(pool) => sqlx::query_as(
                "SELECT DISTINCT table_schema,table_name FROM information_schema.view_table_usage
                 WHERE BINARY view_schema=BINARY ? AND BINARY view_name=BINARY ?
                 ORDER BY table_schema,table_name",
            )
            .bind(&table.schema)
            .bind(&table.name)
            .fetch_all(pool)
            .await,
            // Only the view's SELECT rule contributes upstream relations. Collapse
            // column references and mark inaccessible relations without naming them.
            Self::Pg(pool) => {
                sqlx::query_as(
                    "SELECT DISTINCT n.nspname,
                    CASE WHEN pg_catalog.has_schema_privilege(n.oid,'USAGE')
                         AND pg_catalog.has_any_column_privilege(t.oid,'SELECT') THEN t.relname END
                 FROM pg_catalog.pg_class v
                 JOIN pg_catalog.pg_namespace vn ON vn.oid=v.relnamespace
                 JOIN pg_catalog.pg_rewrite r ON r.ev_class=v.oid AND r.rulename='_RETURN'
                 JOIN pg_catalog.pg_depend d ON d.objid=r.oid
                    AND d.classid='pg_catalog.pg_rewrite'::pg_catalog.regclass
                    AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype='n'
                 JOIN pg_catalog.pg_class t ON t.oid=d.refobjid AND t.oid<>v.oid
                 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 WHERE vn.nspname=$1::text AND v.relname=$2::text AND v.relkind IN ('v','m')
                    AND t.relkind IN ('r','p','f','v','m')
                 ORDER BY 1,2",
                )
                .bind(&table.schema)
                .bind(&table.name)
                .fetch_all(pool)
                .await
            }
        }
    }

    pub async fn run(&self, request: Request) -> Output<Value> {
        let k = self.kind();
        let mysql = k == Kind::Mysql;
        let list = match request {
            Request::Accounts => return self.accounts().await,
            Request::AccessMatrix { schema } => tree::access_matrix(k, &schema),
            Request::AccessSources { schema } => return self.access_sources(&schema).await,
            Request::Grants { name, host } => return self.grants(&name, &host).await,
            Request::Databases if mysql => "SHOW DATABASES".to_owned(),
            Request::Databases => "SELECT datname FROM pg_database WHERE datallowconn
                AND NOT datistemplate AND has_database_privilege(datname,'CONNECT')
                ORDER BY datname"
                .to_owned(),
            Request::Schemas => "SELECT schema_name FROM information_schema.schemata
                WHERE schema_name !~ '^pg_' AND schema_name <> 'information_schema'
                ORDER BY schema_name"
                .to_owned(),
            Request::Objects {
                schema,
                group,
                offset,
            } => tree::relations(k, &schema, group, offset)?,
            Request::FindObjects { term, offset } => tree::search(k, &term, offset)?,
            Request::Browse {
                group,
                schema,
                table,
                offset,
            } => tree::metadata(k, group, &schema, &table, offset)?,
            Request::ObjectSource {
                group,
                schema,
                name,
                identity,
            } => {
                return self
                    .object_source(group, &schema, &name, identity.as_deref())
                    .await
            }
            Request::Columns { table, structure } => {
                let info = self.columns(&table, true).await?;
                if !structure {
                    return Ok(json!(info.cols));
                }
                // MODIFY COLUMN must restate the whole definition. Without
                // SHOW CREATE the editor can still rename or add columns.
                let ddl = if mysql && !info.is_view && info.readable {
                    self.mysql_ddl(&k.path(&table)).await.ok()
                } else {
                    None
                };
                return Ok(json!({
                    "columns": info.cols, "comment": info.comment,
                    "view": info.is_view, "mysqlDdl": ddl
                }));
            }
            Request::ViewDefinition { table } => return self.view_definition(&table).await,
            Request::ViewConsumers { table } => return self.view_consumers(&table).await,
            Request::LineageMetadata { table } => {
                return Ok(json!(self.lineage_metadata(&table).await?))
            }
            Request::Query(_)
            | Request::Transaction { .. }
            | Request::FetchNext { .. }
            | Request::ReadRows { .. }
            | Request::CountRows { .. }
            | Request::CloseResult { .. } => return Err("请使用查询会话".into()),
            Request::Catalog { schema } => return self.catalog(&schema).await,
            Request::JoinKeys { schema } => return self.join_keys(&schema).await,
            Request::ErDiagram => return self.er_diagram().await,
            Request::Ddl { table } => return self.ddl(&table).await,
            Request::Page {
                table,
                page,
                size,
                sort,
                desc,
                filter,
            } => {
                let ObjectColumns { cols, reason, .. } = self.columns(&table, false).await?;
                let field = |name: &str| {
                    if cols.iter().any(|c| c.name == name) {
                        Ok(k.quote(name))
                    } else {
                        Err("找不到字段，请刷新表")
                    }
                };
                let projected = cols.iter().map(|c| k.quote(&c.name)).collect::<Vec<_>>();
                let mut sql = format!("SELECT {} FROM {}", projected.join(", "), k.path(&table));
                if let Some(f) = filter {
                    sql += &format!(" WHERE {}", f.sql(k, &cols)?);
                }
                let mut order = vec![];
                if !sort.is_empty() {
                    let direction = if desc { "DESC" } else { "ASC" };
                    order.push(format!("{} {direction}", field(&sort)?));
                }
                for c in cols.iter().filter(|c| c.pk && c.name != sort) {
                    order.push(k.quote(&c.name));
                }
                if !order.is_empty() {
                    sql += &format!(" ORDER BY {}", order.join(", "));
                }
                let n = size.clamp(1, 1000);
                let offset = u64::from(page.saturating_sub(1)) * u64::from(n);
                sql += &format!(" LIMIT {} OFFSET {offset}", n + 1);
                let mut data = self.read(sql, n as usize).await?;
                data.columns = cols;
                data.reason = reason;
                return Ok(json!(data));
            }
            Request::Commit { table, changes, .. } => {
                let ObjectColumns { cols, reason, .. } = self.columns(&table, false).await?;
                if !reason.is_empty() {
                    return Err(reason);
                }
                let plans = changes
                    .into_iter()
                    .map(|c| Plan::make(k, &table, &cols, c))
                    .collect::<Output<Vec<_>>>()?;
                self.apply(plans).await?;
                return Ok(Value::Null);
            }
        };
        let rows = self.read(list, 50_000).await?;
        if rows.truncated {
            return Err("对象超过 50000 个，无法完整加载".into());
        }
        Ok(json!(rows.rows))
    }

    async fn apply(&self, plans: Vec<Plan>) -> Output<()> {
        macro_rules! batch {
            ($pool:expr) => {{
                let mut tx = $pool.begin().await.map_err(err)?;
                for plan in plans {
                    let mut q = sqlx::query(AssertSqlSafe(plan.sql));
                    for v in plan.params { q = q.bind(v); }
                    let result = q.execute(&mut *tx).await.map_err(err)?;
                    if result.rows_affected() != 1 {
                        tx.rollback().await.map_err(err)?;
                        return Err("记录已被修改或不存在，本次提交已回滚。请刷新后重试。".into());
                    }
                }
                tx.commit().await.map_err(err)
            }};
        }
        match self {
            Self::My(pool) => batch!(pool),
            Self::Pg(pool) => batch!(pool),
        }
    }
}

fn read_comment(value: Option<&Cell>) -> Option<String> {
    let text = value?.as_deref()?.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

impl LineageMetadata {
    fn set_dependencies(&mut self, kind: Kind, rows: sqlx::Result<Vec<(String, Option<String>)>>) {
        let Ok(rows) = rows else {
            self.warning = Some("无法读取视图直接上游，请检查元数据权限和数据库版本");
            return;
        };
        // MySQL silently omits objects for which the account has no privileges.
        if rows.is_empty() && kind == Kind::Mysql {
            self.warning = Some("未查到可见的直接上游，视图可能未引用表或当前账号权限不足");
        }
        for (schema, name) in rows {
            if let Some(name) = name {
                self.dependencies.push(Table { schema, name });
            } else {
                self.warning = Some("当前账号无权查看部分视图上游");
            }
        }
    }
}

fn mysql_cell(row: &sqlx::mysql::MySqlRow, i: usize) -> Output<Cell> {
    let value = row.try_get_unchecked::<Option<&[u8]>, _>(i).map_err(err)?;
    Ok(value.map(|bytes| {
        if let Ok(s) = std::str::from_utf8(bytes) {
            if !s.contains('\0') {
                return s.to_owned();
            }
        }
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        format!("0x{hex}")
    }))
}
fn pg_cell(row: &sqlx::postgres::PgRow, i: usize) -> Output<Cell> {
    row.try_get_unchecked::<Option<String>, _>(i).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn escape_identifiers_and_values() {
        assert_eq!(Kind::Mysql.quote("a`b"), "`a``b`");
        assert_eq!(Kind::Postgres.quote("a\"b"), "\"a\"\"b\"");
        for k in [Kind::Mysql, Kind::Postgres] {
            assert!(!k.literal("'; DELETE FROM users --").contains("DELETE"));
        }
    }

    #[test]
    fn lineage_metadata_contract() {
        let table = json!({"schema":"sales", "name":"a'\"b"});
        let request = json!({"action":"lineageMetadata", "table":table});
        let Request::LineageMetadata { table: source } = serde_json::from_value(request).unwrap()
        else {
            panic!("应解析为血缘元数据请求");
        };
        let mut metadata = LineageMetadata {
            kind: "view",
            comment: Some("订单汇总".into()),
            columns: vec![Column {
                name: "id".into(),
                ty: "integer".into(),
                comment: read_comment(Some(&Some("  订单编号\n系统生成  ".into()))),
                ..Default::default()
            }],
            dependencies: vec![],
            warning: None,
        };
        metadata.set_dependencies(Kind::Postgres, Ok(vec![(source.schema, Some(source.name))]));
        assert_eq!(
            json!(metadata),
            json!({"kind":"view", "comment":"订单汇总", "columns":metadata.columns, "dependencies":[table]})
        );
        assert_eq!(
            json!(metadata)["columns"][0]["comment"],
            "订单编号\n系统生成"
        );
        assert!(read_comment(Some(&Some(" \n\t".into()))).is_none());
        assert!(read_comment(Some(&None)).is_none());
        assert!(json!(Column::default()).get("comment").is_none());
    }

    #[test]
    fn missing_view_metadata_preserves_columns() {
        for (kind, rows) in [
            (Kind::Mysql, Err(sqlx::Error::RowNotFound)),
            (Kind::Mysql, Ok(vec![])),
            (Kind::Postgres, Ok(vec![("restricted".into(), None)])),
        ] {
            let mut metadata = LineageMetadata {
                kind: "view",
                comment: None,
                columns: vec![Column {
                    name: "id".into(),
                    ..Default::default()
                }],
                dependencies: vec![],
                warning: None,
            };
            metadata.set_dependencies(kind, rows);
            assert!(metadata.warning.is_some());
            assert!(metadata.dependencies.is_empty());
            assert_eq!(metadata.columns[0].name, "id");
        }
    }
}
