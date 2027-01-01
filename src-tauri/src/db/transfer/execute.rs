use super::{Database, Kind, Output, Pair, Plan, Route, Sessions, Spec};
use crate::db::{err, pg_cell, Cell};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{pool::PoolConnection, AssertSqlSafe, Connection, MySql, Postgres, Row};
use std::sync::Mutex;
use tauri::ipc::Channel;
use tokio::{sync::watch, time::timeout};

#[derive(Default)]
pub(crate) struct Transfers(Mutex<Option<(String, watch::Sender<bool>)>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Job {
    id: String,
    route: Route,
    tables: Vec<Spec>,
    batch_size: usize,
    production: bool,
}

#[derive(Serialize, Default, Clone)]
pub(crate) struct Progress {
    index: usize,
    stage: &'static str,
    created: bool,
    read: u64,
    committed: u64,
    error: String,
}

struct Run<'a> {
    cancel: watch::Receiver<bool>,
    emit: &'a (dyn Fn(Progress) + Sync),
    status: Progress,
}

impl Run<'_> {
    fn stage(&mut self, stage: &'static str) {
        self.status.stage = stage;
        (self.emit)(self.status.clone());
    }
    fn check(&self) -> Output<()> {
        if *self.cancel.borrow() {
            Err("已停止传输".into())
        } else {
            Ok(())
        }
    }
}

enum Writer {
    My(PoolConnection<MySql>),
    Pg(PoolConnection<Postgres>),
}

impl Writer {
    async fn open(db: &Database) -> Output<Self> {
        match db {
            Database::My(pool) => {
                let mut conn = pool.acquire().await.map_err(err)?;
                conn.close_on_drop();
                mysql_settings(&mut conn).await?;
                Ok(Self::My(conn))
            }
            Database::Pg(pool) => {
                let mut conn = pool.acquire().await.map_err(err)?;
                conn.close_on_drop();
                pg_settings(&mut conn).await?;
                Ok(Self::Pg(conn))
            }
        }
    }

    async fn create(&mut self, sql: &str) -> Output<()> {
        match self {
            Self::My(c) => sqlx::raw_sql(AssertSqlSafe(sql))
                .execute(&mut **c)
                .await
                .map_err(err)
                .map(|_| ()),
            Self::Pg(c) => sqlx::raw_sql(AssertSqlSafe(sql))
                .execute(&mut **c)
                .await
                .map_err(err)
                .map(|_| ()),
        }
    }

    async fn insert(&mut self, plan: &Plan, rows: &[Vec<Cell>], dst: &str) -> Output<()> {
        macro_rules! write_rows {
            ($k:expr,$tx:ident) => {{
                let mut query =
                    sqlx::query(AssertSqlSafe(plan.statement($k, rows.len()))).persistent(false);
                for cell in rows.iter().flatten() {
                    query = query.bind(cell.as_deref());
                }
                let count = query.execute(&mut *$tx).await.map_err(err)?.rows_affected();
                if count != rows.len() as u64 {
                    return Err("实际写入行数与计划不符，已停止当前批次".into());
                }
            }};
        }
        match self {
            Self::My(conn) => {
                let mut tx = conn.begin().await.map_err(err)?;
                write_rows!(Kind::Mysql, tx);
                tx.commit().await.map_err(unknown_commit)
            }
            Self::Pg(conn) => {
                let mut tx = conn.begin().await.map_err(err)?;
                write_rows!(Kind::Postgres, tx);
                // Newly created identity columns have their own sequences. Never
                // change sequences on an existing append destination.
                for name in &plan.sequences {
                    let column = Kind::Postgres.quote(name);
                    let sql=format!("SELECT pg_catalog.setval(pg_catalog.pg_get_serial_sequence($1, $2)::regclass, MAX({column})) FROM {dst} HAVING MAX({column}) > 0");
                    sqlx::query(AssertSqlSafe(sql))
                        .bind(dst)
                        .bind(name)
                        .execute(&mut *tx)
                        .await
                        .map_err(err)?;
                }
                tx.commit().await.map_err(unknown_commit)
            }
        }
    }
}

