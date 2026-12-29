use super::*;
use serde_json::json;
use std::env;

fn profile(mysql: bool) -> Profile {
    serde_json::from_value(json!({
        "id":"isolated-check","host":"127.0.0.1","port":3306,"user":if mysql{"root"}else{"postgres"},
        "kind":if mysql{"mysql"}else{"postgres"},"database":"helios_check","remember":false,
        "tls":false,"queryTimeout":12,"connectTimeout":5,"idleTimeout":20
    })).unwrap()
}

#[test]
fn old_profiles_and_certificate_pair() {
    let mut p:Profile=serde_json::from_value(json!({"id":"legacy","kind":"mysql","host":"localhost","port":3306,"user":"u","database":"","tls":true,"remember":false})).unwrap();
    assert_eq!(p.timeout(), 10);
    assert_eq!(p.duration(), Duration::from_secs(90));
    p.settings.cert = "/client.pem".into();
    assert!(p.validate().is_err());
    p.settings.key = "/private.pem".into();
    assert!(p.validate().is_ok());
    p.host = "bad host".into();
    assert!(p.validate().is_err());
}
#[test]
fn query_contract() {
    let r:Request=serde_json::from_value(json!({"action":"query","task":"run","confirmed":true,"production":true,"sql":"SELECT 1","transaction":"tab"})).unwrap();
    let Request::Query(q) = r else { panic!() };
    assert_eq!(q.transaction.as_deref(), Some("tab"));
    assert!(q.production);
    assert_eq!(profile(true).idle_timeout, 20);
}

#[test]
#[ignore = "requires an isolated disposable MySQL instance with helios_check"]
fn mysql_sessions() -> Output<()> {
    tauri::async_runtime::block_on(exercise(true))
}
#[test]
#[ignore = "requires an isolated disposable PostgreSQL instance with helios_check"]
fn postgres_sessions() -> Output<()> {
    tauri::async_runtime::block_on(exercise(false))
}

