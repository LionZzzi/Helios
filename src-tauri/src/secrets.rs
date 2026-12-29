use crate::{Output, Profile};

#[cfg(target_os = "macos")]
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};

const SERVICE: &str = "app.helios.database";
// Bind a keychain entry to an endpoint. Editing the host must never send the old
// secret to a different server, including after a TLS downgrade.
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
pub fn get(profile: &Profile) -> Output<String> {
    let bytes = get_generic_password(SERVICE, &account(profile))
        .map_err(|e| format!("无法读取钥匙串，请编辑连接并重新输入密码。{e}"))?;
    String::from_utf8(bytes).map_err(|_| "钥匙串中的密码无效".into())
}

#[cfg(not(target_os = "macos"))]
pub fn get(_: &Profile) -> Output<String> {
    Err("仅 macOS 支持记住密码".into())
}

#[tauri::command]
pub async fn save_secret(
    previous: Option<Profile>,
    profile: Option<Profile>,
    password: Option<String>,
) -> Output<()> {
    let old = previous.filter(|p| p.remember).as_ref().map(account);
    let new = profile.filter(|p| p.remember).as_ref().map(account);
    #[cfg(target_os = "macos")]
    {
        if let Some(key) = &new {
            if let Some(value) = password {
                set_generic_password(SERVICE, key, value.as_bytes())
                    .map_err(|e| format!("写入钥匙串失败：{e}"))?;
            } else if old != new {
                return Err("目标已更改，请重新输入密码".into());
            }
        }
        if old != new {
            if let Some(key) = &old {
                if let Err(e) = delete_generic_password(SERVICE, key) {
                    // errSecItemNotFound: already removed in Keychain Access.
                    if e.code() != -25300 {
                        return Err(format!("删除钥匙串记录失败：{e}"));
                    }
                }
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    if new.is_some() {
        return Err("仅 macOS 支持记住密码".into());
    }
    Ok(())
}
