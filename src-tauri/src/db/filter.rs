use super::{Column, Kind, Output};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Filter {
    logic: Logic,
    conditions: Vec<Condition>,
}

#[derive(Deserialize)]
#[serde(rename_all = "UPPERCASE")]
enum Logic {
    And,
    Or,
}

#[derive(Deserialize)]
struct Condition {
    column: String,
    op: String,
    value: String,
}

impl Filter {
    pub(super) fn sql(&self, kind: Kind, columns: &[Column]) -> Output<String> {
        if self.conditions.is_empty() {
            return Err("请添加筛选条件".into());
        }
        let clauses = self
            .conditions
            .iter()
            .map(|condition| {
                let col = columns
                    .iter()
                    .find(|c| c.name == condition.column)
                    .ok_or("找不到字段，请刷新表")?;
                condition.sql(kind, col)
            })
            .collect::<Output<Vec<_>>>()?;
        Ok(clauses.join(match self.logic {
            Logic::And => " AND ",
            Logic::Or => " OR ",
        }))
    }
}

impl Condition {
    fn sql(&self, kind: Kind, col: &Column) -> Output<String> {
        let field = kind.quote(&col.name);
        let text = match kind {
            Kind::Mysql => format!("CAST({field} AS CHAR)"),
            Kind::Postgres => format!("CAST({field} AS text)"),
        };
        let val = kind.literal(&self.value);
        let op = match self.op.as_str() {
            "null" => return Ok(format!("{field} IS NULL")),
            "notNull" => return Ok(format!("{field} IS NOT NULL")),
            "contains" => return Ok(format!("POSITION({val} IN {text}) > 0")),
            "notContains" => return Ok(format!("POSITION({val} IN {text}) = 0")),
            "startsWith" => return Ok(format!("POSITION({val} IN {text}) = 1")),
            "endsWith" => return Ok(format!("RIGHT({text}, CHAR_LENGTH({val})) = {val}")),
            "eq" => "=",
            "ne" => "<>",
            "gt" => ">",
            "gte" => ">=",
            "lt" => "<",
            "lte" => "<=",
            _ => return Err("不支持的筛选条件".into()),
        };

        // Use catalog types for ordered comparisons. In particular, 10 must sort after 2.
        // Preserve text equality for values such as JSON that lack an equality operator.
        if matches!(op, "=" | "<>") && col.ty != "boolean" {
            return Ok(format!("{text} {op} {val}"));
        }
        match kind {
            Kind::Mysql => Ok(format!("{field} {op} {val}")),
            Kind::Postgres => {
                // pg_catalog.format_type supplies the type, never the client.
                Ok(format!("{field} {op} CAST({val} AS {})", col.ty))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    #[test]
    fn validates_fields_operators_and_logic() {
        let mut request =
            json!({"logic":"AND","conditions":[{"op":"eq","column":"missing","value":"x"}]});
        let cols = [Column {
            name: "id".into(),
            ty: "integer".into(),
            ..Default::default()
        }];
        let sql = |v| from_value::<Filter>(v).unwrap().sql(Kind::Postgres, &cols);
        assert!(sql(request.clone()).is_err());
        request["conditions"][0] = json!({"op":"unknown","column":"id","value":"x"});
        assert!(sql(request.clone()).is_err());
        request["conditions"] = json!([]);
        assert!(sql(request.clone()).is_err());
        request["logic"] = json!("other");
        assert!(from_value::<Filter>(request).is_err());
    }

    #[test]
    fn compares_on_the_server_and_treats_search_text_literally() {
        let cols = [
            Column {
                name: "id".into(),
                ty: "integer".into(),
                ..Default::default()
            },
            Column {
                name: "group".into(),
                ty: "text".into(),
                ..Default::default()
            },
        ];
        let needle = "O'Reilly%_";
        let filter: Filter = from_value(json!({"logic":"OR","conditions":[
            {"column":"id","op":"gt","value":"2"},
            {"column":"group","op":"contains","value":needle},
            {"column":"group","op":"null","value":""}
        ]}))
        .unwrap();
        for k in [Kind::Mysql, Kind::Postgres] {
            let sql = filter.sql(k, &cols).unwrap();
            assert!(sql.starts_with(&format!("{} > ", k.quote("id"))));
            assert!(sql.contains(&format!(" OR POSITION({} IN ", k.literal(needle))));
            assert!(sql.ends_with(&format!(" OR {} IS NULL", k.quote("group"))));
            assert!(!sql.contains(needle));
        }
    }
}
