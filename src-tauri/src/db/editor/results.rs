use super::*;
use cache::{Cache, Cells};
use futures_util::stream::BoxStream;
use sqlparser::tokenizer::{Token, Tokenizer};
use tokio::sync::{mpsc, watch};

const IDLE: Duration = Duration::from_secs(60);
const MAX_BATCH_BYTES: usize = 4 * 1024 * 1024;
const EXPIRED: &str = "读取已停止或空闲超时，已保留获取的行。请重新执行查询以继续读取";

pub(super) fn row_size(row: &[Cell]) -> usize {
    std::mem::size_of_val(row) + row.iter().flatten().map(String::len).sum::<usize>()
}

// Only ordinary, single read queries may outlive the initial IPC request.
// Keep the exact source (including dialect-specific quoting) for the count.
pub(super) fn batch_query(q: &Query, kind: Kind) -> bool {
    if q.batch_size == 0
        || q.transaction.is_some()
        || q.analyze
        || q.task.is_empty()
        || q.sql.contains("/*!")
        || q.sql.contains("/*M!")
    {
        return false;
    }
    let Ok(statements) = Parser::parse_sql(dialect(kind), &q.sql) else {
        return false;
    };
    // Confirmed statements may intentionally change server state (e.g. nextval).
    // Leave those on the original execution path rather than forcing READ ONLY.
    matches!(statements.as_slice(), [Statement::Query(query)] if read_query(query))
        && (!q.confirmed || count_source(&q.sql, kind).is_some())
}

fn count_source(source: &str, kind: Kind) -> Option<&str> {
    // Keep the original bytes for quoted text and dialect-specific escapes.
    // Strip only a real statement terminator, even before a trailing comment.
    let tokens = Tokenizer::new(dialect(kind), source)
        .tokenize_with_location()
        .ok()?;
    let mut sql = source;
    let mut end = false;
    for t in tokens {
        match t.token {
            Token::Whitespace(_) => continue,
            Token::SemiColon if !end => {
                let pos = t.span.start;
                let line_start = source
                    .split_inclusive('\n')
                    .take(pos.line as usize - 1)
                    .map(str::len)
                    .sum::<usize>();
                let (column, ch) = source[line_start..]
                    .char_indices()
                    .nth(pos.column as usize - 1)?;
                if ch != ';' {
                    return None;
                }
                sql = &source[..line_start + column];
                end = true;
            }
            _ if end => return None,
            Token::Assignment => return None,
            Token::Word(word) => {
                let name = word.value.to_ascii_lowercase();
                if matches!(
                    name.as_str(),
                    "nextval"
                        | "setval"
                        | "set_config"
                        | "get_lock"
                        | "release_lock"
                        | "release_all_locks"
                ) || name.starts_with("pg_advisory_")
                    || name.starts_with("pg_try_advisory_")
                {
                    return None;
                }
            }
            _ => (),
        }
    }
    Some(sql)
}

fn count_sql(source: &str, kind: Kind, fields: &[String]) -> Option<String> {
    let sql = count_source(source, kind)?;
    // MySQL requires unique derived-table column names, even for SELECT * joins.
    let mut seen = std::collections::HashSet::new();
    let aliases = if kind == Kind::Mysql
        && fields
            .iter()
            .any(|field| !seen.insert(field.to_lowercase()))
    {
        let names = (0..fields.len())
            .map(|n| format!("c{n}"))
            .collect::<Vec<_>>();
        format!("({})", names.join(","))
    } else {
        String::new()
    };
    let wrapped = format!("SELECT COUNT(*) FROM (\n{sql}\n) AS helios_count{aliases}");
    let statements = Parser::parse_sql(dialect(kind), &wrapped).ok()?;
    matches!(statements.as_slice(), [Statement::Query(query)] if read_query(query))
        .then_some(wrapped)
}

struct Fetch {
    offset: usize,
    size: usize,
    reply: oneshot::Sender<Output<Batch>>,
}

struct Batch {
    columns: Vec<Column>,
    rows: Cells,
    loaded: usize,
    more: bool,
}

