use crate::{
    db::{Database, Request, Table},
    Kind, Output, Profile,
};
use serde_json::{json, Value};

fn table(schema: &str, name: &str) -> Table {
    Table {
        schema: schema.into(),
        name: name.into(),
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().expect("应返回数组")
}

#[test]
#[ignore = "需要已填充的本机 helios_demo 和 HELIOS_PG_PASSWORD"]
fn postgres_demo_read_only() -> Output<()> {
    tauri::async_runtime::block_on(check_demo())
}

async fn check_demo() -> Output<()> {
    let profile = Profile {
        id: "postgres-demo".into(),
        kind: Kind::Postgres,
        host: "127.0.0.1".into(),
        port: std::env::var("HELIOS_DEMO_PORT")
            .map_or(Ok(5432), |port| port.parse::<u16>())
            .map_err(|e| e.to_string())?,
        user: "postgres".into(),
        database: "helios_demo".into(),
        tls: false,
        remember: false,
        settings: Default::default(),
        local_port: None,
        passive: false,
    };
    let password = std::env::var("HELIOS_PG_PASSWORD")
        .ok()
        .filter(|s| !s.is_empty())
        .ok_or("请设置 HELIOS_PG_PASSWORD")?;
    let db = Database::open(&profile, &password, &profile.database).await?;
    drop(password);

    let databases = db.run(Request::Databases).await?;
    assert!(array(&databases).contains(&json!([profile.database])));
    let schemas = db.run(Request::Schemas).await?;
    let page = |table, page, sort: &str| Request::Page {
        table,
        page,
        size: 1,
        sort: sort.into(),
        desc: false,
        filter: None,
    };
    let sales = ["products", "orders", "order_items"];
    let views = ["order_summary", "monthly_sales", "customer_ranking"];
    for (schema, kind, names) in [
        ("crm", "BASE TABLE", &["customers"][..]),
        ("sales", "BASE TABLE", &sales[..]),
        ("analytics", "VIEW", &views[..]),
    ] {
        assert!(array(&schemas).contains(&json!([schema])), "{schema}");
        let objects = db
            .run(Request::Objects {
                schema: schema.into(),
            })
            .await?;
        for name in names {
            assert!(
                array(&objects).contains(&json!([name, kind])),
                "{schema}.{name} 应为 {kind}"
            );
            let grid = db.run(page(table(schema, name), 1, "")).await?;
            assert_eq!(array(&grid["rows"]).len(), 1, "{schema}.{name}");
            assert_eq!(grid["truncated"], true, "{schema}.{name} 应有多行数据");
            if kind == "VIEW" {
                assert!(grid["reason"].as_str().unwrap().contains("视图"), "{name}");
            } else {
                assert_eq!(grid["reason"], "", "{name}");
            }
        }
    }

    let columns = db
        .run(Request::Columns {
            table: table("sales", "order_items"),
        })
        .await?;
    let metadata = |schema, name| Request::LineageMetadata {
        table: table(schema, name),
    };
    let items = db.run(metadata("sales", "order_items")).await?;
    assert_eq!(
        items,
        json!({"kind":"table", "columns":columns, "dependencies":[]})
    );
    assert_eq!(items["columns"][0]["nullable"], false);
    assert_eq!(items["columns"][4]["nullable"], true);
    assert!(db
        .run(metadata("sales", "orders' OR true --"))
        .await
        .is_err());
    for (name, sources) in [
        (
            "order_summary",
            vec![
                table("crm", "customers"),
                table("sales", "order_items"),
                table("sales", "orders"),
            ],
        ),
        ("monthly_sales", vec![table("analytics", "order_summary")]),
        (
            "customer_ranking",
            vec![
                table("analytics", "order_summary"),
                table("crm", "customers"),
            ],
        ),
    ] {
        let view = db.run(metadata("analytics", name)).await?;
        assert_eq!(view["kind"], "view", "{name}");
        assert!(!array(&view["columns"]).is_empty(), "{name}");
        assert_eq!(view["dependencies"], json!(sources), "{name}");
        assert!(view.get("warning").is_none(), "{name}");
    }
    for (name, ty, pk, generated) in [
        ("order_id", "bigint", true, false),
        ("product_id", "bigint", true, false),
        ("quantity", "integer", false, false),
        ("unit_price", "numeric(12,2)", false, false),
        ("line_total", "numeric(14,2)", false, true),
    ] {
        let col = array(&columns)
            .iter()
            .find(|c| c["name"] == name)
            .expect(name);
        assert_eq!(col["ty"], ty, "{name}");
        assert_eq!(col["pk"], pk, "{name}");
        assert_eq!(col["generated"], generated, "{name}");
    }

    let order_id = |grid: &Value| {
        assert_eq!(array(&grid["rows"]).len(), 1);
        let i = array(&grid["columns"])
            .iter()
            .position(|c| c["name"] == "order_id")
            .expect("order_id");
        grid["rows"][0][i].as_str().unwrap().parse::<i64>().unwrap()
    };
    let orders = |n| page(table("sales", "orders"), n, "order_id");
    let first = db.run(orders(1)).await?;
    let second = db.run(orders(2)).await?;
    assert!(order_id(&first) < order_id(&second));

    let editor = crate::db::Editor::default();
    let query = |sql: &str| crate::db::Query {
        schema: Some("analytics".into()),
        confirmed: false,
        sql: sql.into(),
        ..Default::default()
    };
    let context = editor.execute(std::future::ready(Ok(db.clone())),&profile.database,&profile,query(
            "SELECT current_database(), current_schema(), current_setting('transaction_read_only'),
                    count(*) - count(DISTINCT order_id) FROM order_summary",
        ))
        .await?;
    assert_eq!(
        context["sets"][0]["rows"],
        json!([["helios_demo", "analytics", "on", "0"]])
    );
    let sql = include_str!("../../scripts/postgres/check_views.sql");
    let checks = editor
        .execute(
            std::future::ready(Ok(db.clone())),
            &profile.database,
            &profile,
            query(sql),
        )
        .await?;
    db.close().await;
    assert_eq!(
        checks["sets"][0]["rows"],
        json!([["0", "0", "0"]]),
        "订单、月报或排名不匹配"
    );
    Ok(())
}
