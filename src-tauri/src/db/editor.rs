use super::*;
use sqlparser::{
    ast::{SetExpr, Statement},
    dialect::{MySqlDialect, PostgreSqlDialect},
    parser::Parser,
};
use std::{collections::HashMap, sync::Arc};
mod cache;
mod parameters;
mod results;
mod values;
use parameters::{query_stream, Arguments, Parameter};
use results::{batch_query, row_size, ResultSet};
use tokio::sync::{oneshot, Mutex};
use tokio::time::timeout;

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct Query {
    pub task: String,
    #[serde(rename = "batchSize")]
    pub batch_size: usize,
    pub sql: String,
    pub parameters: Vec<Parameter>,
    #[serde(skip)]
    pub args: Arguments,
    pub confirmed: bool,
    pub analyze: bool,
    pub production: bool,
    pub schema: Option<String>,
    pub transaction: Option<String>,
}

fn dialect(kind: Kind) -> &'static dyn sqlparser::dialect::Dialect {
    match kind {
        Kind::Mysql => &MySqlDialect {},
        Kind::Postgres => &PostgreSqlDialect {},
    }
}

fn columns<R: Row>(row: &R) -> Vec<Column> {
    row.columns()
        .iter()
        .map(|col| Column {
            name: col.name().into(),
            ty: col.type_info().name().into(),
            ..Column::default()
        })
        .collect()
}

fn read_body(body: &SetExpr) -> bool {
    match body {
        SetExpr::Select(s) => s.into.is_none(),
        SetExpr::SetOperation { left, right, .. } => read_body(left) && read_body(right),
        SetExpr::Query(q) => read_query(q),
        SetExpr::Values(_) | SetExpr::Table(_) => true,
        _ => false,
    }
}
fn read_query(q: &sqlparser::ast::Query) -> bool {
    q.locks.is_empty()
        && read_body(&q.body)
        && q.with
            .as_ref()
            .is_none_or(|w| w.cte_tables.iter().all(|c| read_query(&c.query)))
}
// sqlparser stores PostgreSQL's parenthesized ANALYZE in options, but
// EXPLAIN ANALYZE (including MySQL's TREE format) sets the analyze flag.
fn is_analyze(stmt: &Statement) -> bool {
    matches!(stmt, Statement::Explain { analyze, options, .. } if *analyze ||
        options.iter().flatten().any(|opt| opt.name.value.eq_ignore_ascii_case("analyze")
            || opt.name.value.eq_ignore_ascii_case("analyse")))
}
fn read_statement(stmt: &Statement) -> bool {
    match stmt {
        Statement::Query(q) => read_query(q),
        Statement::Explain { statement, .. } => read_statement(statement),
        Statement::ExplainTable { .. } => true,
        _ => stmt.to_string().starts_with("SHOW "),
    }
}
// Manual sessions never accept transaction-control statements, including
// MySQL DDL that can implicitly commit. Read-only sessions also use the
// server's READ ONLY mode, even when the UI has confirmed a script.
fn validate(q: &Query, p: &Profile) -> Output<()> {
    if q.sql.trim().is_empty() {
        return Err("请输入 SQL".into());
    }
    if q.confirmed && p.production() && !q.production {
        return Err("请确认生产环境操作".into());
    }
    let manual = q.transaction.is_some();
    if q.args.is_empty() && !manual && !p.read_only && q.confirmed && !q.analyze {
        return Ok(());
    }
    if q.sql.contains("/*!") || q.sql.contains("/*M!") {
        return Err("当前模式不允许可执行注释".into());
    }
    let dialect = dialect(p.kind);
    let statements =
        Parser::parse_sql(dialect, &q.sql).map_err(|e| format!("无法安全识别 SQL：{e}"))?;
    if statements.is_empty() {
        return Err("未找到可执行语句".into());
    }
    if !q.args.is_empty() && statements.len() != 1 {
        return Err("带参数的查询一次只能执行一条语句".into());
    }
    if q.analyze {
        if !q.confirmed {
            return Err("请先确认实测执行计划".into());
        }
        if !matches!(statements.as_slice(), [stmt @ Statement::Explain { statement, .. }]
            if is_analyze(stmt) && matches!(statement.as_ref(), Statement::Query(query) if read_query(query)))
        {
            return Err("实测执行计划仅支持单条只读查询".into());
        }
        return Ok(());
    }
    for stmt in statements {
        if is_analyze(&stmt) && !q.confirmed {
            return Err("请先确认实测执行计划".into());
        }
        if read_statement(&stmt) {
            continue;
        }
        if p.read_only {
            return Err("只读连接禁止写入".into());
        }
        if !q.confirmed {
            return Err("请先确认该操作".into());
        }
        if manual
            && !matches!(
                stmt,
                Statement::Insert(_) | Statement::Delete(_) | Statement::Update(_)
            )
        {
            return Err("手动事务支持查询和增删改，请使用工具栏提交或回滚".into());
        }
    }
    Ok(())
}

