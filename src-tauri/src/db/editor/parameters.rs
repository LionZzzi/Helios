use super::*;
use sqlparser::tokenizer::{Location, Token, Tokenizer};
use sqlx::types::BigDecimal;
use time::{macros::format_description, Date, PrimitiveDateTime};

#[derive(Deserialize)]
pub struct Parameter {
    name: String,
    // Offsets refer to the original editor buffer, in UTF-16 code units.
    positions: Vec<usize>,
    kind: ParameterType,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    value: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ParameterType {
    Text,
    Integer,
    Decimal,
    Boolean,
    Date,
    Timestamp,
}

pub enum Argument {
    Text(Option<String>),
    Integer(Option<i64>),
    Decimal(Option<BigDecimal>),
    Boolean(Option<bool>),
    Date(Option<Date>),
    Timestamp(Option<PrimitiveDateTime>),
}

impl Parameter {
    fn parse(self) -> Output<Argument> {
        let invalid = || format!("参数 {} 的值与所选类型不匹配", self.name);
        let value = self.value.as_deref();
        Ok(match self.kind {
            ParameterType::Text => Argument::Text(self.value),
            ParameterType::Integer => {
                Argument::Integer(value.map(str::parse).transpose().map_err(|_| invalid())?)
            }
            ParameterType::Decimal => {
                // Keep exact base-10 input, never round-trip through a JS number.
                if value.is_some_and(|v| v.len() > 16383 || v.contains(['e', 'E', '_'])) {
                    return Err(invalid());
                }
                Argument::Decimal(value.map(str::parse).transpose().map_err(|_| invalid())?)
            }
            ParameterType::Boolean => Argument::Boolean(
                value
                    .map(|v| v.to_ascii_lowercase().parse())
                    .transpose()
                    .map_err(|_| invalid())?,
            ),
            ParameterType::Date => Argument::Date(
                value
                    .map(|v| Date::parse(v, format_description!("[year]-[month]-[day]")))
                    .transpose()
                    .map_err(|_| invalid())?,
            ),
            ParameterType::Timestamp => Argument::Timestamp(
                value
                    .map(|v| {
                        PrimitiveDateTime::parse(
                            v,
                            format_description!("[year]-[month]-[day] [hour]:[minute]:[second]"),
                        )
                    })
                    .transpose()
                    .map_err(|_| invalid())?,
            ),
        })
    }
}

const INVALID: &str = "SQL 参数与占位符不匹配，请重新执行";
fn marker(name: &str, kind: Kind, index: usize) -> Output<&str> {
    if kind == Kind::Mysql
        && name.starts_with('?')
        && name[1..].parse::<usize>().is_ok_and(|n| n > 0)
    {
        return Ok("?");
    }
    if kind == Kind::Postgres && name == format!("${}", index + 1) {
        return Ok(name);
    }
    let key = name
        .strip_prefix(':')
        .or_else(|| name.strip_prefix("${")?.strip_suffix('}'))
        .or_else(|| name.strip_prefix("[$")?.strip_suffix(']'))
        .ok_or(INVALID)?;
    if !key.starts_with(|c: char| c == '_' || c.is_alphabetic())
        || !key.chars().all(|c| c == '_' || c.is_alphanumeric())
    {
        return Err(INVALID.into());
    }
    Ok(name)
}

pub type Arguments = Vec<Arc<Argument>>;

pub fn prepare(sql: &mut String, kind: Kind, parameters: Vec<Parameter>) -> Output<Arguments> {
    let mut marks = vec![];
    let mut names = std::collections::HashSet::new();
    let numbered = parameters
        .iter()
        .any(|p| p.name.starts_with('$') && !p.name.starts_with("${"));
    for (index, p) in parameters.iter().enumerate() {
        if numbered && p.name != format!("${}", index + 1) {
            return Err(INVALID.into());
        }
        let token = marker(&p.name, kind, index)?;
        if p.positions.is_empty()
            || !names.insert(&p.name)
            || (token == "?" && p.positions.len() != 1)
        {
            return Err(INVALID.into());
        }
        for &pos in &p.positions {
            marks.push((pos, index, token));
        }
    }
    marks.sort_unstable_by_key(|m| m.0);
    let mut native = String::with_capacity(sql.len());
    let mut order = vec![];
    let mut offset = 0;
    let mut cursor = 0;
    let mut location = Location::new(1, 1);
    let mut expected = Vec::with_capacity(marks.len());
    // Walk once, copying the original bytes verbatim between markers. No values enter this SQL.
    for (pos, index, token) in marks {
        let start = cursor;
        while offset < pos {
            let ch = sql[cursor..].chars().next().ok_or(INVALID)?;
            cursor += ch.len_utf8();
            offset += ch.len_utf16();
            if ch == '\n' {
                location.line += 1;
                location.column = 1;
            } else {
                location.column += 1;
            }
        }
        if pos != offset || !sql[cursor..].starts_with(token) {
            return Err(INVALID.into());
        }
        native.push_str(&sql[start..cursor]);
        let marker = if kind == Kind::Mysql {
            order.push(index);
            "?".to_owned()
        } else {
            format!("${}", index + 1)
        };
        native.push_str(&marker);
        expected.push((location, marker.clone()));
        location.column += marker.len() as u64;
        cursor += token.len();
        offset += token.encode_utf16().count();
    }
    native.push_str(&sql[cursor..]);
    // A position in a literal/comment must not consume an argument. Also reject
    // any native placeholders that the editor didn't collect (e.g. a stray $1).
    let tokens = Tokenizer::new(dialect(kind), &native)
        .tokenize_with_location()
        .map_err(err)?;
    let actual = tokens.into_iter().filter_map(|t| match t.token {
        Token::Placeholder(name) => Some((t.span.start, name)),
        _ => None,
    });
    if !actual.eq(expected) {
        return Err(INVALID.into());
    }
    let values = parameters
        .into_iter()
        .map(|p| p.parse().map(Arc::new))
        .collect::<Output<Vec<_>>>()?;
    *sql = native;
    Ok(if kind == Kind::Postgres {
        values
    } else {
        order.into_iter().map(|i| values[i].clone()).collect()
    })
}

// The same prepared query feeds ordinary execution, the streaming reader, and counts.
macro_rules! query_stream {
    ($db:expr, $sql:expr, $args:expr, $method:ident) => {{
        if $args.is_empty() {
            sqlx::Executor::$method($db, sqlx::raw_sql(AssertSqlSafe($sql)))
        } else {
            let mut query = sqlx::query(AssertSqlSafe($sql));
            for arg in $args {
                use parameters::Argument;
                query = match arg.as_ref() {
                    Argument::Text(v) => query.bind(v.as_deref()),
                    Argument::Integer(v) => query.bind(*v),
                    Argument::Decimal(v) => query.bind(v.as_ref()),
                    Argument::Boolean(v) => query.bind(*v),
                    Argument::Date(v) => query.bind(*v),
                    Argument::Timestamp(v) => query.bind(*v),
                };
            }
            sqlx::Executor::$method($db, query)
        }
    }};
}
pub(super) use query_stream;
