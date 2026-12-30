use crate::{Output, Profile};

#[cfg(all(test, target_os = "macos"))]
mod tests;
#[cfg(target_os = "macos")]
mod vault;

#[cfg(target_os = "macos")]
mod mac {
    use super::vault::{Keychain, Vault};
    use crate::Output;
    use security_framework::{
        os::macos::keychain::SecKeychain,
        passwords::{delete_generic_password, get_generic_password},
    };
    use std::{
        fs,
        os::unix::fs::{DirBuilderExt, OpenOptionsExt},
        sync::Mutex,
    };
    use tauri::Manager;

    const LEGACY: &str = "app.helios.database";
    const SERVICE: &str = "app.helios.database.secret-store.v1";
    const MASTER: &str = "local-data-encryption-key";
    const NOT_FOUND: i32 = -25300;

    pub(super) struct Mac;
    fn read(service: &str, account: &str) -> Output<Option<Vec<u8>>> {
        match get_generic_password(service, account) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(format!("无法读取钥匙串，请允许 Helios 访问后重试。{e}")),
        }
    }
    impl Keychain for Mac {
        fn master(&mut self) -> Output<Option<Vec<u8>>> {
            read(SERVICE, MASTER)
        }
        fn create(&mut self, bytes: &[u8]) -> Output<()> {
            // Add only. A racing process must never overwrite the first user's key.
            SecKeychain::default()
                .and_then(|c| c.add_generic_password(SERVICE, MASTER, bytes))
                .map_err(|e| format!("无法创建钥匙串主密钥，请重试。{e}"))
        }
        fn legacy(&mut self, name: &str) -> Output<Option<Vec<u8>>> {
            read(LEGACY, name)
        }
        fn forget(&mut self, name: &str) -> Output<()> {
            match delete_generic_password(LEGACY, name) {
                Ok(()) => Ok(()),
                Err(e) if e.code() == NOT_FOUND => Ok(()),
                Err(e) => Err(format!("未能删除旧版钥匙串记录。{e}")),
            }
        }
    }

    // Serialize first use, migration and edits without blocking Tauri's async workers.
    pub(super) async fn access<T: Send + 'static>(
        app: &tauri::AppHandle,
        operation: impl FnOnce(&mut Vault<Mac>) -> Output<T> + Send + 'static,
    ) -> Output<T> {
        static VAULT: Mutex<Option<Vault<Mac>>> = Mutex::new(None);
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
            let path = dir.join("credentials.sqlite3");
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&dir)
                .and_then(|_| {
                    fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .mode(0o600)
                        .open(&path)
                })
                .map_err(|e| format!("无法创建本地密码库。{e}"))?;
            let db =
                rusqlite::Connection::open(path).map_err(|e| format!("无法打开本地密码库。{e}"))?;
            operation(store.insert(Vault::new(db, Mac)?))
        })
        .await
        .map_err(|_| "密码库任务未能完成")?
    }
}

// Preserve the exact legacy account format, including the TLS and tunnel boundary.
#[cfg(target_os = "macos")]
fn account(p: &Profile) -> String {
    if p.ssh.is_some() || (p.tls && (!p.ca.is_empty() || !p.cert.is_empty())) {
        return serde_json::to_string(&(
            &p.id, p.kind, &p.host, p.port, &p.user, p.tls, &p.ssh, &p.ca, &p.cert, &p.key,
        ))
        .unwrap();
    }
    serde_json::to_string(&(&p.id, p.kind, &p.host, p.port, &p.user, p.tls)).unwrap()
}

#[cfg(target_os = "macos")]
pub async fn get(app: &tauri::AppHandle, profile: &Profile) -> Output<String> {
    let name = account(profile);
    mac::access(app, move |store| store.get(&name)).await
}

#[cfg(not(target_os = "macos"))]
pub async fn get(_: &tauri::AppHandle, _: &Profile) -> Output<String> {
    Err("仅 macOS 支持记住密码".into())
}

#[tauri::command]
pub async fn save_secret(
    app: tauri::AppHandle,
    previous: Option<Profile>,
    profile: Option<Profile>,
    password: Option<String>,
) -> Output<()> {
    #[cfg(target_os = "macos")]
    {
        let old = previous.as_ref().filter(|p| p.remember).map(account);
        let new = profile.as_ref().filter(|p| p.remember).map(account);
        if old == new && (new.is_none() || password.is_none()) {
            return Ok(());
        }
        mac::access(&app, move |store| {
            store.save(old.as_deref(), new.as_deref(), password.as_deref())
        })
        .await
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, previous, password);
        if profile.is_some_and(|p| p.remember) {
            return Err("仅 macOS 支持记住密码".into());
        }
        Ok(())
    }
}