enum Client {
    My(sqlx::pool::PoolConnection<sqlx::MySql>),
    Pg(sqlx::pool::PoolConnection<sqlx::Postgres>),
}
impl Client {
    async fn open(db: &Database, schema: &Option<String>) -> Output<Self> {
        match db {
            Database::My(pool) => {
                let mut c = pool.acquire().await.map_err(err)?;
                c.close_on_drop();
                Ok(Self::My(c))
            }
            Database::Pg(pool) => {
                let mut c = pool.acquire().await.map_err(err)?;
                c.close_on_drop();
                if let Some(name) = schema.as_ref().filter(|s| !s.is_empty()) {
                    sqlx::query("SELECT pg_catalog.set_config('search_path', pg_catalog.quote_ident($1), false)")
                        .bind(name).execute(&mut *c).await.map_err(err)?;
                }
                Ok(Self::Pg(c))
            }
        }
    }
    async fn control(&mut self, sql: &'static str) -> Output<()> {
        match self {
            Self::My(c) => {
                sqlx::raw_sql(sql).execute(&mut **c).await.map_err(err)?;
            }
            Self::Pg(c) => {
                sqlx::raw_sql(sql).execute(&mut **c).await.map_err(err)?;
            }
        }
        Ok(())
    }
    async fn server_id(&mut self) -> Output<u64> {
        match self {
            Self::My(c) => sqlx::query_scalar("SELECT CONNECTION_ID()")
                .fetch_one(&mut **c)
                .await
                .map_err(err),
            Self::Pg(c) => sqlx::query_scalar::<_, i32>("SELECT pg_catalog.pg_backend_pid()")
                .fetch_one(&mut **c)
                .await
                .map(|pid| pid as u64)
                .map_err(err),
        }
    }
    async fn execute(&mut self, sql: &str, args: &Arguments) -> Output<Value> {
        let mut sets = vec![];
        let mut grid = Grid::default();
        let mut bytes = 0;
        let mut omitted = 0;
        // Bound IPC data, never stop draining a running script just because
        // the UI's result budget was reached.
        const MAX_SETS: usize = 512;
        const MAX_BYTES: usize = 32 * 1024 * 1024;
        macro_rules! stream {
            ($c:expr, $cell:ident) => {{
                let mut rows = query_stream!(&mut **$c, sql, args, fetch_many);
                let cell = if args.is_empty() {
                    $cell
                } else {
                    values::$cell
                };
                while let Some(item) = rows.try_next().await.map_err(err)? {
                    match item {
                        Either::Left(_) if sets.len() >= MAX_SETS => omitted += 1,
                        Either::Left(done) => {
                            if grid.columns.is_empty() {
                                grid.affected = done.rows_affected();
                            }
                            sets.push(std::mem::take(&mut grid));
                        }
                        Either::Right(_) if sets.len() >= MAX_SETS => continue,
                        Either::Right(row) => {
                            if grid.columns.is_empty() {
                                grid.columns = columns(&row);
                            }
                            if grid.rows.len() >= 1000 || bytes >= MAX_BYTES {
                                grid.truncated = true;
                                continue;
                            }
                            let values = (0..row.len())
                                .map(|i| cell(&row, i))
                                .collect::<Output<Vec<_>>>()?;
                            bytes += values.iter().flatten().map(String::len).sum::<usize>();
                            if bytes > MAX_BYTES {
                                grid.truncated = true;
                            } else {
                                grid.rows.push(values);
                            }
                        }
                    }
                }
            }};
        }
        match self {
            Self::My(c) => stream!(c, mysql_cell),
            Self::Pg(c) => stream!(c, pg_cell),
        }
        if sets.is_empty() || !grid.columns.is_empty() {
            sets.push(grid)
        }
        Ok(json!({"sets":sets,"omitted":omitted}))
    }
}

struct Transaction {
    name: String,
    schema: Option<String>,
    client: Client,
}

#[derive(Default)]
pub struct Editor {
    results: Mutex<HashMap<String, Arc<ResultSet>>>,
    transactions: Mutex<HashMap<String, Transaction>>,
    running: Mutex<HashMap<String, oneshot::Sender<()>>>,
}
impl Editor {
    pub async fn busy(&self) -> bool {
        !self.running.lock().await.is_empty() || !self.transactions.lock().await.is_empty()
    }
    pub async fn clear(&self) {
        for s in std::mem::take(&mut *self.running.lock().await).into_values() {
            let _ = s.send(());
        }
        self.transactions.lock().await.clear();
        for set in std::mem::take(&mut *self.results.lock().await).into_values() {
            set.stop();
        }
    }
    pub async fn begin(
        &self,
        db: &Database,
        name: String,
        token: String,
        schema: Option<String>,
        p: &Profile,
    ) -> Output<Value> {
        let mut client = Client::open(db, &schema).await?;
        client
            .control(if p.read_only {
                "START TRANSACTION READ ONLY"
            } else {
                "START TRANSACTION"
            })
            .await?;
        let mut tx = self.transactions.lock().await;
        if token.is_empty() || tx.contains_key(&token) {
            return Err("事务编号重复或为空".into());
        }
        tx.insert(
            token,
            Transaction {
                name,
                schema,
                client,
            },
        );
        Ok(Value::Null)
    }
    pub async fn finish(
        &self,
        token: &str,
        name: &str,
        op: &str,
        duration: Duration,
    ) -> Output<Value> {
        let sql = match op {
            "commit" => "COMMIT",
            "rollback" => "ROLLBACK",
            _ => return Err("未知事务操作".into()),
        };
        let mut t = self.take(token, name).await?;
        timeout(duration, t.client.control(sql))
            .await
            .map_err(|_| "事务响应超时，结果未知，请核对数据库")??;
        Ok(Value::Null)
    }
    async fn take(&self, token: &str, name: &str) -> Output<Transaction> {
        let mut tx = self.transactions.lock().await;
        if !tx.get(token).is_some_and(|t| t.name == name) {
            return Err("事务不存在或目标库已变更".into());
        }
        Ok(tx.remove(token).unwrap())
    }
    pub async fn cancel(&self, task: &str) -> Output<()> {
        if let Some(s) = self.running.lock().await.remove(task) {
            return s.send(()).map_err(|_| "该查询已经结束".into());
        }
        let set = self
            .results
            .lock()
            .await
            .get(task)
            .cloned()
            .ok_or("该查询已经结束")?;
        set.stop();
        Ok(())
    }

