#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(test)]
mod connection_tests;
mod db;
mod edits;
mod files;
mod secrets;
mod tunnel;

use db::{Database, Editor, Request};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::Mutex;

type Output<T> = Result<T, String>;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Mysql,
    Postgres,
}

#[derive(Deserialize, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    ca: String,
    cert: String,
    key: String,
    ssh: Option<tunnel::Jump>,
    connect_timeout: u64,
    query_timeout: u64,
    idle_timeout: u64,
    read_only: bool,
    production: bool,
    production_databases: Vec<String>,
}
#[derive(Deserialize, Clone)]
struct Profile {
    id: String,
    kind: Kind,
    host: String,
    port: u16,
    user: String,
    database: String,
    tls: bool,
    remember: bool,
    #[serde(flatten)]
    settings: Settings,
    #[serde(skip)]
    local_port: Option<u16>,
    #[serde(skip)]
    passive: bool,
}
impl std::ops::Deref for Profile {
    type Target = Settings;
    fn deref(&self) -> &Settings {
        &self.settings
    }
}
impl Profile {
    fn timeout(&self) -> u64 {
        if self.connect_timeout == 0 {
            10
        } else {
            self.connect_timeout.clamp(1, 300)
        }
    }
    fn duration(&self) -> Duration {
        Duration::from_secs(if self.query_timeout == 0 {
            90
        } else {
            self.query_timeout.clamp(1, 86400)
        })
    }
    fn production(&self) -> bool {
        self.production || !self.production_databases.is_empty()
    }
    fn validate(&self) -> Output<()> {
        if self.user.is_empty()
            || !tunnel::valid_host(&self.host)
            || self.port == 0
            || self.id.is_empty()
        {
            return Err("请填写有效的主机、端口和用户名".into());
        }
        if self.tls && self.cert.is_empty() != self.key.is_empty() {
            return Err("客户端证书和私钥须成对提供".into());
        }
        Ok(())
    }
}

struct Session {
    profile: Profile,
    password: String,
    pools: Mutex<HashMap<String, Database>>,
    editor: Editor,
    _tunnel: Option<tunnel::Tunnel>,
}
type Sessions = Mutex<HashMap<String, Arc<Session>>>;

impl Session {
    async fn create(mut profile: Profile, password: String) -> Output<(Arc<Self>, Value)> {
        profile.validate()?;
        let tunnel = tunnel::Tunnel::start(&profile).await?;
        profile.local_port = tunnel.as_ref().map(|t| t.port);
        let session = Arc::new(Self {
            profile,
            password,
            pools: Mutex::new(HashMap::new()),
            editor: Editor::default(),
            _tunnel: tunnel,
        });
        let db = session.database("").await?;
        let info = tokio::time::timeout(Duration::from_secs(session.profile.timeout()), db.info())
            .await
            .map_err(|_| "读取服务器信息超时")??;
        Ok((session, info))
    }
    async fn database(&self, target: &str) -> Output<Database> {
        let name = if target.is_empty() {
            &self.profile.database
        } else {
            target
        };
        if let Some(pool) = self.pools.lock().await.get(name) {
            return Ok(pool.clone());
        }
        let pool = Database::open(&self.profile, &self.password, name).await?;
        let mut pools = self.pools.lock().await;
        Ok(pools.entry(name.to_owned()).or_insert(pool).clone())
    }
    async fn handle(&self, database: String, request: Request) -> Output<Value> {
        let p = &self.profile;
        if let Request::Transaction {
            ref op, ref token, ..
        } = request
        {
            if op != "begin" {
                return self.editor.finish(token, &database, op, p.duration()).await;
            }
        }
        match request {
            Request::Query(q) => {
                return self
                    .editor
                    .execute(self.database(&database), &database, p, q)
                    .await
            }
            Request::FetchNext {
                result_id,
                offset,
                size,
            } => {
                return self
                    .editor
                    .fetch_next(&database, &result_id, offset, size)
                    .await
            }
            Request::ReadRows {
                result_id,
                offset,
                size,
            } => {
                return self
                    .editor
                    .read_rows(&database, &result_id, offset, size)
                    .await
            }
            Request::CountRows { result_id, task } => {
                return self
                    .editor
                    .count_rows(self.database(&database), &database, p, &result_id, task)
                    .await
            }
            Request::CloseResult { result_id } => {
                return self.editor.close_result(&database, &result_id).await
            }
            _ => (),
        }
        let db = self.database(&database).await?;
        match request {
            Request::Transaction { token, schema, .. } => {
                return tokio::time::timeout(
                    p.duration(),
                    self.editor.begin(&db, database, token, schema, p),
                )
                .await
                .map_err(|_| "开启事务超时")?
            }
            Request::Commit { production, .. } => {
                if p.read_only {
                    return Err("只读连接不允许提交表格变更".into());
                }
                if p.production() && !production {
                    return Err("请先确认生产环境写入".into());
                }
            }
            _ => (),
        }
        tokio::time::timeout(p.duration(), db.run(request))
            .await
            .map_err(|_| "执行超时，操作结果未知。请刷新核对后再试。".to_string())?
    }
}

