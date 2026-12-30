//! The OS protects the master key. SQLite holds authenticated ciphertext indexed
//! by an opaque digest of the same endpoint used by the old macOS Keychain items.
use crate::Output;
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
    digest::{digest, SHA256},
    rand::{SecureRandom, SystemRandom},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use zeroize::Zeroizing;

pub(super) trait Keychain {
    // Windows stores the wrapped key in the same transaction as the first password.
    fn master(&mut self, db: &Connection) -> Output<Option<Vec<u8>>>;
    fn create(&mut self, db: &Connection, bytes: &[u8]) -> Output<()>;
    fn legacy(&mut self, _: &str) -> Output<Option<Vec<u8>>> {
        Ok(None)
    }
    fn forget(&mut self, _: &str) -> Output<()> {
        Ok(())
    }
}

pub(super) struct Vault<K> {
    pub(super) db: Connection,
    pub(super) keys: K,
    key: Option<LessSafeKey>,
}

pub(super) fn storage_error(error: rusqlite::Error) -> String {
    format!("无法访问本地密码库。{error}")
}

const INVALID: &str = "密码库损坏或主密钥不匹配，已保留原数据。请检查本机密钥和密码库。";
const KEY_CHECK: &str = "helios-key-check-v1";

fn random(bytes: &mut [u8]) -> Output<()> {
    SystemRandom::new()
        .fill(bytes)
        .map_err(|_| "无法生成安全随机数".into())
}

fn seal(key: &LessSafeKey, name: &str, value: &[u8]) -> Output<Vec<u8>> {
    let mut nonce = [0; NONCE_LEN];
    random(&mut nonce)?;
    let mut buffer = value.to_vec();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(name.as_bytes()),
        &mut buffer,
    )
    .map_err(|_| "无法加密连接密码")?;
    buffer.extend_from_slice(&nonce);
    Ok(buffer)
}

fn open(key: &LessSafeKey, name: &str, mut bytes: Vec<u8>) -> Output<String> {
    let n = bytes.len().checked_sub(NONCE_LEN).ok_or(INVALID)?;
    let nonce = Nonce::try_assume_unique_for_key(&bytes[n..]).map_err(|_| INVALID)?;
    let len = key
        .open_in_place(nonce, Aad::from(name.as_bytes()), &mut bytes[..n])
        .map_err(|_| INVALID)?
        .len();
    bytes.truncate(len);
    String::from_utf8(bytes).map_err(|_| INVALID.into())
}

fn read(db: &Connection, id: &[u8]) -> Output<Option<Vec<u8>>> {
    db.query_row("SELECT sealed FROM passwords_v1 WHERE id=?1", [id], |row| {
        row.get(0)
    })
    .optional()
    .map_err(storage_error)
}

// An authenticated empty record guards even the first write after relaunch.
// Never mint a replacement key when existing data cannot be opened.
fn unlock<'a, K: Keychain>(
    db: &Connection,
    keys: &mut K,
    cached: &'a mut Option<LessSafeKey>,
) -> Output<&'a LessSafeKey> {
    let check = read(db, &[])?;
    if let Some(bytes) = &check {
        if let Some(key) = cached {
            // A first write can roll back after caching a key, and another
            // process can then initialize the vault with a different key.
            open(key, KEY_CHECK, bytes.clone())?;
            return Ok(key);
        }
    }
    if check.is_none()
        && db
            .query_row("SELECT EXISTS(SELECT 1 FROM passwords_v1)", [], |row| {
                row.get::<_, bool>(0)
            })
            .map_err(storage_error)?
    {
        return Err(INVALID.into());
    }
    let raw = match keys.master(db)? {
        Some(raw) => Zeroizing::new(raw),
        None if check.is_none() => {
            let mut fresh = Zeroizing::new(vec![0; AES_256_GCM.key_len()]);
            random(&mut fresh)?;
            keys.create(db, &fresh)?;
            fresh
        }
        None => return Err("缺少主密钥，已保留原密码库。请恢复原主密钥后重试。".into()),
    };
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &raw).map_err(|_| INVALID)?);
    if let Some(bytes) = check {
        open(&key, KEY_CHECK, bytes)?;
    } else {
        let sealed = seal(&key, KEY_CHECK, &[])?;
        db.execute(
            "INSERT INTO passwords_v1 (id, sealed) VALUES (X'', ?1)",
            [sealed],
        )
        .map_err(storage_error)?;
    }
    Ok(cached.insert(key))
}

