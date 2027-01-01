// Only emit declarations for types we can round-trip through the text protocol.
// In particular, never put a source server's DDL or a form value into a target
// type declaration. Enum labels, custom types and expressions need separate handling.
use super::Kind;

fn parts(ty: &str) -> Option<(String, &str)> {
    let Some((name, rest)) = ty.split_once('(') else {
        return Some((ty.into(), ""));
    };
    let (size, suffix) = rest.split_once(')')?;
    if size.split(',').count() > 2 || !size.split(',').all(|s| s.parse::<u32>().is_ok()) {
        return None;
    }
    Some((format!("{name}{suffix}"), size))
}

pub(super) fn binary(ty: &str) -> bool {
    matches!(
        ty.split('(').next().unwrap(),
        "bytea" | "binary" | "varbinary" | "blob" | "tinyblob" | "mediumblob" | "longblob"
    )
}

pub(super) fn convert(from: Kind, to: Kind, ty: &str) -> Option<String> {
    let (name, size) = parts(ty)?;
    let pg = to == Kind::Postgres;
    let same = from == to;
    let sized = |base: &str| {
        if size.is_empty() {
            base.to_owned()
        } else {
            format!("{base}({size})")
        }
    };
    let temporal = |base: &str| {
        if from == Kind::Postgres && !same && size.is_empty() {
            format!("{base}(6)")
        } else {
            sized(base)
        }
    };
    let pair = |my: &str, postgres: &str| {
        if pg {
            postgres.to_owned()
        } else {
            my.to_owned()
        }
    };
    Some(match name.as_str() {
        "tinyint" | "tinyint unsigned" | "mediumint" | "mediumint unsigned"
        | "smallint unsigned" | "int unsigned" | "bigint unsigned"
            if !pg =>
        {
            name
        }
        "tinyint" | "tinyint unsigned" | "smallint" => "smallint".into(),
        "mediumint" | "mediumint unsigned" | "smallint unsigned" | "int" | "integer" => {
            pair("int", "integer")
        }
        "int unsigned" | "bigint" => "bigint".into(),
        "bigint unsigned" => "numeric(20,0)".into(),
        "numeric" if !pg => {
            let (precision, scale) = size.split_once(',')?;
            let (p, s) = (precision.parse::<u32>().ok()?, scale.parse::<u32>().ok()?);
            if p > 65 || s > 30 || s > p {
                return None;
            }
            sized("decimal")
        }
        "decimal" | "numeric" => sized(if pg { "numeric" } else { "decimal" }),
        "float" | "real" => pair("float", "real"),
        "double" | "double precision" => pair("double", "double precision"),
        "boolean" => pair("tinyint(1)", "boolean"),
        "varchar" | "character varying"
            if !pg && (size.is_empty() || size.parse::<usize>().ok()? > 16383) =>
        {
            "longtext".into()
        }
        "varchar" | "character varying" => sized(if pg { "character varying" } else { "varchar" }),
        "char" | "character" => sized(if pg { "character" } else { "char" }),
        "tinytext" | "mediumtext" | "longtext" | "text" if same => name,
        "tinytext" | "mediumtext" | "longtext" | "text" => pair("longtext", "text"),
        "json" | "jsonb" if same => name,
        "json" | "jsonb" => "json".into(),
        "uuid" => pair("char(36)", "uuid"),
        "date" => "date".into(),
        "timestamp" if same => sized("timestamp"),
        "timestamp" | "timestamp with time zone" if pg => {
            format!("{} with time zone", sized("timestamp"))
        }
        "datetime" | "timestamp without time zone" if pg => {
            format!("{} without time zone", sized("timestamp"))
        }
        "datetime" | "timestamp without time zone" | "timestamp with time zone" => {
            temporal("datetime")
        }
        "time" if !pg => sized("time"),
        "time without time zone" if pg => format!("{} without time zone", sized("time")),
        "time without time zone" => temporal("time"),
        "time" => "text".into(),
        "year" => pair("year", "smallint"),
        _ if binary(ty) && same => sized(&name),
        _ if binary(ty) => pair("longblob", "bytea"),
        _ => return None,
    })
}

pub(super) fn compatible(expected: &str, actual: &str) -> bool {
    if expected == actual {
        return true;
    }
    let base = |s: &str| parts(s).map(|p| p.0).unwrap_or_default();
    let from = base(expected);
    let to = base(actual);
    matches!(
        (from.as_str(), to.as_str()),
        ("smallint", "int" | "integer" | "bigint")
            | ("integer" | "int", "bigint")
            | ("tinyint" | "mediumint", "int" | "bigint")
            | ("real", "double precision")
            | ("float", "double")
            | ("json", "jsonb")
            | ("jsonb", "json")
            | (
                "character"
                    | "character varying"
                    | "varchar"
                    | "char"
                    | "tinytext"
                    | "text"
                    | "mediumtext"
                    | "longtext",
                "character"
                    | "character varying"
                    | "varchar"
                    | "char"
                    | "text"
                    | "mediumtext"
                    | "longtext"
            )
            | ("decimal", "decimal")
            | ("numeric", "numeric")
            | ("timestamp without time zone", "timestamp without time zone")
            | ("timestamp with time zone", "timestamp with time zone")
            | ("datetime", "datetime")
    ) && match (parts(expected), parts(actual)) {
        (Some((_, a)), Some((_, b))) if !b.is_empty() => {
            let dims = |s: &str| {
                let (precision, scale) = s.split_once(',').unwrap_or((s, "0"));
                let scale = scale.parse::<i64>().unwrap_or(0);
                (precision.parse::<i64>().unwrap_or(0) - scale, scale)
            };
            let (x, y) = dims(a);
            let (u, v) = dims(b);
            !a.is_empty() && u >= x && v >= y
        }
        _ => true,
    }
}

pub(super) fn parameter(k: Kind, ty: &str, n: usize) -> String {
    match k {
        Kind::Mysql if binary(ty) => "UNHEX(?)".into(),
        Kind::Mysql => "?".into(),
        Kind::Postgres if binary(ty) => format!("decode(${n}::text,'hex')"),
        Kind::Postgres if ty.starts_with("character") => format!("${n}::text"),
        Kind::Postgres => {
            // Leave length/precision enforcement to the column. An explicit
            // cast to varchar(n) would silently truncate long strings.
            let (base, _) = parts(ty).unwrap();
            format!("${n}::text::{base}")
        }
    }
}
