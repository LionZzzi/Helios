use super::vault::{storage_error, Keychain};
use crate::Output;
use rusqlite::{Connection, OptionalExtension};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};
use zeroize::Zeroize;

pub(super) struct Windows;

// Only the wrapped key is stored. DPAPI uses the current Windows user, never
// CRYPTPROTECT_LOCAL_MACHINE, which would grant access to other local accounts.
impl Keychain for Windows {
    fn master(&mut self, db: &Connection) -> Output<Option<Vec<u8>>> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS windows_key_v1 (
                id INTEGER PRIMARY KEY CHECK (id = 1), wrapped BLOB NOT NULL
            );",
        )
        .map_err(storage_error)?;
        let wrapped: Option<Vec<u8>> = db
            .query_row("SELECT wrapped FROM windows_key_v1 WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(storage_error)?;
        wrapped
            .map(|bytes| dpapi(&bytes, Operation::Unprotect))
            .transpose()
    }

    fn create(&mut self, db: &Connection, bytes: &[u8]) -> Output<()> {
        let wrapped = dpapi(bytes, Operation::Protect)?;
        db.execute("INSERT INTO windows_key_v1 VALUES (1, ?1)", [wrapped])
            .map_err(storage_error)?;
        Ok(())
    }
}

enum Operation {
    Protect,
    Unprotect,
}

fn dpapi(bytes: &[u8], operation: Operation) -> Output<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| "密码库主密钥长度无效")?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI only reads input for the duration of the call. No description,
    // optional entropy or interactive prompt is requested.
    let success = unsafe {
        match operation {
            Operation::Protect => CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            ),
            Operation::Unprotect => CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            ),
        }
    };
    if success == 0 {
        let error = std::io::Error::last_os_error();
        return Err(format!(
            "Windows 无法保护或读取主密钥，请确认使用原 Windows 账户。已保留原密码库。{error}"
        ));
    }
    if output.pbData.is_null() {
        return Err("Windows 未返回有效的主密钥数据".into());
    }
    // SAFETY: on success the caller owns cbData bytes allocated by DPAPI.
    // Wipe the OS buffer before releasing it. Vault zeroizes the returned key.
    unsafe {
        let buffer = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let result = buffer.to_vec();
        buffer.zeroize();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}
