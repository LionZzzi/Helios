use crate::{Output, Profile};

#[cfg(all(test, any(target_os = "macos", windows)))]
mod tests;
#[cfg(any(target_os = "macos", windows))]
mod vault;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
use macos::Mac as SystemKeys;
#[cfg(windows)]
use windows::Windows as SystemKeys;

#[cfg(any(target_os = "macos", windows))]
fn open_vault(dir: &std::path::Path) -> Output<vault::Vault<SystemKeys>> {
    use std::fs;
    #[cfg(target_os = "macos")]
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

    let mut directory = fs::DirBuilder::new();
    let mut file = fs::OpenOptions::new();
    #[cfg(target_os = "macos")]
    {
        directory.mode(0o700);
        file.mode(0o600);
    }
    let path = dir.join("credentials.sqlite3");
    directory
        .recursive(true)
        .create(dir)
        .and_then(|_| file.create(true).append(true).open(&path))
        .map_err(|e| format!("无法创建本地密码库。{e}"))?;
    let db = rusqlite::Connection::open(path).map_err(vault::storage_error)?;
    vault::Vault::new(db, SystemKeys)
}

// Serialize first use, migration and edits without blocking Tauri's async workers.
#[cfg(any(target_os = "macos", windows))]
async fn access<T: Send + 'static>(
    app: &tauri::AppHandle,
    operation: impl FnOnce(&mut vault::Vault<SystemKeys>) -> Output<T> + Send + 'static,
) -> Output<T> {
    use std::sync::Mutex;
    use tauri::Manager;

    static VAULT: Mutex<Option<vault::Vault<SystemKeys>>> = Mutex::new(None);
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("secrets");
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = VAULT.lock().map_err(|_| "密码库不可用，请重启 Helios")?;
        if let Some(vault) = store.as_mut() {
            return operation(vault);
        }
        operation(store.insert(open_vault(&dir)?))
    })
    .await
    .map_err(|_| "密码库任务未能完成")?
}

// Preserve the exact legacy account format, including the TLS and tunnel boundary.
#[cfg(any(target_os = "macos", windows))]
fn account(p: &Profile) -> String {
    if p.ssh.is_some() || (p.tls && (!p.ca.is_empty() || !p.cert.is_empty())) {
        return serde_json::to_string(&(
            &p.id, p.kind, &p.host, p.port, &p.user, p.tls, &p.ssh, &p.ca, &p.cert, &p.key,
        ))
        .unwrap();
    }
    serde_json::to_string(&(&p.id, p.kind, &p.host, p.port, &p.user, p.tls)).unwrap()
}

#[cfg(any(target_os = "macos", windows))]
pub async fn get(app: &tauri::AppHandle, profile: &Profile) -> Output<String> {
    let name = account(profile);
    access(app, move |store| store.get(&name)).await
}

#[cfg(not(any(target_os = "macos", windows)))]
pub async fn get(_: &tauri::AppHandle, _: &Profile) -> Output<String> {
    Err("仅 macOS 和 Windows 支持记住密码".into())
}

#[tauri::command]
pub async fn save_secret(
    app: tauri::AppHandle,
    previous: Option<Profile>,
    profile: Option<Profile>,
    password: Option<String>,
) -> Output<()> {
    #[cfg(any(target_os = "macos", windows))]
    {
        let old = previous.as_ref().filter(|p| p.remember).map(account);
        let new = profile.as_ref().filter(|p| p.remember).map(account);
        if old == new && (new.is_none() || password.is_none()) {
            return Ok(());
        }
        access(&app, move |store| {
            store.save(old.as_deref(), new.as_deref(), password.as_deref())
        })
        .await
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, previous, password);
        if profile.is_some_and(|p| p.remember) {
            return Err("仅 macOS 和 Windows 支持记住密码".into());
        }
        Ok(())
    }
}