impl<K: Keychain> Vault<K> {
    pub(super) fn new(db: Connection, keys: K) -> Output<Self> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS passwords_v1 (
            id BLOB PRIMARY KEY NOT NULL, sealed BLOB NOT NULL,
            legacy_pending INTEGER NOT NULL DEFAULT 0
        ) WITHOUT ROWID;",
        )
        .map_err(storage_error)?;
        Ok(Self {
            db,
            keys,
            key: None,
        })
    }

    // A crash or a denied deletion can leave both copies. Never make a normal
    // reconnect ask again, but retry cleanup on the next edit or removal.
    fn cleanup(&mut self, name: &str) -> Output<()> {
        self.keys.forget(name)?;
        let id = digest(&SHA256, name.as_bytes());
        self.db
            .execute(
                "UPDATE passwords_v1 SET legacy_pending=0 WHERE id=?1",
                [id.as_ref()],
            )
            .map_err(storage_error)?;
        Ok(())
    }

    pub(super) fn get(&mut self, name: &str) -> Output<String> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let id = digest(&SHA256, name.as_bytes());
        if let Some(bytes) = read(&tx, id.as_ref())? {
            let key = unlock(&tx, &mut self.keys, &mut self.key)?;
            return open(key, name, bytes);
        }
        let bytes = self
            .keys
            .legacy(name)?
            .ok_or("没有找到已保存的密码，请编辑连接并重新输入。")?;
        let password = String::from_utf8(bytes).map_err(|_| "旧版钥匙串中的密码无效")?;
        let key = unlock(&tx, &mut self.keys, &mut self.key)?;
        let sealed = seal(key, name, password.as_bytes())?;
        tx.execute(
            "INSERT INTO passwords_v1 VALUES (?1, ?2, 1)",
            params![id.as_ref(), sealed],
        )
        .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        // Delete the old entry only once the encrypted copy is durable.
        if let Err(error) = self.cleanup(name) {
            eprintln!("已迁移密码，旧条目将在下次编辑密码时重新清理。{error}");
        }
        Ok(password)
    }

    pub(super) fn save(
        &mut self,
        old: Option<&str>,
        new: Option<&str>,
        password: Option<&str>,
    ) -> Output<()> {
        if old == new && (password.is_none() || new.is_none()) {
            return Ok(());
        }
        if new.is_some() && password.is_none() {
            return Err("目标已更改，请重新输入密码".into());
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let old_id = old.map(|name| digest(&SHA256, name.as_bytes()));
        let mut legacy = None;
        if let (Some(name), Some(id)) = (old, old_id) {
            match tx
                .query_row(
                    "SELECT legacy_pending FROM passwords_v1 WHERE id=?1",
                    [id.as_ref()],
                    |row| row.get::<_, bool>(0),
                )
                .optional()
                .map_err(storage_error)?
            {
                // A migrated copy exists, so a failed edit can safely roll back.
                Some(true) => self.keys.forget(name)?,
                Some(false) => (),
                None => legacy = Some(name),
            }
        }
        if let (Some(name), Some(value)) = (new, password) {
            let key = unlock(&tx, &mut self.keys, &mut self.key)?;
            let id = digest(&SHA256, name.as_bytes());
            let sealed = seal(key, name, value.as_bytes())?;
            tx.execute(
                "INSERT OR REPLACE INTO passwords_v1 VALUES (?1, ?2, ?3)",
                params![id.as_ref(), sealed, legacy == new],
            )
            .map_err(storage_error)?;
        }
        if let Some(id) = old_id.filter(|_| old != new) {
            tx.execute("DELETE FROM passwords_v1 WHERE id=?1", [id.as_ref()])
                .map_err(storage_error)?;
        }
        tx.commit().map_err(storage_error)?;
        if let Some(name) = legacy {
            self.cleanup(name)?;
        }
        Ok(())
    }
}
