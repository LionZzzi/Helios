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
        let mut writer = RowWriter::new(
            out,
            format,
            meta.cols.iter().map(|c| c.name.clone()).collect(),
        )?;
        macro_rules! stream {
            ($pool:expr,$cell:ident) => {{
                let mut rows = sqlx::raw_sql(AssertSqlSafe(sql)).fetch($pool);
                while let Some(row) = rows.try_next().await.map_err(err)? {
                    let values: Vec<Cell> = (0..meta.cols.len())
                        .map(|i| $cell(&row, i))
                        .collect::<Output<_>>()?;
                    writer.write(values)?;
                }
            }};
        }
        match self {
            Self::My(pool) => stream!(pool, mysql_cell),
            Self::Pg(pool) => stream!(pool, pg_cell),
        }
        writer.finish()
    }
}

pub(super) struct RowWriter<W> {
    out: W,
    fields: Vec<String>,
    separator: Option<u8>,
    count: u64,
}
impl<W: Write> RowWriter<W> {
    pub(super) fn new(mut out: W, format: &str, mut fields: Vec<String>) -> Output<Self> {
        let separator = match format {
            "csv" => Some(b','),
            "tsv" => Some(b'\t'),
            "json" => None,
            _ => return Err("不支持该导出格式".into()),
        };
        if let Some(sep) = separator {
            out.write_all("\u{feff}".as_bytes()).map_err(err)?;
            delimited(
                &mut out,
                sep,
                &fields.iter().cloned().map(Some).collect::<Vec<_>>(),
            )
            .map_err(err)?;
        } else {
            out.write_all(b"[").map_err(err)?;
            let mut used = std::collections::HashSet::new();
            for field in &mut fields {
                let base = field.clone();
                let mut n = 1;
                while !used.insert(field.clone()) {
                    n += 1;
                    *field = format!("{base}_{n}");
                }
            }
        }
        Ok(Self {
            out,
            fields,
            separator,
            count: 0,
        })
    }

    pub(super) fn write(&mut self, values: Vec<Cell>) -> Output<()> {
        if let Some(sep) = self.separator {
            delimited(&mut self.out, sep, &values).map_err(err)?;
        } else {
            if self.count > 0 {
                self.out.write_all(b",\n").map_err(err)?;
            }
            let record = self
                .fields
                .iter()
                .zip(values)
                .collect::<std::collections::BTreeMap<_, _>>();
            serde_json::to_writer(&mut self.out, &record).map_err(err)?;
        }
        self.count += 1;
        Ok(())
    }
    pub(super) fn finish(mut self) -> Output<u64> {
        if self.separator.is_none() {
            self.out.write_all(b"]\n").map_err(err)?;
        }
        self.out.flush().map_err(err)?;
        Ok(self.count)
    }
}