pub(super) struct ResultSet {
    name: String,
    schema: Option<String>,
    count: Option<String>,
    args: Arguments,
    fields: Vec<String>,
    cache: Cache,
    next: mpsc::Sender<Fetch>,
    stop: watch::Sender<bool>,
}

impl ResultSet {
    pub(super) fn stop(&self) {
        self.stop.send_replace(true);
    }
    fn live(&self) -> bool {
        !self.next.is_closed() && !*self.stop.borrow()
    }
    async fn fetch(&self, offset: usize, size: usize) -> Output<Batch> {
        let (reply, answer) = oneshot::channel();
        self.next
            .try_send(Fetch {
                offset,
                size: size.clamp(1, 5000),
                reply,
            })
            .map_err(|e| match e {
                mpsc::error::TrySendError::Full(_) => "正在获取数据",
                mpsc::error::TrySendError::Closed(_) => EXPIRED,
            })?;
        answer.await.map_err(|_| EXPIRED)?
    }
}

struct Reader {
    requests: mpsc::Receiver<Fetch>,
    stop: watch::Receiver<bool>,
    cache: Cache,
    duration: Duration,
}

impl Reader {
    // The worker owns both the connection and the borrowing SQLx stream.
    // Waiting for a user never consumes the active query timeout.
    async fn run(
        mut self,
        db: Database,
        mut client: Client,
        pid: u64,
        sql: String,
        args: Arguments,
    ) {
        let complete = match &mut client {
            Client::My(c) => {
                self.pump(
                    query_stream!(&mut **c, sql, &args, fetch),
                    if args.is_empty() {
                        mysql_cell
                    } else {
                        values::mysql_cell
                    },
                )
                .await
            }
            Client::Pg(c) => {
                self.pump(
                    query_stream!(&mut **c, sql, &args, fetch),
                    if args.is_empty() {
                        pg_cell
                    } else {
                        values::pg_cell
                    },
                )
                .await
            }
        };
        if complete {
            return;
        }
        self.requests.close();
        // Don't let the server ID be reused before the interrupt has been sent.
        let _ = timeout(Duration::from_secs(4), db.interrupt(pid)).await;
    }

    async fn pump<R: Row>(
        &mut self,
        mut rows: BoxStream<'_, Result<R, sqlx::Error>>,
        cell: fn(&R, usize) -> Output<Cell>,
    ) -> bool {
        let mut loaded = 0;
        let mut pending = None;
        let mut fields = vec![];
        loop {
            let fetch = tokio::select! {
                biased;
                _ = self.stop.changed() => break,
                next = timeout(IDLE, self.requests.recv()) => match next {
                    Ok(Some(fetch)) => fetch,
                    _ => break,
                }
            };
            if fetch.offset != loaded {
                let _ = fetch.reply.send(Err("结果位置已变更，请勿重复获取".into()));
                continue;
            }
            let read = async {
                let mut batch = Cells::with_capacity(fetch.size);
                let mut bytes = 0;
                if let Some(row) = pending.take() {
                    batch.push(row);
                    bytes += row_size(&batch[0]);
                }
                // Keep a single lookahead row so an exact multiple finishes immediately.
                while let Some(row) = rows.try_next().await.map_err(err)? {
                    if loaded == 0 && fields.is_empty() {
                        fields = columns(&row);
                    }
                    let values = (0..row.len())
                        .map(|i| cell(&row, i))
                        .collect::<Output<Vec<_>>>()?;
                    let size = row_size(&values);
                    if size > 32 * 1024 * 1024 {
                        return Err("单行内容超过 32 MiB，请减少查询字段或截取长文本".into());
                    }
                    if batch.len() == fetch.size
                        || (!batch.is_empty() && bytes + size > MAX_BATCH_BYTES)
                    {
                        pending = Some(values);
                        break;
                    }
                    bytes += size;
                    batch.push(values);
                }
                let more = pending.is_some();
                let mut data = if more || loaded > 0 {
                    self.cache.push(batch).await?
                } else {
                    batch
                };
                let first = loaded == 0;
                loaded += data.len();
                if !first {
                    data.clear();
                }
                Ok(Batch {
                    columns: std::mem::take(&mut fields),
                    rows: data,
                    loaded,
                    more,
                })
            };
            let result = tokio::select! {
                biased;
                _ = self.stop.changed() => Err("已停止获取".into()),
                result = timeout(self.duration, read) => result.unwrap_or_else(|_| Err("查询超时".into())),
            };
            let done = matches!(&result, Ok(batch) if !batch.more);
            let failed = result.is_err();
            let sent = fetch.reply.send(result).is_ok();
            if done {
                return true;
            }
            if failed || !sent {
                break;
            }
        }
        false
    }
}

