use crate::Output;
use std::{
    ffi::OsString,
    io::{self, Write},
    mem::size_of,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::PathBuf,
    process::{Child, Command},
    ptr::{null, null_mut},
};
use windows_sys::{
    w,
    Win32::{
        Foundation::{ERROR_SUCCESS, MAX_PATH},
        Security::Credentials::{
            CredUIPromptForCredentialsW, CREDUI_FLAGS_ALWAYS_SHOW_UI, CREDUI_FLAGS_DO_NOT_PERSIST,
            CREDUI_FLAGS_GENERIC_CREDENTIALS, CREDUI_FLAGS_KEEP_USERNAME, CREDUI_INFOW,
            CREDUI_MAX_MESSAGE_LENGTH, CREDUI_MAX_USERNAME_LENGTH, CRED_MAX_CREDENTIAL_BLOB_SIZE,
        },
        System::{
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            SystemInformation::GetSystemDirectoryW,
            Threading::CREATE_NO_WINDOW,
        },
        UI::WindowsAndMessaging::{
            MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO,
        },
    },
};
use zeroize::Zeroizing;

pub(super) fn ssh(user: &str) -> Output<Command> {
    // Never search the working directory or PATH for an executable handling credentials.
    let mut dir = [0u16; MAX_PATH as usize + 1];
    // SAFETY: the supplied length is the capacity in UTF-16 code units.
    let len = unsafe { GetSystemDirectoryW(dir.as_mut_ptr(), dir.len() as u32) } as usize;
    if len == 0 || len >= dir.len() {
        return Err("无法定位 Windows 系统目录".into());
    }
    let path = PathBuf::from(OsString::from_wide(&dir[..len])).join(r"OpenSSH\ssh.exe");
    if !path.is_file() {
        return Err(
            "未找到 Windows OpenSSH 客户端，请在系统设置的“可选功能”中安装 OpenSSH 客户端。".into(),
        );
    }
    let mut cmd = Command::new(path);
    cmd.creation_flags(CREATE_NO_WINDOW)
        .env("HELIOS_SSH_USER", user);
    Ok(cmd)
}

// Closing the job also stops outstanding askpass windows on timeout or app exit.
pub(super) fn manage(mut child: Child) -> Output<(Child, OwnedHandle)> {
    match assign_job(&child) {
        Ok(job) => Ok((child, job)),
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!("无法管理 OpenSSH 进程。{error}"))
        }
    }
}

fn assign_job(child: &Child) -> io::Result<OwnedHandle> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: CreateJobObjectW returns a new non-inheritable handle or NULL.
    // OwnedHandle closes it exactly once. Both handles and limits live through the calls.
    unsafe {
        let raw = CreateJobObjectW(null(), null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

pub(super) fn answer(prompt: &str, confirm: bool) -> bool {
    let message: Vec<u16> = prompt.encode_utf16().chain([0]).collect();
    if confirm {
        // SAFETY: the strings are NUL-terminated and valid until the modal dialog closes.
        let choice = unsafe {
            MessageBoxW(
                null_mut(),
                message.as_ptr(),
                w!("Helios · 核对 SSH 主机指纹"),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND,
            )
        };
        return choice == IDYES && writeln!(io::stdout(), "yes").is_ok();
    }
    let Ok(user) = std::env::var("HELIOS_SSH_USER") else {
        return false;
    };
    let mut name = [0u16; CREDUI_MAX_USERNAME_LENGTH as usize + 1];
    if user.encode_utf16().count() >= name.len()
        || message.len() > CREDUI_MAX_MESSAGE_LENGTH as usize + 1
    {
        return false;
    }
    for (dst, unit) in name.iter_mut().zip(user.encode_utf16()) {
        *dst = unit;
    }
    let info = CREDUI_INFOW {
        cbSize: size_of::<CREDUI_INFOW>() as u32,
        pszMessageText: message.as_ptr(),
        pszCaptionText: w!("Helios · SSH 认证"),
        ..Default::default()
    };
    let mut password = Zeroizing::new([0u16; CRED_MAX_CREDENTIAL_BLOB_SIZE as usize / 2 + 1]);
    // SAFETY: CredUI receives NUL-terminated UTF-16 strings and writable arrays
    // with sizes in code units. The SSH password/passphrase is never persisted.
    let status = unsafe {
        CredUIPromptForCredentialsW(
            &info,
            w!("Helios SSH"),
            null(),
            0,
            name.as_mut_ptr(),
            name.len() as u32,
            password.as_mut_ptr(),
            password.len() as u32,
            null_mut(),
            CREDUI_FLAGS_GENERIC_CREDENTIALS
                | CREDUI_FLAGS_ALWAYS_SHOW_UI
                | CREDUI_FLAGS_DO_NOT_PERSIST
                | CREDUI_FLAGS_KEEP_USERNAME,
        )
    };
    if status != ERROR_SUCCESS {
        return false;
    }
    let Some(len) = password.iter().position(|&unit| unit == 0) else {
        return false;
    };
    let Ok(text) = String::from_utf16(&password[..len]) else {
        return false;
    };
    let text = Zeroizing::new(text);
    writeln!(io::stdout(), "{}", text.as_str()).is_ok()
}
