//! Prepared queries return binary values. Keep the text-protocol path untouched for raw scripts.
use super::*;
use sqlx::{
    mysql::{types::MySqlTime, MySqlRow},
    postgres::{PgRow, PgTypeKind},
    types::{BigDecimal, Uuid},
    ValueRef,
};
use time::{Date, PrimitiveDateTime, Time};

fn clock(t: Time) -> String {
    let (h, m, s, us) = t.as_hms_micro();
    let mut text = format!("{h:02}:{m:02}:{s:02}");
    if us != 0 {
        text.push_str(format!(".{us:06}").trim_end_matches('0'));
    }
    text
}

fn datetime(t: PrimitiveDateTime) -> String {
    format!("{} {}", t.date(), clock(t.time()))
}

fn hex(prefix: &str, bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(prefix.len() + bytes.len() * 2);
    out.push_str(prefix);
    for b in bytes {
        write!(out, "{b:02x}").unwrap();
    }
    out
}

pub(super) fn mysql_cell(row: &MySqlRow, i: usize) -> Output<Cell> {
    if row.try_get_raw(i).map_err(err)?.is_null() {
        return Ok(None);
    }
    let ty = row.column(i).type_info();
    let text = match ty.name() {
        "TINYINT" | "SMALLINT" | "INT" | "MEDIUMINT" | "BIGINT" => {
            row.try_get::<i64, _>(i).map_err(err)?.to_string()
        }
        "BOOLEAN" if <i64 as sqlx::Type<sqlx::MySql>>::compatible(ty) => {
            row.try_get::<i64, _>(i).map_err(err)?.to_string()
        }
        "BOOLEAN" | "YEAR" | "TINYINT UNSIGNED" | "SMALLINT UNSIGNED" | "INT UNSIGNED"
        | "MEDIUMINT UNSIGNED" | "BIGINT UNSIGNED" => {
            row.try_get_unchecked::<u64, _>(i).map_err(err)?.to_string()
        }
        "FLOAT" => row.try_get::<f32, _>(i).map_err(err)?.to_string(),
        "DOUBLE" => row.try_get::<f64, _>(i).map_err(err)?.to_string(),
        "TIME" => row.try_get::<MySqlTime, _>(i).map_err(err)?.to_string(),
        "DATE" => row.try_get::<Date, _>(i).map_err(err)?.to_string(),
        "DATETIME" | "TIMESTAMP" => datetime(row.try_get_unchecked(i).map_err(err)?),
        "BINARY" | "VARBINARY" | "BIT" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BLOB"
        | "GEOMETRY" | "VECTOR" => hex("0x", row.try_get_unchecked(i).map_err(err)?),
        // MySQL encodes DECIMAL, JSON and character columns as text in binary rows.
        _ => return super::mysql_cell(row, i),
    };
    Ok(Some(text))
}

pub(super) fn pg_cell(row: &PgRow, i: usize) -> Output<Cell> {
    let raw = row.try_get_raw(i).map_err(err)?;
    if raw.is_null() {
        return Ok(None);
    }
    let ty = row.column(i).type_info();
    let bytes = raw.as_bytes().map_err(err)?;
    let text = match ty.name() {
        "BOOL" => if row.try_get::<bool, _>(i).map_err(err)? {
            "t"
        } else {
            "f"
        }
        .to_string(),
        "INT2" => row.try_get::<i16, _>(i).map_err(err)?.to_string(),
        "INT4" => row.try_get::<i32, _>(i).map_err(err)?.to_string(),
        "INT8" => row.try_get::<i64, _>(i).map_err(err)?.to_string(),
        "OID" => row
            .try_get::<sqlx::postgres::types::Oid, _>(i)
            .map_err(err)?
            .0
            .to_string(),
        "FLOAT4" => row.try_get::<f32, _>(i).map_err(err)?.to_string(),
        "FLOAT8" => row.try_get::<f64, _>(i).map_err(err)?.to_string(),
        "NUMERIC" => {
            // Binary NUMERIC stores the display scale separately from its base-10000 digits.
            match bytes.get(4..8) {
                Some([0xc0, 0, ..]) => "NaN".into(),
                Some([0xd0, 0, ..]) => "Infinity".into(),
                Some([0xf0, 0, ..]) => "-Infinity".into(),
                Some([_, _, a, b]) => row
                    .try_get::<BigDecimal, _>(i)
                    .map_err(err)?
                    .with_scale(i64::from(u16::from_be_bytes([*a, *b])))
                    .to_plain_string(),
                _ => return Err("无法解码 NUMERIC".into()),
            }
        }
        "UUID" => row.try_get::<Uuid, _>(i).map_err(err)?.to_string(),
        "DATE" => row.try_get::<Date, _>(i).map_err(err)?.to_string(),
        "TIME" => clock(row.try_get(i).map_err(err)?),
        "TIMESTAMP" => datetime(row.try_get(i).map_err(err)?),
        "TIMESTAMPTZ" => format!("{}+00", datetime(row.try_get_unchecked(i).map_err(err)?)),
        "BYTEA" => hex("\\x", bytes),
        "JSONB" => std::str::from_utf8(bytes.strip_prefix(&[1]).ok_or("未知 JSONB 版本")?)
            .map_err(err)?
            .to_owned(),
        "JSON" | "TEXT" | "VARCHAR" | "CHAR" | "BPCHAR" | "NAME" | "XML" | "UNKNOWN" | "CITEXT" => {
            raw.as_str().map_err(err)?.to_owned()
        }
        _ if matches!(ty.kind(), PgTypeKind::Enum(_)) => raw.as_str().map_err(err)?.to_owned(),
        // Preserve unsupported extension values without interpreting arbitrary bytes as UTF-8.
        _ => hex("0x", bytes),
    };
    Ok(Some(text))
}