fn unknown_commit(e: sqlx::Error) -> String {
    format!("提交结果未知，请核对目标表后再试。{e}")
}

// Binary fields are projected as HEX in the SELECT. Decode all other values
// as UTF-8 without applying the grid's display-only 0x formatting to NULs.
fn transfer_cell(row: &sqlx::mysql::MySqlRow, i: usize) -> Output<Cell> {
    row.try_get_unchecked::<Option<&[u8]>, _>(i)
        .map_err(err)?
        .map(|bytes| std::str::from_utf8(bytes).map(str::to_owned).map_err(err))
        .transpose()
}

async fn mysql_settings(conn: &mut sqlx::MySqlConnection) -> Output<()> {
    sqlx::query("SET SESSION time_zone = '+00:00', SESSION sql_mode = CONCAT_WS(',', NULLIF(@@sql_mode, ''), 'STRICT_ALL_TABLES', 'NO_AUTO_VALUE_ON_ZERO')")
        .execute(conn).await.map_err(err)?;
    Ok(())
}

async fn transfer_table(
    pair: &Pair,
    job: &Job,
    spec: &Spec,
    plan: &Plan,
    run: &mut Run<'_>,
) -> Output<()> {
    let route = &job.route;
    let src = pair.source.database(&route.from.database).await?;
    let dst = pair.target.database(&route.to.database).await?;
    let read_timeout = pair.source.profile.duration();
    let write_timeout = pair.target.profile.duration();
    let mut writer = timeout(write_timeout, Writer::open(&dst))
        .await
        .map_err(|_| "连接目标库超时")??;
    run.check()?;
    if !plan.ddl.is_empty() {
        run.stage("creating");
        timeout(write_timeout, writer.create(&plan.ddl))
            .await
            .map_err(|_| "建表超时，结果未知，请核对目标库")??;
        run.status.created = true;
    }
    if plan.read_sql.is_empty() {
        return Ok(());
    }
    let k = dst.kind();
    let path = format!("{}.{}", k.quote(&route.to.schema), k.quote(&spec.target));
    let size = job.batch_size.min(60_000 / plan.types.len()).max(1);
    run.stage("writing");
    macro_rules! stream {
        ($pool:expr, $cell:ident, $init:expr) => {{
            let mut reader=$pool.acquire().await.map_err(err)?;
            reader.close_on_drop();
            timeout(read_timeout,$init(&mut *reader)).await.map_err(|_|"初始化源连接超时")??;
            let mut rows=sqlx::raw_sql(AssertSqlSafe(plan.read_sql.as_str())).fetch(&mut *reader);
            let mut batch=Vec::with_capacity(size);
            let mut bytes=0;
            loop {
                run.check()?;
                let next=tokio::select!{
                    _=run.cancel.changed()=>return Err("已停止传输".into()),
                    r=timeout(read_timeout,rows.try_next())=>r.map_err(|_|"读取源表超时")?.map_err(err)?,
                };
                if let Some(row)=next.as_ref() {
                    let cells=(0..plan.types.len()).map(|i|$cell(row,i)).collect::<Output<Vec<_>>>()?;
                    bytes+=cells.iter().flatten().map(String::len).sum::<usize>();
                    batch.push(cells);
                    run.status.read+=1;
                }
                if !batch.is_empty() && (next.is_none() || batch.len()>=size || bytes>=4*1024*1024) {
                    run.check()?;
                    // A stop request may interrupt reading, never an in-flight COMMIT.
                    timeout(write_timeout,writer.insert(plan,&batch,&path)).await
                        .map_err(|_|"写入超时，本批次结果未知，请核对目标表")??;
                    run.status.committed+=batch.len() as u64;
                    run.stage("writing");
                    batch.clear();
                    bytes=0;
                }
                if next.is_none(){break;}
            }
        }}
    }
    match src {
        Database::My(pool) => stream!(pool, transfer_cell, mysql_settings),
        Database::Pg(pool) => stream!(pool, pg_cell, pg_settings),
    }
    Ok(())
}

