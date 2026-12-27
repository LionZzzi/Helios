use crate::{
    db::{Cell, Column, Table},
    Kind, Output,
};
use serde::Deserialize;
use std::collections::BTreeMap;

type Record = BTreeMap<String, Cell>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Change {
    Insert { values: Record },
    Update { before: Record, values: Record },
    Delete { before: Record },
}

pub struct Plan {
    pub sql: String,
    pub params: Vec<Cell>,
}

impl Plan {
    // pg_catalog.format_type returns server-quoted type names. Never take
    // type declarations or primary key flags from the UI.
    pub fn make(k: Kind, table: &Table, cols: &[Column], change: Change) -> Output<Self> {
        let path = k.path(table);
        let mut params = vec![];
        let mut bind = |value: Cell, ty: Option<&str>| {
            params.push(value);
            match k {
                Kind::Mysql => "?".to_owned(),
                Kind::Postgres => match ty {
                    Some(t) => format!("${}::text::{t}", params.len()),
                    None => format!("${}::text", params.len()),
                },
            }
        };
        let (before, values, delete) = match change {
            Change::Insert { values } => (None, values, false),
            Change::Update { before, values } => (Some(before), values, false),
            Change::Delete { before } => (Some(before), Record::new(), true),
        };
        let mut names = vec![];
        let mut binds = vec![];
        for (key, value) in &values {
            let col = cols.iter().find(|c| c.name == *key).ok_or("未知字段")?;
            if col.generated || (before.is_some() && col.pk) {
                return Err(format!("{key} 不允许修改"));
            }
            names.push(k.quote(key));
            binds.push(bind(value.clone(), Some(&col.ty)));
        }
        let sql = if let Some(original) = before {
            let action = if delete {
                format!("DELETE FROM {path}")
            } else {
                if names.is_empty() {
                    return Err("没有待修改的字段".into());
                }
                let pairs = names
                    .iter()
                    .zip(binds)
                    .map(|(f, v)| format!("{f} = {v}"))
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("UPDATE {path} SET {pairs}")
            };
            let mut predicates = vec![];
            for c in cols.iter().filter(|c| c.pk) {
                let v = original
                    .get(&c.name)
                    .and_then(Clone::clone)
                    .ok_or("缺少原始主键")?;
                let placeholder = bind(Some(v), Some(&c.ty));
                let field = k.quote(&c.name);
                predicates.push(if k == Kind::Mysql {
                    // Retain an indexable predicate while also matching exact
                    // bytes (numeric coercion can round 64-bit IDs).
                    let extra = bind(original[&c.name].clone(), None);
                    format!("{field} = {placeholder} AND CAST({field} AS BINARY) = CAST({extra} AS BINARY)")
                } else {
                    format!("{field} = {placeholder}")
                });
            }
            if predicates.is_empty() {
                return Err("无法定位记录".into());
            }
            for c in cols
                .iter()
                .filter(|c| !c.pk && (delete || values.contains_key(&c.name)))
            {
                let v = original.get(&c.name).ok_or("缺少原始字段值")?.clone();
                let placeholder = bind(v, None);
                let field = k.quote(&c.name);
                predicates.push(match k {
                    Kind::Mysql => {
                        format!("CAST({field} AS BINARY) <=> CAST({placeholder} AS BINARY)")
                    }
                    // The PG text protocol spells booleans t/f, while ::text
                    // produces true/false. Compare typed values in this case.
                    Kind::Postgres if c.ty == "boolean" => {
                        format!("{field} IS NOT DISTINCT FROM {placeholder}::boolean")
                    }
                    Kind::Postgres => {
                        format!("CAST({field} AS text) IS NOT DISTINCT FROM {placeholder}")
                    }
                });
            }
            format!("{action} WHERE {}", predicates.join(" AND "))
        } else if names.is_empty() {
            match k {
                Kind::Mysql => format!("INSERT INTO {path} () VALUES ()"),
                Kind::Postgres => format!("INSERT INTO {path} DEFAULT VALUES"),
            }
        } else {
            format!(
                "INSERT INTO {path} ({}) VALUES ({})",
                names.join(", "),
                binds.join(", ")
            )
        };
        Ok(Self { sql, params })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn table() -> Table {
        Table {
            schema: "public".into(),
            name: "order".into(),
        }
    }
    fn cols() -> Vec<Column> {
        ["id", "tenant", "title"]
            .into_iter()
            .map(|name| Column {
                name: name.into(),
                ty: "text".into(),
                pk: name != "title",
                ..Default::default()
            })
            .collect()
    }
    #[test]
    fn composite_keys_and_optimistic_guard() {
        let change = Change::Update {
            before: Record::from([
                ("id".into(), Some("1".into())),
                ("tenant".into(), Some("2".into())),
                ("title".into(), None),
            ]),
            values: Record::from([("title".into(), Some("O'Reilly".into()))]),
        };
        let plan = Plan::make(Kind::Postgres, &table(), &cols(), change).unwrap();
        assert!(plan
            .sql
            .contains(r#""id" = $2::text::text AND "tenant" = $3"#));
        assert!(plan.sql.contains("IS NOT DISTINCT FROM $4"));
        assert!(!plan.sql.contains("O'Reilly"));
        assert_eq!(plan.params.len(), 4);
        assert!(plan.params[3].is_none());
    }
    #[test]
    fn incomplete_key_never_deletes() {
        let change = Change::Delete {
            before: Record::from([("id".into(), Some("1".into()))]),
        };
        assert!(Plan::make(Kind::Mysql, &table(), &cols(), change).is_err());
    }
    #[test]
    fn default_null_and_empty_are_distinct() {
        let change = Change::Insert {
            values: Record::from([("title".into(), None), ("id".into(), Some("".into()))]),
        };
        let p = Plan::make(Kind::Mysql, &table(), &cols(), change).unwrap();
        assert!(!p.sql.contains("tenant"));
        assert_eq!(p.params, vec![Some("".into()), None]);
    }

    #[test]
    fn pg_boolean_guard_uses_server_boolean_representation() {
        let mut columns = cols();
        columns[2].ty = "boolean".into();
        let before = Record::from([
            ("id".into(), Some("1".into())),
            ("tenant".into(), Some("3".into())),
            ("title".into(), Some("t".into())),
        ]);
        let plan = Plan::make(
            Kind::Postgres,
            &table(),
            &columns,
            Change::Delete { before },
        )
        .unwrap();
        assert!(plan.sql.contains("IS NOT DISTINCT FROM $3::text::boolean"));
    }
    #[test]
    fn mysql_primary_keys_are_bound_and_compared_exactly() {
        let before = Record::from([
            ("id".into(), Some("9007199254740993".into())),
            ("tenant".into(), Some("3".into())),
            ("title".into(), Some("old".into())),
        ]);
        let plan = Plan::make(Kind::Mysql, &table(), &cols(), Change::Delete { before }).unwrap();
        assert_eq!(plan.sql.matches('?').count(), plan.params.len());
        assert_eq!(plan.params.len(), 5);
        assert!(!plan.sql.contains("9007199254740993"));
    }
}
