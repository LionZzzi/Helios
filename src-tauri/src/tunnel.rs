//! Managed OpenSSH forwarding. Only the database endpoint is exposed, on loopback.
use crate::{Output, Profile};
use serde::{Deserialize, Serialize};
#[cfg(not(windows))]
use std::process::Command;
use std::{
    io::{BufRead, BufReader, Read},
    net::TcpListener,
    process::{Child, Stdio},
    time::Duration,
};

#[cfg(windows)]
mod windows;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Jump {
    pub host: String,
    pub port: u16,
    pub user: String,
    #[serde(default)]
    pub key: String,
}

pub struct Tunnel {
    child: Child,
    #[cfg(windows)]
    _job: std::os::windows::io::OwnedHandle,
    pub port: u16,
}
impl Drop for Tunnel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// OpenSSH launches the same binary as a separate askpass process. SSH secrets
// never enter web storage, command-line arguments or the database password field.
pub fn askpass() {
    if std::env::var_os("HELIOS_SSH_PROMPT").is_none() {
        return;
    }
    let prompt = std::env::args().nth(1).unwrap_or_default();
    let confirm = std::env::var("SSH_ASKPASS_PROMPT").is_ok_and(|s| s == "confirm")
        || prompt.contains("yes/no");
    #[cfg(windows)]
    let answered = windows::answer(&prompt, confirm);
    #[cfg(not(windows))]
    let answered = answer(&prompt, confirm);
    std::process::exit(if answered { 0 } else { 1 });
}

#[cfg(not(windows))]
fn answer(prompt: &str, confirm: bool) -> bool {
    let script = if confirm {
        r#"display dialog (system attribute "HELIOS_PROMPT") with title "Helios · 核对 SSH 主机指纹" buttons {"取消", "信任并连接"} default button "取消" cancel button "取消"
return "yes""#
    } else {
        r#"set answer to display dialog (system attribute "HELIOS_PROMPT") with title "Helios · SSH 认证" default answer "" with hidden answer buttons {"取消", "连接"} default button "连接" cancel button "取消"
return text returned of answer"#
    };
    if let Ok(r) = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .env("HELIOS_PROMPT", prompt)
        .output()
    {
        if r.status.success() {
            print!("{}", String::from_utf8_lossy(&r.stdout));
            return true;
        }
    }
    false
}

pub fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_alphanumeric() || ".-_:".contains(c))
}

impl Tunnel {
    pub async fn start(p: &Profile) -> Output<Option<Self>> {
        let Some(jump) = p.ssh.clone() else {
            return Ok(None);
        };
        if !valid_host(&jump.host)
            || !valid_host(&p.host)
            || jump.port == 0
            || jump.user.is_empty()
            || !jump
                .user
                .chars()
                .all(|c| c.is_alphanumeric() || "._-@".contains(c))
            || (!jump.key.is_empty()
                && (!std::path::Path::new(&jump.key).is_absolute()
                    || jump.key.contains(['\n', '\r', '%', '$'])))
        {
            return Err("请检查 SSH 主机、端口、用户名和密钥绝对路径".into());
        }
        let target = if p.host.contains(':') {
            format!("[{}]", p.host)
        } else {
            p.host.clone()
        };
        let target_port = p.port;
        let passive = p.passive;
        let seconds = p.timeout();
        tauri::async_runtime::spawn_blocking(move || {
            let port = TcpListener::bind(("127.0.0.1", 0))
                .and_then(|s| s.local_addr())
                .map_err(|e| e.to_string())?
                .port();
            #[cfg(windows)]
            let mut cmd = windows::ssh(&jump.user)?;
            #[cfg(not(windows))]
            let mut cmd = Command::new("/usr/bin/ssh");
            cmd.args([
                "-F",
                "none",
                "-N",
                "-T",
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "StrictHostKeyChecking=ask",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
                "-o",
                "NumberOfPasswordPrompts=2",
                "-o",
                "PermitLocalCommand=yes",
                "-o",
                "LocalCommand=echo HELIOS_READY",
                "-o",
                &format!("ConnectTimeout={seconds}"),
                "-p",
                &jump.port.to_string(),
                "-l",
                &jump.user,
                "-L",
                &format!("127.0.0.1:{port}:{target}:{target_port}"),
            ]);
            if passive {
                cmd.args(["-o", "BatchMode=yes"])
                    .env("SSH_ASKPASS_REQUIRE", "never")
                    .env_remove("SSH_ASKPASS");
            } else {
                cmd.env("HELIOS_SSH_PROMPT", "1")
                    .env(
                        "SSH_ASKPASS",
                        std::env::current_exe().map_err(|e| e.to_string())?,
                    )
                    .env_remove("SSH_ASKPASS_PROMPT")
                    .env("SSH_ASKPASS_REQUIRE", "force")
                    .env("DISPLAY", "helios");
            }
            #[cfg(test)]
            if let Ok(path) = std::env::var("HELIOS_TEST_KNOWN_HOSTS") {
                cmd.args([
                    "-o",
                    &format!("UserKnownHostsFile={path}"),
                    "-o",
                    "BatchMode=yes",
                ]);
            }
            if !jump.key.is_empty() {
                cmd.args(["-o", "IdentitiesOnly=yes", "-i", &jump.key]);
            }
            cmd.arg("--")
                .arg(jump.host)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let child = cmd.spawn().map_err(|e| format!("无法启动 OpenSSH：{e}"))?;
            #[cfg(windows)]
            let (child, job) = windows::manage(child)?;
            let mut tunnel = Self {
                child,
                port,
                #[cfg(windows)]
                _job: job,
            };
            let output = tunnel.child.stdout.take().unwrap();
            let stderr = tunnel.child.stderr.take().unwrap();
            let (send, recv) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let mut line = String::new();
                let _ = BufReader::new(output).read_line(&mut line);
                let _ = send.send(line);
            });
            let errors = std::thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = stderr.take(8192).read_to_end(&mut buf);
                String::from_utf8_lossy(&buf).trim().to_owned()
            });
            let ready = recv
                .recv_timeout(Duration::from_secs(seconds + 90))
                .map_err(|_| "SSH 认证超时")?;
            if ready.trim() != "HELIOS_READY" {
                drop(tunnel);
                let reason = errors.join().unwrap_or_default();
                if reason.is_empty() {
                    return Err("OpenSSH 在隧道就绪前退出，请检查客户端和跳板机认证设置。".into());
                }
                return Err(format!("SSH 隧道未建立：{reason}"));
            }
            Ok(Some(tunnel))
        })
        .await
        .map_err(|e| e.to_string())?
    }
}
