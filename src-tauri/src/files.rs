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
