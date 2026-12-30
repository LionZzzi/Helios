use super::vault::Keychain;
use crate::Output;
use security_framework::{
    os::macos::keychain::SecKeychain,
    passwords::{delete_generic_password, get_generic_password},
};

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
    fn master(&mut self, _: &rusqlite::Connection) -> Output<Option<Vec<u8>>> {
        read(SERVICE, MASTER)
    }
    fn create(&mut self, _: &rusqlite::Connection, bytes: &[u8]) -> Output<()> {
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
