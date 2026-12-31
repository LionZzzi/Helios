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
            user: env::var("HELIOS_TEST_SSH_USER")
                .or_else(|_| env::var("USER"))
                .or_else(|_| env::var("USERNAME"))
                .unwrap(),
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
    let columns = |target: &str, structure: bool| {
        s.handle(
            name.clone(),
            Request::Columns {
                table: object(target),
                structure,
            },
        )
    };
    let editable = columns(&table, true).await?;
    assert_eq!(editable["columns"], columns(&table, false).await?);
    assert_eq!(editable["view"], false);
    assert_eq!(editable["mysqlDdl"].is_string(), mysql);
    let preview = columns(&view, true).await?;
    assert_eq!(preview["view"], true);
    assert!(preview["mysqlDdl"].is_null());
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
    let error = timed.unwrap_err();
    assert!(error.contains("超时"), "{error}");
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

async fn tree_session(mysql: bool) -> Output<Arc<Session>> {
    let mut p = profile(mysql);
    p.port = env::var(if mysql {
        "HELIOS_MY_PORT"
    } else {
        "HELIOS_PG_PORT"
    })
    .unwrap()
    .parse()
    .unwrap();
    Ok(
        Session::create(p, env::var("HELIOS_TEST_PASSWORD").unwrap())
            .await?
            .0,
    )
}

async fn tree_run(s: &Session, request: Value) -> Output<Value> {
    s.handle(
        s.profile.database.clone(),
        serde_json::from_value(request).unwrap(),
    )
    .await
}

