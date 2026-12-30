use super::{err, mysql_cell, pg_cell, Cell, Database, Output, Table};
use futures_util::TryStreamExt;
use sqlx::AssertSqlSafe;
use std::io::Write;

fn delimited(out: &mut impl Write, sep: u8, values: &[Cell]) -> std::io::Result<()> {
    for (i, v) in values.iter().enumerate() {
        if i != 0 {
            out.write_all(&[sep])?;
        }
        if let Some(v) = v {
            // Match the grid's formula escaping for CSV/TSV.
            let text = v.trim_start();
            let escape = v.starts_with(['\t', '\r', '\n'])
                || text.starts_with(['=', '+', '@'])
                || (text.starts_with('-')
                    && !text.as_bytes().get(1).is_some_and(u8::is_ascii_digit));
            write!(
                out,
                "\"{}{}\"",
                if escape { "'" } else { "" },
                v.replace('"', "\"\"")
            )?;
        }
    }
    out.write_all(b"\r\n")
}

impl Database {
    // A single result stream avoids OFFSET drift and doesn't accumulate a
    // complete table in the webview. All identifiers come from a catalog read.
    pub(crate) async fn export_rows(
        &self,
        table: &Table,
        format: &str,
        out: &mut impl Write,
    ) -> Output<u64> {
        let meta = self.columns(table, false).await?;
        if !meta.readable {
            return Err("没有读取全部字段的权限".into());
        }
        let k = self.kind();
        let columns = meta
            .cols
            .iter()
            .map(|c| k.quote(&c.name))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("SELECT {columns} FROM {}", k.path(table));
        let json = format == "json";
        let sep = if format == "tsv" { b'\t' } else { b',' };
        if json {
            out.write_all(b"[").map_err(err)?
        } else {
            out.write_all("\u{feff}".as_bytes()).map_err(err)?;
            let names = meta
                .cols
                .iter()
                .map(|c| Some(c.name.clone()))
                .collect::<Vec<_>>();
            delimited(out, sep, &names).map_err(err)?;
        }
        let mut count = 0;
        macro_rules! stream {
            ($pool:expr,$cell:ident) => {{
                let mut rows = sqlx::raw_sql(AssertSqlSafe(sql)).fetch($pool);
                while let Some(row) = rows.try_next().await.map_err(err)? {
                    let values: Vec<Cell> = (0..meta.cols.len())
                        .map(|i| $cell(&row, i))
                        .collect::<Output<_>>()?;
                    if json {
                        if count > 0 {
                            out.write_all(b",\n").map_err(err)?
                        }
                        let record = meta
                            .cols
                            .iter()
                            .zip(values)
                            .map(|(c, v)| (&c.name, v))
                            .collect::<std::collections::BTreeMap<_, _>>();
                        serde_json::to_writer(&mut *out, &record).map_err(err)?;
                    } else {
                        delimited(out, sep, &values).map_err(err)?
                    }
                    count += 1;
                }
            }};
        }
        match self {
            Self::My(pool) => stream!(pool, mysql_cell),
            Self::Pg(pool) => stream!(pool, pg_cell),
        }
        if json {
            out.write_all(b"]\n").map_err(err)?
        }
        out.flush().map_err(err)?;
        Ok(count)
    }
}