async fn pg_settings(conn: &mut sqlx::PgConnection) -> Output<()> {
    sqlx::query("SET TIME ZONE 'UTC'")
        .execute(conn)
        .await
        .map_err(err)?;
    Ok(())
}

async fn execute(pair: &Pair, job: &Job, run: &mut Run<'_>) -> Output<Vec<Progress>> {
    if pair.target.profile.production() && !job.production {
        return Err("请先确认生产环境写入".into());
    }
    if job.tables.is_empty() || !(1..=5000).contains(&job.batch_size) {
        return Err("请选择表并设置有效的批次大小".into());
    }
    pair.validate(&job.tables)?;
    let wait = pair
        .source
        .profile
        .duration()
        .max(pair.target.profile.duration());
    let mut plans = Vec::new();
    // Reject obsolete or changed mappings before the first write.
    for (index, spec) in job.tables.iter().enumerate() {
        run.status = Progress {
            index,
            ..Default::default()
        };
        run.stage("checking");
        let plan = tokio::select! {
            biased;
            _=run.cancel.changed()=>{
                run.status.error="已停止传输，尚未写入目标库".into();
                run.stage("cancelled");
                return Ok(vec![run.status.clone()]);
            }
            plan=timeout(wait,pair.prepare(&job.route,spec))=>plan
                .map_err(|_| "检查表结构超时")?
                .map_err(|e|format!("{} 预检失败：{e}",spec.source))?,
        };
        if !plan.errors.is_empty() {
            return Err(plan.errors.join("；"));
        }
        if spec.stamp.as_ref() != Some(&plan.stamp) {
            return Err(format!("{} 的连接或字段已改变，请重新预览", spec.source));
        }
        plans.push(plan);
    }
    let mut results = Vec::new();
    for (index, (spec, plan)) in job.tables.iter().zip(&plans).enumerate() {
        run.status = Progress {
            index,
            ..Default::default()
        };
        let outcome = if run.check().is_err() {
            Err("已停止传输".into())
        } else {
            transfer_table(pair, job, spec, plan, run).await
        };
        if let Err(e) = outcome {
            let cancelled = e == "已停止传输";
            run.status.error = e;
            run.stage(if cancelled { "cancelled" } else { "failed" });
            results.push(run.status.clone());
            break;
        }
        run.stage("done");
        results.push(run.status.clone());
    }
    Ok(results)
}

#[tauri::command]
pub(crate) async fn run_transfer(
    sessions: tauri::State<'_, Sessions>,
    transfers: tauri::State<'_, Transfers>,
    job: Job,
    progress: Channel<Progress>,
) -> Output<Vec<Progress>> {
    let (send, cancel) = watch::channel(false);
    {
        let mut active = transfers.0.lock().unwrap();
        if active.is_some() {
            return Err("已有数据传输正在进行".into());
        }
        *active = Some((job.id.clone(), send));
    }
    let mut run = Run {
        cancel,
        emit: &|p| {
            let _ = progress.send(p);
        },
        status: Progress::default(),
    };
    let result = match Pair::open(&sessions, &job.route).await {
        Ok(pair) => execute(&pair, &job, &mut run).await,
        Err(e) => Err(e),
    };
    *transfers.0.lock().unwrap() = None;
    result
}

#[tauri::command]
pub(crate) fn cancel_transfer(transfers: tauri::State<'_, Transfers>, id: String) {
    if let Some((task, send)) = transfers.0.lock().unwrap().as_ref() {
        if task == &id {
            send.send_replace(true);
        }
    }
}

#[cfg(test)]
mod live;