async fn tree_sql(s: &Session, sql: &str) -> Output<()> {
    tree_run(
        s,
        json!({"action":"query","sql":sql,"task":"fixture","confirmed":true}),
    )
    .await?;
    Ok(())
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn grid_filters() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let schema = if mysql { "helios_check" } else { "public" };
            let name = format!("filters_{}", std::process::id());
            tree_sql(
                &s,
                &format!(
                    "CREATE TABLE {name}(id BIGINT PRIMARY KEY, label VARCHAR(64));
                 INSERT INTO {name} VALUES (2,NULL),(10,'a%_b'),(90,'aXYb'),(100,'O''Reilly')"
                ),
            )
            .await?;
            let rows = |logic: &str, conditions: Value| {
                tree_run(
                    &s,
                    json!({
                        "action":"page", "table":{"schema":schema,"name":name},
                        "page":1, "size":25, "sort":"id", "desc":false,
                        "filter":{"logic":logic, "conditions":conditions}
                    }),
                )
            };
            let result = rows(
                "AND",
                json!([
                    {"column":"id","op":"gt","value":"2"},
                    {"column":"label","op":"contains","value":"%_"}
                ]),
            )
            .await?;
            assert_eq!(result["rows"], json!([["10", "a%_b"]]));
            let result = rows(
                "OR",
                json!([
                    {"column":"label","op":"null","value":""},
                    {"column":"label","op":"startsWith","value":"O'"}
                ]),
            )
            .await?;
            assert_eq!(result["rows"], json!([["2", null], ["100", "O'Reilly"]]));
            let result = rows(
                "AND",
                json!([
                    {"column":"label","op":"endsWith","value":"b"},
                    {"column":"label","op":"notContains","value":"_"},
                    {"column":"label","op":"notNull","value":""}
                ]),
            )
            .await?;
            assert_eq!(result["rows"], json!([["90", "aXYb"]]));
            tree_sql(
                &s,
                &format!("INSERT INTO {name} VALUES (9007199254740993,'large')"),
            )
            .await?;
            let result = rows(
                "AND",
                json!([
                    {"column":"id","op":"gt","value":"9007199254740992"}
                ]),
            )
            .await?;
            assert_eq!(result["rows"], json!([["9007199254740993", "large"]]));
            tree_sql(&s, &format!("DROP TABLE {name}")).await?;
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires an isolated disposable PostgreSQL instance with helios_check"]
fn postgres_tree_relations() -> Output<()> {
    tauri::async_runtime::block_on(async {
        let s = tree_session(false).await?;
        tree_sql(
            &s,
            "CREATE SCHEMA tree_rel; CREATE MATERIALIZED VIEW tree_rel.snapshot AS SELECT 42 AS n;
           CREATE TABLE tree_rel.logs (n int) PARTITION BY RANGE(n);
           CREATE VIEW tree_rel.totals AS SELECT sum(n + 1) AS total FROM tree_rel.logs WHERE n > 0;
           CREATE TABLE tree_rel.old PARTITION OF tree_rel.logs DEFAULT",
        )
        .await?;
        let list = tree_run(&s, json!({"action":"objects","schema":"tree_rel"})).await?;
        let ddl = tree_run(
            &s,
            json!({"action":"ddl","table":{"schema":"tree_rel","name":"snapshot"}}),
        )
        .await?;
        let view = json!({"schema":"tree_rel","name":"totals"});
        let view_ddl = tree_run(&s, json!({"action":"ddl","table":view})).await?;
        let definition = tree_run(&s, json!({"action":"viewDefinition","table":view})).await?;
        tree_sql(&s, "DROP SCHEMA tree_rel CASCADE").await?;
        assert_eq!(
            view_ddl,
            format!(
                "CREATE VIEW \"tree_rel\".\"totals\" AS\n{}",
                definition.as_str().unwrap()
            )
        );
        let rows = list.as_array().unwrap();
        assert!(
            rows.iter()
                .any(|r| r[0] == "snapshot" && r[1] == "MATERIALIZED VIEW"),
            "{list}"
        );
        assert!(rows.iter().any(|r| r[0] == "logs"));
        assert!(!rows.iter().any(|r| r[0] == "old"));
        assert!(ddl
            .as_str()
            .unwrap()
            .starts_with("CREATE MATERIALIZED VIEW"));
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn object_tree_metadata() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [false, true] {
            let s = tree_session(mysql).await?;
            let schema = if mysql { "helios_check" } else { "public" };
            let prefix = format!("tree_{}", std::process::id());
            let setup = if mysql {
                format!("CREATE TABLE {prefix}_p(id INT PRIMARY KEY) PARTITION BY HASH(id) PARTITIONS 2;
                 CREATE TABLE {prefix}(id INT PRIMARY KEY, parent INT, CONSTRAINT {prefix}_fk FOREIGN KEY(parent) REFERENCES {prefix}(id));
                 CREATE FUNCTION {prefix}_fee(n INT) RETURNS INT DETERMINISTIC RETURN n+1;
                 CREATE PROCEDURE {prefix}_proc() SELECT 1;
                 CREATE TRIGGER {prefix}_tr BEFORE INSERT ON {prefix} FOR EACH ROW SET NEW.id=NEW.id;
                 CREATE EVENT {prefix}_event ON SCHEDULE EVERY 1 DAY DISABLE DO SET @x=1")
            } else {
                format!("CREATE TABLE {prefix}_p(id INT) PARTITION BY RANGE (id);
                 CREATE TABLE {prefix}_child PARTITION OF {prefix}_p DEFAULT;
                 CREATE TABLE {prefix}(id INT PRIMARY KEY, parent INT, CONSTRAINT {prefix}_fk FOREIGN KEY(parent) REFERENCES {prefix}(id), CONSTRAINT {prefix}_positive CHECK (id > 0));
                 CREATE FUNCTION {prefix}_fee(n integer) RETURNS integer LANGUAGE sql AS 'SELECT n+1';
                 CREATE FUNCTION {prefix}_fee(n bigint) RETURNS bigint LANGUAGE sql AS 'SELECT n+2';
                 CREATE PROCEDURE {prefix}_proc() LANGUAGE sql AS 'SELECT 1';
                 CREATE FUNCTION {prefix}_watch() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NEW; END;';
                 CREATE TRIGGER {prefix}_tr BEFORE INSERT ON {prefix} FOR EACH ROW EXECUTE FUNCTION {prefix}_watch();
                 CREATE SEQUENCE {prefix}_no; CREATE TYPE {prefix}_state AS ENUM ('draft','paid');
                 CREATE AGGREGATE {prefix}_total(integer) (SFUNC=int4pl, STYPE=integer, INITCOND='0')")
            };
            tree_sql(&s, &setup).await?;
            tree_sql(
                &s,
                &format!("CREATE INDEX {prefix}_idx ON {prefix}(parent)"),
            )
            .await?;
            let browse = |group: &str, table: &str| {
                tree_run(
                    &s,
                    json!({"action":"browse","group":group,"schema":schema,"parent":table}),
                )
            };
            for (group, suffix) in [
                ("indexes", "idx"),
                ("foreignKeys", "fk"),
                ("triggers", "tr"),
                ("functions", "fee"),
                ("procedures", "proc"),
            ] {
                let list = browse(group, &prefix).await?;
                let found = list
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|v| v[0] == format!("{prefix}_{suffix}"))
                    .collect::<Vec<_>>();
                assert_eq!(
                    found.len(),
                    if !mysql && group == "functions" { 2 } else { 1 },
                    "{group}: {list}"
                );
                if found.len() == 2 {
                    assert_ne!(found[0][1], found[1][1])
                }
                if matches!(group, "functions" | "procedures") {
                    let src=tree_run(&s,json!({"action":"objectSource","group":group,"schema":schema,"name":found[0][0],"identity":found[0][3]})).await?;
                    assert!(src.as_str().unwrap().contains(&prefix))
                }
            }
            let parts = browse("partitions", &format!("{prefix}_p")).await?;
            assert_eq!(parts.as_array().unwrap().len(), if mysql { 2 } else { 1 });
            if mysql {
                assert!(browse("constraints", &prefix)
                    .await?
                    .to_string()
                    .contains("PRIMARY KEY"));
                assert!(browse("events", "")
                    .await?
                    .to_string()
                    .contains(&format!("{prefix}_event")));
                assert!(browse("triggers", "")
                    .await?
                    .to_string()
                    .contains(&format!("{prefix}_tr")));
                tree_sql(&s,&format!("DROP TABLE {prefix},{prefix}_p; DROP EVENT {prefix}_event; DROP FUNCTION {prefix}_fee; DROP PROCEDURE {prefix}_proc")).await?;
            } else {
                for (group, suffix) in [
                    ("constraints", "positive"),
                    ("types", "state"),
                    ("sequences", "no"),
                    ("aggregates", "total"),
                ] {
                    assert!(
                        browse(group, &prefix)
                            .await?
                            .to_string()
                            .contains(&format!("{prefix}_{suffix}")),
                        "{group}"
                    );
                }
                assert!(browse("extensions", "")
                    .await?
                    .to_string()
                    .contains("plpgsql"));
                browse("eventTriggers", "").await?;
                tree_sql(&s,&format!("DROP TABLE {prefix},{prefix}_p; DROP FUNCTION {prefix}_fee(integer),{prefix}_fee(bigint),{prefix}_watch(); DROP PROCEDURE {prefix}_proc(); DROP TYPE {prefix}_state; DROP SEQUENCE {prefix}_no; DROP AGGREGATE {prefix}_total(integer)")).await?;
            }
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn tree_search() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let prefix = format!("find_{}", std::process::id());
            let schema = if mysql {
                s.profile.database.clone()
            } else {
                prefix.clone()
            };
            if !mysql {
                tree_sql(&s, &format!("CREATE SCHEMA {schema}")).await?;
            }
            let table = format!("{schema}.{prefix}_orders");
            tree_sql(&s,&format!("CREATE TABLE {table}(amount INT); CREATE INDEX {prefix}_idx ON {table}(amount)")).await?;
            let note = if mysql {
                format!("ALTER TABLE {table} MODIFY amount INT COMMENT '总金额'")
            } else {
                format!("COMMENT ON COLUMN {table}.amount IS '总金额'")
            };
            tree_sql(&s, &note).await?;
            let search = |term: &str| tree_run(&s, json!({"action":"findObjects","term":term}));
            let hits = search("总金额").await?;
            let index = search(&format!("{prefix}_IDX")).await?;
            assert!(search("%'_17").await?.as_array().unwrap().is_empty());
            tree_sql(
                &s,
                &if mysql {
                    format!("DROP TABLE {table}")
                } else {
                    format!("DROP SCHEMA {schema} CASCADE")
                },
            )
            .await?;
            assert!(
                hits.as_array().unwrap().iter().any(|row| row[0] == schema
                    && row[1] == format!("{prefix}_orders")
                    && row[2] == "tables"
                    && row[6] == "amount"),
                "{hits}"
            );
            assert!(index
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row[2] == "indexes" && row[6] == format!("{prefix}_orders")));
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn tree_permissions() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let role = format!("test_role_{}", std::process::id());
            let create = if mysql {
                format!("CREATE USER `{role}`@`localhost` ACCOUNT LOCK; GRANT SELECT ON helios_check.* TO `{role}`@`localhost`")
            } else {
                format!("CREATE ROLE {role} NOLOGIN; GRANT USAGE ON SCHEMA public TO {role}")
            };
            tree_sql(&s, &create).await?;
            let users = tree_run(&s, json!({"action":"accounts"})).await?;
            let grants = tree_run(
                &s,
                json!({"action":"grants","name":role,"host":"localhost"}),
            )
            .await?;
            let drop_user = if mysql {
                format!("DROP USER `{role}`@`localhost`")
            } else {
                format!("REVOKE USAGE ON SCHEMA public FROM {role}; DROP ROLE {role}")
            };
            tree_sql(&s, &drop_user).await?;
            assert!(users["accounts"]
                .as_array()
                .unwrap()
                .iter()
                .any(|u| u[0] == role));
            assert!(
                grants
                    .to_string()
                    .contains(if mysql { "SELECT" } else { "USAGE" }),
                "{grants}"
            );
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn export_all_rows() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let db = s.database("").await?;
            let table = db::Table {
                schema: if mysql {
                    s.profile.database.clone()
                } else {
                    "public".into()
                },
                name: format!("export_{}", std::process::id()),
            };
            let name = &table.name;
            tree_sql(
                &s,
                &format!("CREATE TABLE {name}(id INT PRIMARY KEY, note VARCHAR(64), blank INT)"),
            )
            .await?;
            let values = (0..1100)
                .map(|i| format!("({i},'=a,\"中\"',NULL)"))
                .collect::<Vec<_>>()
                .join(",");
            tree_sql(&s, &format!("INSERT INTO {name} VALUES {values}")).await?;
            for fmt in ["json", "csv", "tsv"] {
                let mut output = Vec::new();
                assert_eq!(db.export_rows(&table, fmt, &mut output).await?, 1100);
                let text = String::from_utf8(output).unwrap();
                if fmt == "json" {
                    let data: Vec<Value> = serde_json::from_str(&text).unwrap();
                    assert_eq!(data.len(), 1100);
                    assert_eq!(data[0]["note"], "=a,\"中\"");
                    assert!(data[0]["blank"].is_null());
                } else {
                    assert!(text.contains("\"'=a,\"\"中\"\"\""));
                    assert_eq!(text.lines().count(), 1101);
                }
            }
            tree_sql(&s, &format!("DROP TABLE {name}")).await?;
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn tree_restricted_account() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let mut p = s.profile.clone();
            let name = format!("limited_{}", std::process::id());
            p.user = name.clone();
            p.settings.read_only = true;
            let schema = if mysql {
                p.database.clone()
            } else {
                "public".to_owned()
            };
            let actor = if mysql {
                format!("`{name}`@`%`")
            } else {
                name.clone()
            };
            // Use an ephemeral password only for this disposable fixture.
            let mut bytes = [0; 16];
            std::io::Read::read_exact(
                &mut std::fs::File::open("/dev/urandom").unwrap(),
                &mut bytes,
            )
            .unwrap();
            let password = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
            let secret = if mysql { "IDENTIFIED BY" } else { "PASSWORD" };
            tree_sql(&s,&format!("CREATE USER {actor} {secret} '{password}'; CREATE TABLE {name}_yes (id INT); CREATE TABLE {name}_hidden (id INT); GRANT SELECT ON {name}_yes TO {actor}")).await?;
            let (restricted, _) = Session::create(p, password).await?;
            let accounts = tree_run(&restricted, json!({"action":"accounts"})).await?;
            if mysql {
                assert_eq!(accounts["partial"], true);
                assert_eq!(accounts["accounts"][0][0], name);
                assert_eq!(accounts["accounts"][0][1], "%");
            }
            let grants = tree_run(
                &restricted,
                json!({"action":"grants","name":name,"host":"%"}),
            )
            .await?;
            assert!(grants.to_string().contains("SELECT"));
            let objects = tree_run(
                &restricted,
                json!({"action":"objects","schema":schema,"group":"tables"}),
            )
            .await?;
            let matches =
                tree_run(&restricted, json!({"action":"findObjects","term":name})).await?;
            for data in [matches, objects] {
                assert!(data.to_string().contains(&format!("{name}_yes")));
                assert!(!data.to_string().contains(&format!("{name}_hidden")));
            }
            drop(restricted);
            tree_sql(
                &s,
                &format!("DROP TABLE {name}_yes,{name}_hidden; DROP USER {actor}"),
            )
            .await?;
        }
        Ok(())
    })
}
