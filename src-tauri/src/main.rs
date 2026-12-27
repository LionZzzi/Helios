#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod edits;
#[cfg(test)]
mod postgres_demo_tests;
mod secrets;

use db::{Database, Request};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::Mutex;

type Output<T> = Result<T, String>;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Mysql,
    Postgres,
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
}

struct Session {
    profile: Profile,
    password: String,
    pools: Mutex<HashMap<String, Database>>,
}

type Sessions = Mutex<HashMap<String, Arc<Session>>>;

impl Session {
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
}

#[tauri::command]
async fn connect(
    sessions: tauri::State<'_, Sessions>,
    profile: Profile,
    password: Option<String>,
    test: bool,
) -> Output<()> {
    if profile.user.is_empty()
        || profile.host.is_empty()
        || profile.port == 0
        || profile.id.is_empty()
    {
        return Err("请填写主机、端口和用户名".into());
    }
    let password = match password {
        Some(value) => value,
        None if profile.remember => secrets::get(&profile)?,
        None => String::new(),
    };
    let id = profile.id.clone();
    let session = Session {
        profile,
        password,
        pools: Mutex::new(HashMap::new()),
    };
    let db = session.database("").await?;
    if test {
        db.close().await;
    } else {
        sessions.lock().await.insert(id, Arc::new(session));
    }
    Ok(())
}

#[tauri::command]
async fn disconnect(sessions: tauri::State<'_, Sessions>, id: String) -> Output<()> {
    let session = sessions.lock().await.remove(&id);
    if let Some(session) = session {
        let pools = std::mem::take(&mut *session.pools.lock().await);
        for (_, db) in pools {
            db.close().await;
        }
    }
    Ok(())
}

#[tauri::command]
async fn run(
    sessions: tauri::State<'_, Sessions>,
    id: String,
    database: String,
    request: Request,
) -> Output<serde_json::Value> {
    let session = sessions
        .lock()
        .await
        .get(&id)
        .cloned()
        .ok_or("已断开，请重新连接")?;
    let db = session.database(&database).await?;
    tokio::time::timeout(Duration::from_secs(90), db.run(request))
        .await
        .map_err(|_| "执行超时，操作结果未知。请刷新核对后再试。".to_string())?
}

fn main() {
    tauri::Builder::default()
        .manage(Sessions::default())
        .invoke_handler(tauri::generate_handler![
            connect,
            disconnect,
            run,
            secrets::save_secret
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 Helios");
}