#[tauri::command]
async fn connect(
    app: tauri::AppHandle,
    sessions: tauri::State<'_, Sessions>,
    profile: Profile,
    password: Option<String>,
    test: bool,
) -> Output<Value> {
    let password = match password {
        Some(v) => v,
        None if profile.remember => secrets::get(&app, &profile).await?,
        None => String::new(),
    };
    let id = profile.id.clone();
    let (session, info) = Session::create(profile, password).await?;
    if test {
        let listing = session.handle(String::new(), Request::Databases).await;
        session.database("").await?.close().await;
        listing.map_err(|e| format!("认证成功，但无法列出数据库：{e}"))?;
    } else {
        sessions.lock().await.insert(id, session);
    }
    Ok(info)
}

async fn current(sessions: &Sessions, id: &str) -> Output<Arc<Session>> {
    sessions
        .lock()
        .await
        .get(id)
        .cloned()
        .ok_or_else(|| "已断开，请重新连接".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReconnectTimeouts {
    connect_timeout: u64,
    query_timeout: u64,
    idle_timeout: u64,
}

#[tauri::command]
async fn reconnect(
    sessions: tauri::State<'_, Sessions>,
    id: String,
    passive: bool,
    timeouts: Option<ReconnectTimeouts>,
) -> Output<Value> {
    let old = current(&sessions, &id).await?;
    if old.editor.busy().await {
        return Err("请先结束查询或手动事务".into());
    }
    let mut profile = old.profile.clone();
    // Only timeouts may follow global preferences. Keep the authenticated target and protections.
    if let Some(t) = timeouts {
        profile.settings.connect_timeout = t.connect_timeout.clamp(1, 300);
        profile.settings.query_timeout = t.query_timeout.clamp(1, 86400);
        profile.settings.idle_timeout = t.idle_timeout.clamp(1, 86400);
    }
    profile.passive = passive;
    let (session, info) = Session::create(profile, old.password.clone()).await?;
    let mut map = sessions.lock().await;
    if !map.get(&id).is_some_and(|v| Arc::ptr_eq(v, &old)) || old.editor.busy().await {
        return Err("连接已变更，请重试".into());
    }
    old.editor.transfer_results(&session.editor).await;
    map.insert(id, session);
    Ok(info)
}

#[tauri::command]
async fn ping(sessions: tauri::State<'_, Sessions>, id: String) -> Output<()> {
    let s = current(&sessions, &id).await?;
    let db = s.database("").await?;
    tokio::time::timeout(Duration::from_secs(s.profile.timeout()), db.info())
        .await
        .map_err(|_| "检查连接超时")??;
    Ok(())
}
#[tauri::command]
async fn disconnect(sessions: tauri::State<'_, Sessions>, id: String) -> Output<()> {
    let session = sessions.lock().await.remove(&id);
    if let Some(s) = session {
        s.editor.clear().await;
        let pools = std::mem::take(&mut *s.pools.lock().await);
        for (_, db) in pools {
            db.close().await;
        }
    }
    Ok(())
}
#[tauri::command]
async fn cancel_query(
    sessions: tauri::State<'_, Sessions>,
    id: String,
    task: String,
) -> Output<()> {
    current(&sessions, &id).await?.editor.cancel(&task).await
}
#[tauri::command]
async fn run(
    sessions: tauri::State<'_, Sessions>,
    id: String,
    database: String,
    request: Request,
) -> Output<Value> {
    current(&sessions, &id)
        .await?
        .handle(database, request)
        .await
}
fn main() {
    tunnel::askpass();
    tauri::Builder::default()
        .manage(Sessions::default())
        .manage(db::transfer::execute::Transfers::default())
        .invoke_handler(tauri::generate_handler![
            db::transfer::preview_transfer,
            db::transfer::execute::run_transfer,
            db::transfer::execute::cancel_transfer,
            connect,
            disconnect,
            run,
            cancel_query,
            reconnect,
            ping,
            secrets::save_secret,
            files::pick_path,
            files::save_text,
            files::export_table,
            files::export_result,
            files::open_sql
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 Helios")
        .run(|app, event| {
            // Explicitly drop session-owned OpenSSH children before Tauri exits.
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                tauri::async_runtime::block_on(async {
                    let sessions = app.state::<Sessions>();
                    let active = std::mem::take(&mut *sessions.lock().await);
                    for session in active.into_values() {
                        session.editor.clear().await;
                    }
                });
            }
        });
}