impl Editor {
    pub(super) async fn start_result(
        &self,
        db: Database,
        name: &str,
        p: &Profile,
        q: &Query,
        cancelled: &mut oneshot::Receiver<()>,
    ) -> Output<Value> {
        validate(q, p)?;
        let open = async {
            let mut client = Client::open(&db, &q.schema).await?;
            client.control("START TRANSACTION READ ONLY").await?;
            let pid = client.server_id().await?;
            Ok::<_, String>((client, pid))
        };
        let (client, pid) = tokio::select! {
            _ = &mut *cancelled => return Err("查询已停止".into()),
            result = timeout(p.duration(), open) => result.map_err(|_| "查询超时")??,
        };
        let (next, requests) = mpsc::channel(1);
        let (stop, stopped) = watch::channel(false);
        let cache = Cache::default();
        let reader = Reader {
            requests,
            stop: stopped,
            cache: cache.clone(),
            duration: p.duration(),
        };
        tokio::spawn(reader.run(db, client, pid, q.sql.clone(), q.args.clone()));
        let mut set = ResultSet {
            name: name.to_owned(),
            schema: q.schema.clone(),
            count: None,
            args: vec![],
            fields: vec![],
            cache,
            next,
            stop,
        };
        let first = tokio::select! {
            _ = cancelled => { set.stop(); return Err("查询已停止".into()); },
            result = set.fetch(0, q.batch_size) => result?,
        };
        let mut grid = json!({
            "columns": first.columns, "rows": first.rows, "loadedRows": first.loaded,
            "truncated": first.more, "hasMore": first.more, "affected": 0, "sql": "", "reason": ""
        });
        if first.more {
            set.fields = first.columns.iter().map(|c| c.name.clone()).collect();
            set.count = count_sql(&q.sql, p.kind, &set.fields);
            if set.count.is_some() {
                set.args = q.args.clone();
            }
            grid["canCount"] = json!(set.count.is_some());
            grid["resultId"] = json!(q.task);
            let mut results = self.results.lock().await;
            if results.contains_key(&q.task) {
                return Err("结果编号重复".into());
            }
            // Leave at least two of each pool's four connections available for
            // catalog reads, transactions and independent counts.
            if results
                .values()
                .filter(|s| s.name == name && s.live())
                .count()
                >= 2
            {
                set.stop();
                return Err("已有两个结果正在读取，请先获取全部或停止其中一个".into());
            }
            results.insert(q.task.clone(), Arc::new(set));
        }
        Ok(json!({"sets":[grid]}))
    }

    async fn result(&self, name: &str, id: &str) -> Output<Arc<ResultSet>> {
        self.results
            .lock()
            .await
            .get(id)
            .filter(|s| s.name == name)
            .cloned()
            .ok_or_else(|| "结果已关闭或连接已变更".into())
    }

    pub async fn fetch_next(
        &self,
        name: &str,
        id: &str,
        offset: usize,
        size: usize,
    ) -> Output<Value> {
        let set = self.result(name, id).await?;
        let batch = set.fetch(offset, size).await?;
        Ok(json!({"loadedRows": batch.loaded, "hasMore": batch.more}))
    }

