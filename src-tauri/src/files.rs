use crate::Output;
use rfd::AsyncFileDialog;
use serde_json::{json, Value};

#[tauri::command]
pub async fn pick_path() -> Option<String> {
    AsyncFileDialog::new()
        .set_title("选择证书或密钥")
        .pick_file()
        .await
        .map(|f| f.path().to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn open_sql() -> Output<Option<Value>> {
    let Some(file) = AsyncFileDialog::new()
        .add_filter("SQL", &["sql"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path().to_owned();
    tauri::async_runtime::spawn_blocking(move ||{
        let sql=std::fs::read_to_string(&path).map_err(|e|format!("请使用 UTF-8 编码的 SQL 文件。{e}"))?;
        Ok(Some(json!({"name":path.file_name().and_then(|f|f.to_str()),"sql":sql.trim_start_matches('\u{feff}')})))
    }).await.map_err(|e|e.to_string())?
}

// Always let the native save panel authorize the destination, even for a
// restored tab. The webview cannot request a write to an arbitrary path.
#[tauri::command]
pub async fn save_text(name: String, content: String) -> Output<bool> {
    let extension = match name.rsplit('.').next() {
        Some(ext @ ("sql" | "csv" | "json" | "tsv" | "svg")) => ext,
        _ => return Err("文件格式不受支持".into()),
    };
    let Some(target) = AsyncFileDialog::new()
        .add_filter(extension.to_uppercase(), &[extension])
        .set_file_name(name.replace(['/', '\\'], "_"))
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let path = target.path().to_owned();
    tauri::async_runtime::spawn_blocking(move || std::fs::write(path, content))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(true)
}

struct StagingFile(std::path::PathBuf);
impl Drop for StagingFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[tauri::command]
pub async fn export_table(
    sessions: tauri::State<'_, crate::Sessions>,
    id: String,
    database: String,
    table: crate::db::Table,
    format: String,
) -> Output<Option<u64>> {
    export(sessions, id, database, Source::Table(table), format).await
}

#[tauri::command]
pub async fn export_result(
    sessions: tauri::State<'_, crate::Sessions>,
    id: String,
    database: String,
    result_id: String,
    rows: usize,
    name: String,
    format: String,
) -> Output<Option<u64>> {
    export(
        sessions,
        id,
        database,
        Source::Result {
            result_id,
            rows,
            name,
        },
        format,
    )
    .await
}

enum Source {
    Table(crate::db::Table),
    Result {
        result_id: String,
        rows: usize,
        name: String,
    },
}

async fn export(
    sessions: tauri::State<'_, crate::Sessions>,
    id: String,
    database: String,
    source: Source,
    format: String,
) -> Output<Option<u64>> {
    use std::sync::atomic::{AtomicU64, Ordering};
    let name = match &source {
        Source::Table(table) => &table.name,
        Source::Result { name, .. } => name,
    };
    static SERIAL: AtomicU64 = AtomicU64::new(0);
    if !matches!(format.as_str(), "csv" | "tsv" | "json") {
        return Err("不支持该导出格式".into());
    }
    let session = crate::current(&sessions, &id).await?;
    let Some(file) = AsyncFileDialog::new()
        .add_filter(format.to_uppercase(), &[format.as_str()])
        .set_file_name(format!("{}.{}", name.replace(['/', '\\'], "_"), format))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    if !std::sync::Arc::ptr_eq(&session, &crate::current(&sessions, &id).await?) {
        return Err("连接已变更".into());
    }
    let path = file.path();
    let tmp = path.with_file_name(format!(
        ".helios-export-{}-{}.tmp",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = std::io::BufWriter::new(options.open(&tmp).map_err(|e| e.to_string())?);
    let stage = StagingFile(tmp);
    let count = match source {
        Source::Table(table) => {
            let db = session.database(&database).await?;
            let n = tokio::time::timeout(
                session.profile.duration(),
                db.export_rows(&table, &format, &mut output),
            )
            .await
            .map_err(|_| "导出超时，请调整查询超时后重试".to_owned())??;
            drop(output);
            n
        }
        Source::Result {
            result_id, rows, ..
        } => {
            session
                .editor
                .export_result(&database, &result_id, rows, format, output)
                .await?
        }
    };
    std::fs::rename(&stage.0, path).map_err(|e| e.to_string())?;
    Ok(Some(count))
}