    pub async fn execute(
        &self,
        database: impl std::future::Future<Output = Output<Database>>,
        name: &str,
        p: &Profile,
        mut q: Query,
    ) -> Output<Value> {
        if q.analyze && q.transaction.is_some() {
            return Err("实测执行计划需要独立只读事务".into());
        }
        if !q.parameters.is_empty() {
            q.args = parameters::prepare(&mut q.sql, p.kind, std::mem::take(&mut q.parameters))?;
        }
        let (signal, mut cancelled) = oneshot::channel();
        {
            let mut running = self.running.lock().await;
            if running.contains_key(&q.task) {
                return Err("查询正在运行".into());
            }
            running.insert(q.task.clone(), signal);
        }
        // Register the stop button before opening a pool for a new target.
        let connection = tokio::select! {
            biased;
            _=&mut cancelled=>Err("查询已停止".into()),
            result=database=>result,
        };
        let result = match connection {
            Ok(db) if batch_query(&q, p.kind) => {
                self.start_result(db, name, p, &q, &mut cancelled).await
            }
            Ok(db) => self.run(&db, name, p, &q, &mut cancelled).await,
            Err(error) => Err(error),
        };
        self.running.lock().await.remove(&q.task);
        result
    }

    async fn run(
        &self,
        db: &Database,
        name: &str,
        p: &Profile,
        q: &Query,
        cancelled: &mut oneshot::Receiver<()>,
    ) -> Output<Value> {
        // Taking ownership before polling the statement prevents reuse after
        // cancellation, a statement failure or a lost response.
        let mut tx = if let Some(token) = &q.transaction {
            self.take(token, name).await?
        } else {
            let client = tokio::select! {
                _=&mut *cancelled=>return Err("查询已停止".into()),
                c=Client::open(db,&q.schema)=>c?,
            };
            Transaction {
                name: name.to_owned(),
                schema: q.schema.clone(),
                client,
            }
        };
        if tx.schema != q.schema {
            return Err("事务模式已变更".into());
        }
        validate(q, p)?;
        let mut pid = None;
        let work = async {
            if q.transaction.is_none() && (q.analyze || p.read_only || !q.confirmed) {
                tx.client.control("START TRANSACTION READ ONLY").await?;
            }
            pid = Some(tx.client.server_id().await?);
            tx.client.execute(&q.sql, &q.args).await
        };
        let reason = tokio::select! {
            _=cancelled=>"查询已停止",
            result=timeout(p.duration(),work)=>match result{
                Ok(value)=>{
                    let result=value?;
                    if let Some(token)=&q.transaction{self.transactions.lock().await.insert(token.clone(),tx);}
                    return Ok(result)
                }
                Err(_)=>"查询超时"
            }
        };
        // Keep the busy connection checked out until the second connection
        // has sent the cancellation, so its ID cannot target the next query.
        let stopped = if let Some(pid) = pid {
            matches!(
                timeout(Duration::from_secs(4), db.interrupt(pid)).await,
                Ok(Ok(true))
            )
        } else {
            true
        };
        let detail = if stopped {
            "已发送停止请求"
        } else {
            "未确认服务器已停止"
        };
        Err(format!(
            "{reason}，{detail}。写入结果请先核对，勿重复提交。"
        ))
    }
}
impl Database {
    async fn interrupt(&self, pid: u64) -> Output<bool> {
        match self {
            Self::Pg(pool) => {
                let mut control = pool.connect_options().connect().await.map_err(err)?;
                sqlx::query_scalar("SELECT pg_catalog.pg_cancel_backend($1)")
                    .bind(pid as i32)
                    .fetch_one(&mut control)
                    .await
                    .map_err(err)
            }
            Self::My(pool) => {
                let mut control = pool.connect_options().connect().await.map_err(err)?;
                sqlx::raw_sql(AssertSqlSafe(format!("KILL QUERY {pid}")))
                    .execute(&mut control)
                    .await
                    .map_err(err)?;
                Ok(true)
            }
        }
    }
}