    pub async fn read_rows(
        &self,
        name: &str,
        id: &str,
        offset: usize,
        size: usize,
    ) -> Output<Value> {
        let set = self.result(name, id).await?;
        tokio::task::spawn_blocking(move || {
            Ok(json!(set.cache.read(offset, size.clamp(1, 5000))?))
        })
        .await
        .map_err(err)?
    }

    pub async fn count_rows(
        &self,
        database: impl std::future::Future<Output = Output<Database>>,
        name: &str,
        p: &Profile,
        id: &str,
        task: String,
    ) -> Output<Value> {
        let set = self.result(name, id).await?;
        let query = Query {
            sql: set.count.clone().ok_or("当前结果不支持独立统计")?,
            args: set.args.clone(),
            schema: set.schema.clone(),
            task,
            ..Default::default()
        };
        let result = self.execute(database, name, p, query).await?;
        let total = result["sets"][0]["rows"][0][0]
            .as_str()
            .ok_or("无法读取总行数")?
            .parse::<u64>()
            .map_err(err)?;
        Ok(json!(total))
    }

    pub async fn export_result(
        &self,
        name: &str,
        id: &str,
        rows: usize,
        format: String,
        out: impl std::io::Write + Send + 'static,
    ) -> Output<u64> {
        let set = self.result(name, id).await?;
        tokio::task::spawn_blocking(move || {
            let mut writer = export::RowWriter::new(out, &format, set.fields.clone())?;
            let mut offset = 0;
            while offset < rows {
                let page = set.cache.read(offset, (rows - offset).min(1024))?;
                if page.is_empty() {
                    return Err("结果行数已变更，请重新导出".into());
                }
                offset += page.len();
                for row in page {
                    writer.write(row)?;
                }
            }
            writer.finish()
        })
        .await
        .map_err(err)?
    }

    pub async fn close_result(&self, name: &str, id: &str) -> Output<Value> {
        let mut results = self.results.lock().await;
        if results.get(id).is_some_and(|set| set.name == name) {
            if let Some(set) = results.remove(id) {
                set.stop();
            }
        }
        Ok(Value::Null)
    }

    pub async fn transfer_results(&self, target: &Editor) {
        let mut results = self.results.lock().await;
        for set in results.values() {
            set.stop();
        }
        *target.results.lock().await = std::mem::take(&mut *results);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_single_reads_can_hold_a_stream() {
        for kind in [Kind::Mysql, Kind::Postgres] {
            let mut request = Query {
                task: "t".into(),
                batch_size: 500,
                ..Default::default()
            };
            for sql in [
                "DELETE FROM t",
                "EXPLAIN SELECT 1",
                "SELECT 1; SELECT 2",
                "SELECT * FROM t FOR UPDATE",
                "SELECT 1 /*! LIMIT 1 */",
                "WITH deleted AS (DELETE FROM t RETURNING id) SELECT * FROM deleted",
            ] {
                request.sql = sql.into();
                assert!(!batch_query(&request, kind), "{sql}");
            }
            request.sql = "SELECT 1 UNION ALL SELECT 2".into();
            assert!(batch_query(&request, kind));
            request.confirmed = true;
            request.sql = "SELECT nextval('orders')".into();
            assert!(!batch_query(&request, kind));
            request.sql = "SELECT 1".into();
            request.transaction = Some("tx".into());
            assert!(!batch_query(&request, kind));
        }
    }

    #[test]
    fn count_preserves_source_and_skips_unsafe_expressions() {
        let sql = "SELECT '中;文' AS v\nUNION SELECT 'nextval' LIMIT 2";
        for kind in [Kind::Mysql, Kind::Postgres] {
            assert_eq!(
                count_sql(&format!("{sql}; -- note ;"), kind, &[]).unwrap(),
                format!("SELECT COUNT(*) FROM (\n{sql}\n) AS helios_count")
            );
            assert!(count_sql("SELECT 1; DELETE FROM t", kind, &[]).is_none());
            assert!(count_sql("SELECT nextval('orders')", kind, &[]).is_none());
            assert!(count_sql("SELECT GET_LOCK('thing', 1)", kind, &[]).is_none());
        }
    }
}