async fn exercise(mysql: bool) -> Output<()> {
    let mut p = profile(mysql);
    p.port = env::var(if mysql {
        "HELIOS_MY_PORT"
    } else {
        "HELIOS_PG_PORT"
    })
    .unwrap()
    .parse()
    .unwrap();
    let password = env::var("HELIOS_TEST_PASSWORD").unwrap();
    if !mysql || env::var_os("HELIOS_MYSQL_TLS").is_some() {
        if let Ok(dir) = env::var("HELIOS_TEST_CERTS") {
            p.tls = true;
            p.settings.ca = format!("{dir}/ca.pem");
            p.settings.cert = format!("{dir}/client.pem");
            p.settings.key = format!("{dir}/client.key");
        }
    }
    if let Ok(key) = env::var("HELIOS_TEST_SSH_KEY") {
        p.settings.ssh = Some(tunnel::Jump {
            host: "127.0.0.1".into(),
            port: env::var("HELIOS_TEST_SSH_PORT").unwrap().parse().unwrap(),
            user: env::var("USER").unwrap(),
            key,
        });
    }
    let (s, info) = Session::create(p.clone(), password.clone()).await?;
    assert_eq!(info["database"], "helios_check");
    let name = p.database.clone();
    let schema = if mysql { &name } else { "public" }.to_owned();
    let query = |text: &str, token: Option<&str>, confirmed| {
        Request::Query(db::Query {
            sql: text.into(),
            task: "a".into(),
            transaction: token.map(str::to_owned),
            confirmed,
            ..Default::default()
        })
    };
    let read = |sql: &str| s.handle(name.clone(), query(sql, None, false));
    let exec = |sql: &str| s.handle(name.clone(), query(sql, None, true));
    if p.tls && mysql {
        let tls = read("SHOW SESSION STATUS LIKE 'Ssl_cipher'").await?;
        assert!(!tls["sets"][0]["rows"][0][1].as_str().unwrap().is_empty());
    } else if p.tls {
        let tls = read("SELECT client_dn FROM pg_stat_ssl WHERE pid=pg_backend_pid()").await?;
        assert!(tls["sets"][0]["rows"][0][0]
            .as_str()
            .unwrap()
            .contains("client"));
    }
    let multi = exec("SELECT 7 AS a; SELECT 8 AS b;").await?;
    assert_eq!(multi["sets"][0]["rows"][0][0], "7");
    assert_eq!(multi["sets"][1]["rows"][0][0], "8");
    let table = format!("check_{}", std::process::id());
    exec(&format!(
        "CREATE TABLE {table} (id INT PRIMARY KEY, val VARCHAR(64),
         next_id INT GENERATED ALWAYS AS (id + 1) STORED)"
    ))
    .await?;
    let view = format!("{table}_consumer");
    exec(&format!(
        "CREATE VIEW {view} AS SELECT id, val AS label FROM {table}"
    ))
    .await?;
    let object = |object: &str| db::Table {
        schema: schema.clone(),
        name: object.to_owned(),
    };
    let downstream = s
        .handle(
            name.clone(),
            Request::ViewConsumers {
                table: object(&table),
            },
        )
        .await?;
    assert_eq!(downstream, json!([{"schema":schema,"name":view}]));
    let definition = s
        .handle(
            name.clone(),
            Request::ViewDefinition {
                table: object(&view),
            },
        )
        .await?;
    assert!(definition.as_str().unwrap().contains("label"));
    let metadata = |target: &str| {
        s.handle(
            name.clone(),
            Request::LineageMetadata {
                table: object(target),
            },
        )
    };
    let upstream = metadata(&view).await?;
    assert_eq!(
        upstream["dependencies"],
        json!([{"schema":schema,"name":table}])
    );
    assert_eq!(upstream["kind"], "view");
    assert_eq!(upstream["columns"][1]["name"], "label");
    assert!(upstream.get("warning").is_none());
    let source = metadata(&table).await?;
    assert_eq!(source["kind"], "table");
    assert_eq!(source["columns"][0]["pk"], true);
    assert_eq!(source["columns"][0]["nullable"], false);
    assert_eq!(source["columns"][1]["nullable"], true);
    assert_eq!(source["columns"][2]["generated"], true);
    assert!(metadata(&format!("{table}'")).await.is_err());
    let count = format!("SELECT count(*) FROM {table}");
    let plan = read(&format!(
        "{} {count}",
        if mysql {
            "EXPLAIN FORMAT=JSON"
        } else {
            "EXPLAIN (FORMAT JSON)"
        }
    ))
    .await?;
    assert!(plan["sets"][0]["rows"][0][0]
        .as_str()
        .unwrap()
        .contains(if mysql { "query_block" } else { "Plan" }));
    let catalog = s
        .handle(
            name.clone(),
            Request::Catalog {
                schema: schema.clone(),
            },
        )
        .await?;
    assert!(catalog
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r[0] == table && r[1] == "val"));
    let ddl = s
        .handle(
            name.clone(),
            Request::Ddl {
                table: db::Table {
                    schema: schema.clone(),
                    name: table.clone(),
                },
            },
        )
        .await?;
    assert!(ddl.as_str().unwrap().contains("PRIMARY KEY"));
    let tx = |op: &str| {
        s.handle(
            name.clone(),
            Request::Transaction {
                op: op.into(),
                schema: None,
                token: "tab".into(),
            },
        )
    };
    for op in ["rollback", "commit"] {
        tx("begin").await?;
        s.handle(
            name.clone(),
            query(
                &format!("INSERT INTO {table} (id,val) VALUES (1,'hello')"),
                Some("tab"),
                true,
            ),
        )
        .await?;
        let inside = s
            .handle(name.clone(), query(&count, Some("tab"), false))
            .await?;
        assert_eq!(inside["sets"][0]["rows"][0][0], "1");
        assert_eq!(read(&count).await?["sets"][0]["rows"][0][0], "0");
        tx(op).await?;
        assert_eq!(
            read(&count).await?["sets"][0]["rows"][0][0],
            if op == "commit" { "1" } else { "0" }
        );
    }
    exec(&format!("INSERT INTO {table} (id) VALUES (2)")).await?;
    let page = |target: &str, page| {
        s.handle(
            name.clone(),
            Request::Page {
                table: object(target),
                page,
                size: 1,
                sort: "id".into(),
                desc: false,
                filter: None,
            },
        )
    };
    let first = page(&table, 1).await?;
    assert_eq!(first["reason"], "");
    assert_eq!(first["rows"][0][0], "1");
    assert_eq!(first["truncated"], true);
    let second = page(&view, 2).await?;
    assert!(second["reason"].as_str().unwrap().contains("视图"));
    assert_eq!(second["rows"], json!([["2", null]]));
    assert_eq!(second["truncated"], false);
    exec(&format!("DROP VIEW {view}")).await?;
    let slow = read(if mysql {
        "SELECT SLEEP(10)"
    } else {
        "SELECT pg_sleep(10)"
    });
    let stop = async {
        tokio::time::sleep(Duration::from_millis(400)).await;
        s.editor.cancel("a").await
    };
    let (result, stopped) = tokio::join!(slow, stop);
    stopped?;
    let error = result.unwrap_err();
    assert!(error.contains("已发送停止请求"), "{error}");
    assert_eq!(read("SELECT 1").await?["sets"][0]["rows"][0][0], "1");
    p.settings.query_timeout = 1;
    let (with_limit, _) = Session::create(p.clone(), password.clone()).await?;
    let timed = with_limit
        .handle(
            name.clone(),
            query(
                if mysql {
                    "SELECT SLEEP(8)"
                } else {
                    "SELECT pg_sleep(8)"
                },
                None,
                false,
            ),
        )
        .await;
    assert!(timed.unwrap_err().contains("超时"));
    p.settings.query_timeout = 12;
    p.settings.read_only = true;
    let (ro, _) = Session::create(p.clone(), password.clone()).await?;
    assert!(ro
        .handle(
            name.clone(),
            query(&format!("DELETE FROM {table}"), None, true)
        )
        .await
        .unwrap_err()
        .contains("只读"));
    let commit = || Request::Commit {
        table: db::Table {
            schema: schema.clone(),
            name: table.clone(),
        },
        changes: vec![],
        production: false,
    };
    assert!(ro
        .handle(name.clone(), commit())
        .await
        .unwrap_err()
        .contains("只读"));
    p.settings.read_only = false;
    p.settings.production = true;
    let (prod, _) = Session::create(p, password).await?;
    assert!(prod
        .handle(name.clone(), commit())
        .await
        .unwrap_err()
        .contains("生产"));
    assert!(prod
        .handle(name.clone(), query("DELETE FROM missing", None, true))
        .await
        .unwrap_err()
        .contains("生产"));
    exec(&format!("DROP TABLE {table}")).await?;
    Ok(())
}

#[test]
fn stop_while_switching_database() {
    tauri::async_runtime::block_on(async {
        let editor = Editor::default();
        let p = profile(true);
        let query = db::Query {
            task: "switch".into(),
            sql: "SELECT 1".into(),
            ..Default::default()
        };
        let execution = editor.execute(std::future::pending(), "other", &p, query);
        let stop = async {
            while !editor.busy().await {
                tokio::task::yield_now().await;
            }
            editor.cancel("switch").await
        };
        let (result, stopped) = tokio::join!(execution, stop);
        stopped.unwrap();
        assert!(result.unwrap_err().contains("已停止"));
        assert!(!editor.busy().await);
    })
}
