use super::*;
use crate::{db::Editor, Profile};
use serde_json::json;
use std::sync::Arc;

fn session(mysql: bool) -> Arc<Session> {
    let profile:Profile=serde_json::from_value(json!({
        "id": if mysql{"my"}else{"pg"}, "kind":if mysql{"mysql"}else{"postgres"},
        "host":"127.0.0.1","port":5432,"user":"tester","database":"test","tls":false,"remember":false
    })).unwrap();
    Arc::new(Session {
        profile,
        password: String::new(),
        pools: Default::default(),
        editor: Editor::default(),
        _tunnel: None,
    })
}

fn route() -> Route {
    serde_json::from_value(json!({"from":{"id":"my","database":"test","schema":"test"},
        "to":{"id":"pg","database":"test","schema":"public"}}))
    .unwrap()
}
fn spec() -> Spec {
    serde_json::from_value(json!({"source":"order","target":"new\"table","mode":"copy"})).unwrap()
}
fn pair() -> Pair {
    Pair {
        source: session(true),
        target: session(false),
        native: false,
        same_schema: false,
    }
}
fn col(name: &str, ty: &str) -> Column {
    Column {
        name: name.to_string(),
        ty: ty.to_string(),
        ..Default::default()
    }
}
#[test]
fn cross_engine_types_ordered_keys_and_bindings() {
    let mut cols = vec![
        col("a", "bigint unsigned"),
        col("b", "int"),
        col("blob", "longblob"),
        col("name", "varchar(120)"),
    ];
    cols[0].pk = true;
    cols[1].pk = true;
    let plan = pair()
        .plan(&route(), &spec(), &cols, vec![], &["b".into(), "a".into()])
        .unwrap();
    assert!(plan.errors.is_empty());
    assert!(plan.ddl.contains(r#""public"."new""table""#));
    assert!(plan.ddl.contains(r#""a" numeric(20,0) NOT NULL"#));
    assert!(plan.ddl.contains(r#"PRIMARY KEY ("b", "a")"#));
    assert!(plan.read_sql.contains("HEX(`blob`)"));
    assert!(plan
        .statement(Kind::Postgres, 2)
        .contains("decode($7::text,'hex')"));
    assert!(!plan.write_sql.contains("(120)"));
}
#[test]
fn append_checks_required_columns_missing_mappings_and_bad_casts() {
    let mut table = spec();
    table.mode = Mode::Append;
    let src = vec![col("id", "bigint unsigned"), col("text", "varchar(30)")];
    let targets = vec![col("id", "bigint"), col("name", "character varying(20)")];
    let p = pair().plan(&route(), &table, &src, targets, &[]).unwrap();
    assert!(p.ddl.is_empty() && p.write_sql.is_empty());
    assert!(p.errors.iter().any(|s| s.contains("必填字段 name")));
    assert!(p.errors.iter().any(|s| s.contains("bigint unsigned")));
    assert!(!types::compatible(
        "character varying(30)",
        "character varying(20)"
    ));
    assert!(!types::compatible("numeric(12,2)", "numeric(12,4)"));
    assert!(types::compatible("numeric(12,2)", "numeric(16,3)"));
    assert!(types::convert(Kind::Postgres, Kind::Mysql, "custom.t").is_none());
    assert!(types::convert(Kind::Mysql, Kind::Postgres, "int); DROP TABLE t; --").is_none());
}
#[test]
fn duplicate_targets_and_source_destinations_fail_before_writing() {
    let mut pair = pair();
    pair.same_schema = true;
    let mut s = spec();
    s.target = s.source.clone();
    assert!(pair.validate(&[s]).is_err());
    assert!(pair.validate(&[spec(), spec()]).is_err());
    let mut table = spec();
    table.columns = Some(vec![
        Mapping {
            name: "id".into(),
            target: Some("first".into()),
        },
        Mapping {
            name: "b".into(),
            target: Some("first".into()),
        },
    ]);
    let p = pair
        .plan(
            &route(),
            &table,
            &[col("id", "int"), col("b", "int")],
            vec![],
            &[],
        )
        .unwrap();
    assert!(!p.errors.is_empty());
}
#[test]
fn structure_only_has_no_row_query_and_changed_columns_invalidate_stamp() {
    let mut pair = pair();
    pair.source = pair.target.clone();
    pair.native = true;
    let mut table = spec();
    table.mode = Mode::Structure;
    let p = pair
        .plan(&route(), &table, &[col("x", "integer")], vec![], &[])
        .unwrap();
    assert!(p.ddl.contains("INCLUDING ALL"));
    assert!(p.read_sql.is_empty() && p.write_sql.is_empty());
    let next = pair
        .plan(&route(), &table, &[col("x", "bigint")], vec![], &[])
        .unwrap();
    assert_ne!(next.stamp, p.stamp);
}

#[test]
fn read_only_source_is_allowed_and_target_is_rejected() {
    tauri::async_runtime::block_on(async {
        let sessions = Sessions::default();
        let mut my = session(true);
        Arc::get_mut(&mut my).unwrap().profile.settings.read_only = true;
        sessions.lock().await.insert("my".into(), my);
        sessions.lock().await.insert("pg".into(), session(false));
        let mut r = route();
        assert!(Pair::open(&sessions, &r).await.is_ok());
        std::mem::swap(&mut r.from, &mut r.to);
        assert!(matches!(Pair::open(&sessions,&r).await,Err(e) if e.contains("只读")));
    })
}
