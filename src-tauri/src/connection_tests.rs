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
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn query_parameters() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let session = tree_session(mysql).await?;
            let run = |request: Value| tree_run(&session, request);
            let rows = run(json!({
                "action":"query", "task":"bound", "sql":"SELECT :n, :s, :n, :nil, :empty",
                "parameters":[
                    {"name":":n", "kind":"integer", "value":"42", "positions":[7,15]},
                    {"name":":s", "kind":"text", "value":"O'Reilly; -- ? :n", "positions":[11]},
                    {"name":":nil", "kind":"integer", "value":null, "positions":[19]},
                    {"name":":empty", "kind":"text", "value":"", "positions":[25]}
                ]
            }))
            .await?;
            assert_eq!(
                rows["sets"][0]["rows"],
                json!([["42", "O'Reilly; -- ? :n", "42", null, ""]])
            );
            let rows = run(json!({
                "action":"query", "task":"types", "batchSize":1,
                "sql":"SELECT '😀', :n, :d, :ts, :b, :m",
                "parameters":[
                    {"name":":n","kind":"integer","value":"9007199254740993","positions":[13]},
                    {"name":":d","kind":"date","value":"2024-02-29","positions":[17]},
                    {"name":":ts","kind":"timestamp","value":"2026-12-31 03:04:05","positions":[21]},
                    {"name":":b","kind":"boolean","value":"true","positions":[26]},
                    {"name":":m","kind":"decimal","value":"12345678901234567890.123400","positions":[30]}
                ]
            })).await?;
            let boolean = if mysql { "1" } else { "t" };
            assert_eq!(
                rows["sets"][0]["rows"],
                json!([[
                    "😀",
                    "9007199254740993",
                    "2024-02-29",
                    "2026-12-31 03:04:05",
                    boolean,
                    "12345678901234567890.123400"
                ]])
            );
            let native = if mysql {
                json!({"action":"query","sql":"SELECT 'ignored ?' AS txt, ? AS a, ? AS b", "task":"native",
                  "parameters":[{"name":"?1","kind":"integer","value":"2","positions":[27]},
                                {"name":"?2","kind":"integer","value":"1","positions":[35]}]})
            } else {
                json!({"action":"query","sql":"SELECT $2::int AS a, $1::int AS b", "task":"native",
                  "parameters":[{"name":"$1","kind":"integer","value":"1","positions":[21]},
                                {"name":"$2","kind":"integer","value":"2","positions":[7]}]})
            };
            let row = run(native).await?;
            let row = row["sets"][0]["rows"][0].as_array().unwrap();
            assert_eq!(&row[row.len() - 2..], &["2", "1"]);
            let batch = run(json!({"action":"query","task":"stream","batchSize":1,
                "sql":"SELECT :n AS v UNION ALL SELECT :n + 1 UNION ALL SELECT :n + 2;",
                "parameters":[{"name":":n","kind":"integer","value":"101","positions":[7,32,56]}]
            }))
            .await?;
            assert_eq!(batch["sets"][0]["rows"], json!([["101"]]));
            assert_eq!(
                run(json!({"action":"countRows","resultId":"stream","task":"total"})).await?,
                3
            );
            run(json!({"action":"fetchNext","resultId":"stream","offset":1,"size":5})).await?;
            assert_eq!(
                run(json!({"action":"readRows","resultId":"stream","offset":1,"size":2})).await?,
                json!([["102"], ["103"]])
            );
            run(json!({"action":"closeResult","resultId":"stream"})).await?;
            let optional = run(json!({
                "action":"query","task":"named","sql":"SELECT ${city} AS city, [$day] AS day",
                "parameters":[{"name":"${city}","kind":"text","value":"杭州","positions":[7]},
                              {"name":"[$day]","kind":"text","value":"001","positions":[24]}]
            }))
            .await?;
            assert_eq!(optional["sets"][0]["rows"], json!([["杭州", "001"]]));
            let projection = if mysql {
                "SELECT :n, CAST(18446744073709551615 AS UNSIGNED), JSON_OBJECT('x', 1), UNHEX('00ff')"
            } else {
                "SELECT :n, 18446744073709551615::numeric, '{\"x\": 1}'::jsonb, decode('00ff','hex')"
            };
            let grid = run(
                json!({"action":"query","task":"projection","sql":projection,
                    "parameters":[{"name":":n","kind":"text","value":"42","positions":[7]}]
                }),
            )
            .await?;
            let binary = if mysql { "0x00ff" } else { "\\x00ff" };
            assert_eq!(
                grid["sets"][0]["rows"],
                json!([["42", "18446744073709551615", "{\"x\": 1}", binary]])
            );
            for (sql, positions) in [
                ("SELECT :n; SELECT :n", vec![7, 18]),
                ("SELECT :n", vec![8]),
                ("SELECT :n, $1", vec![7]),
                ("SELECT :n /* :n */", vec![7, 13]),
            ] {
                let response = run(json!({"action":"query","task":"invalid","confirmed":true,"sql":sql,
                    "parameters":[{"name":":n","kind":"integer","value":"1","positions":positions}]
                })).await;
                assert!(response.is_err(), "{sql}");
            }
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn bound_transactions_and_plans() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let run = |request: Value| tree_run(&s, request);
            let table = format!("bound_{}", std::process::id());
            tree_sql(
                &s,
                &format!("CREATE TABLE {table} (id INT PRIMARY KEY, name VARCHAR(60))"),
            )
            .await?;
            let insert = format!("INSERT INTO {table} VALUES (:id, :name)");
            let id =
                |pos: usize| json!({"name":":id","kind":"integer","value":"42","positions":[pos]});
            let mut write = json!({"action":"query","task":"write","sql":insert,"parameters":[id(insert.find(":id").unwrap()),
                {"name":":name","kind":"text","value":"x'; -- ","positions":[insert.find(":name").unwrap()]}]});
            assert!(run(write.clone()).await.unwrap_err().contains("请先确认"));
            run(json!({"action":"transaction","op":"begin","token":"tx"})).await?;
            write["confirmed"] = json!(true);
            write["transaction"] = json!("tx");
            assert_eq!(run(write).await?["sets"][0]["affected"], 1);
            let select = format!("SELECT name FROM {table} WHERE id = :id");
            let mut read = json!({"action":"query","task":"read","sql":select,"transaction":"tx",
                "parameters":[id(select.find(":id").unwrap())]});
            assert_eq!(
                run(read.clone()).await?["sets"][0]["rows"],
                json!([["x'; -- "]])
            );
            run(json!({"action":"transaction","op":"rollback","token":"tx"})).await?;
            read["transaction"] = Value::Null;
            assert_eq!(run(read).await?["sets"][0]["rows"], json!([]));
            for analyze in [false, true] {
                let prefix = match (mysql, analyze) {
                    (true, false) => "EXPLAIN FORMAT=JSON ",
                    (true, true) => "EXPLAIN ANALYZE FORMAT=TREE ",
                    (false, false) => "EXPLAIN (FORMAT JSON) ",
                    (false, true) => "EXPLAIN (ANALYZE, BUFFERS TRUE, TIMING TRUE, FORMAT JSON) ",
                };
                let sql = format!("{prefix}{select}");
                let plan=run(json!({"action":"query","task":"plan","sql":sql,"analyze":analyze,"confirmed":analyze,
                    "parameters":[id(sql.find(":id").unwrap())]})).await?;
                assert!(plan["sets"][0]["rows"][0][0]
                    .as_str()
                    .is_some_and(|plan| !plan.is_empty()));
            }
            tree_sql(&s, &format!("DROP TABLE {table}")).await?;
        }
        Ok(())
    })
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
    let analyze = |statement: &str| {
        Request::Query(db::Query {
            sql: statement.to_owned(),
            analyze: true,
            confirmed: true,
            task: "measure".into(),
            ..Default::default()
        })
    };
    let prefix = if mysql {
        "EXPLAIN ANALYZE FORMAT=TREE"
    } else {
        "EXPLAIN (ANALYZE, BUFFERS TRUE, TIMING TRUE, FORMAT JSON)"
    };
    let measured = format!("{prefix} {count}");
    let actual = s.handle(name.clone(), analyze(&measured)).await?;
    let raw = actual["sets"][0]["rows"][0][0].as_str().unwrap();
    if mysql {
        assert!(raw.contains("actual time=") && raw.contains("loops=1"));
    } else {
        let data: Value = serde_json::from_str(raw).unwrap();
        assert!(data[0]["Execution Time"].is_number());
        assert!(data[0]["Plan"]["Shared Hit Blocks"].is_number());
        assert!(data[0]["Plan"]["Actual Total Time"].is_number());
        let plain = s
            .handle(
                name.clone(),
                analyze(&format!(
                    "EXPLAIN (ANALYZE, BUFFERS FALSE, TIMING FALSE, FORMAT JSON) {count}"
                )),
            )
            .await?;
        let data: Value =
            serde_json::from_str(plain["sets"][0]["rows"][0][0].as_str().unwrap()).unwrap();
        assert!(data[0]["Execution Time"].is_number());
        assert!(data[0]["Plan"]["Actual Rows"].is_number());
        assert!(data[0]["Plan"].get("Actual Total Time").is_none());
        assert!(data[0]["Plan"].get("Shared Hit Blocks").is_none());
        let write_cte = format!(
            "{prefix} WITH changed AS (DELETE FROM {table} RETURNING id) SELECT * FROM changed"
        );
        assert!(s
            .handle(name.clone(), analyze(&write_cte))
            .await
            .unwrap_err()
            .contains("只读"));
    }
    s.handle(
        name.clone(),
        analyze(&format!(
            "{prefix} WITH items AS (SELECT id FROM {table}) SELECT COUNT(*) FROM items"
        )),
    )
    .await?;
    assert!(read(&measured).await.unwrap_err().contains("确认"));
    for invalid in [
        format!("{prefix} DELETE FROM {table}"),
        format!("{prefix} SELECT * FROM {table} FOR UPDATE"),
        format!("{measured}; SELECT 2"),
        format!("DELETE FROM {table}"),
    ] {
        assert!(s.handle(name.clone(), analyze(&invalid)).await.is_err());
    }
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
        let Request::Query(mut attached) = analyze(&measured) else {
            unreachable!()
        };
        attached.transaction = Some("tab".into());
        assert!(s
            .handle(name.clone(), Request::Query(attached))
            .await
            .unwrap_err()
            .contains("独立只读"));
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
    ro.handle(name.clone(), analyze(&measured)).await?;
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
        .handle(name.clone(), analyze(&measured))
        .await
        .unwrap_err()
        .contains("生产"));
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
fn access_matrix() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let name = format!("matrix_{}", std::process::id());
            let (schema, actor, key) = if mysql {
                (
                    "helios_check",
                    format!("`{name}`@`%`"),
                    format!("'{name}'@'%'"),
                )
            } else {
                ("public", name.clone(), name.clone())
            };
            let table = s.profile.kind.quote(&format!("{name}.a"));
            let create = if mysql { "CREATE USER" } else { "CREATE ROLE" };
            tree_sql(
                &s,
                &format!(
                    "{create} {actor}; CREATE TABLE {table}(id INT);
                CREATE VIEW {name}_v AS SELECT id FROM {table};
                GRANT SELECT, UPDATE ON {table} TO {actor} WITH GRANT OPTION"
                ),
            )
            .await?;
            let read = || tree_run(&s, json!({"action":"accessMatrix","schema":schema}));
            let granted = read().await?;
            // The permissions panel sends all changes in one confirmed request.
            let target = format!("{}.{table}", s.profile.kind.quote(schema));
            let target = if mysql {
                target
            } else {
                format!("TABLE {target}")
            };
            tree_run(&s, json!({
                "action":"query", "task":"access-apply", "confirmed":true,
                "schema": if mysql { None } else { Some(schema) },
                "sql":format!("GRANT INSERT ON {target} TO {actor};\nREVOKE UPDATE ON {target} FROM {actor};")
            })).await?;
            let revoked = read().await?;
            tree_sql(
                &s,
                &format!("DROP VIEW {name}_v; DROP TABLE {table}; DROP USER {actor}"),
            )
            .await?;
            let has = |rows: &Value, op: &str| {
                rows.as_array().unwrap().iter().any(|r| {
                    r[0] == format!("{name}.a") && r[2] == key && r[3] == op && r[4] == "YES"
                })
            };
            assert!(
                has(&granted, "SELECT") && has(&granted, "UPDATE"),
                "{granted}"
            );
            assert!(
                has(&revoked, "SELECT") && !has(&revoked, "UPDATE"),
                "{revoked}"
            );
            assert!(
                revoked
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r[0] == format!("{name}.a") && r[2] == key && r[3] == "INSERT"),
                "{revoked}"
            );
            assert!(granted
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r[0] == format!("{name}_v") && r[1] == "VIEW" && r[2].is_null()));
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL 8 with helios_check"]
fn access_sources() -> Output<()> {
    tauri::async_runtime::block_on(async {
        let s = tree_session(true).await?;
        let name = format!("access_{}", std::process::id());
        let user = format!("'{name}'@'%'");
        let role = format!("'{name}_role'@'%'");
        let variables = tree_run(
            &s,
            json!({"action":"query","task":"fixture","sql":"SELECT @@global.partial_revokes"}),
        )
        .await?;
        let partial = variables["sets"][0]["rows"][0][0] == "1";
        let pattern = if partial {
            "helios_check"
        } else {
            r"helios\_check"
        };
        tree_sql(
            &s,
            &format!(
                "CREATE USER {user}; CREATE ROLE {role};
            GRANT SELECT, DELETE ON *.* TO {user} WITH GRANT OPTION;
            GRANT INSERT ON `{pattern}`.* TO {role};
            GRANT {role} TO {user}; SET DEFAULT ROLE {role} TO {user}"
            ),
        )
        .await?;
        if partial {
            tree_sql(&s, &format!("REVOKE DELETE ON helios_check.* FROM {user}")).await?;
        } else {
            tree_sql(&s, &format!("GRANT UPDATE ON `helios%`.* TO {role}")).await?;
        }
        let read = |scope: &str| tree_run(&s, json!({"action":"accessSources", "schema":scope}));
        let data = read("helios_check").await?;
        let other = read("heliosXcheck").await?;
        tree_sql(&s, &format!("DROP USER {user}; DROP ROLE {role}")).await?;
        assert!(data["warning"].is_null(), "{data}");
        let has =
            |data: &Value, key: &str, row: Value| data[key].as_array().unwrap().contains(&row);
        assert!(
            has(&data, "global", json!([user, "SELECT", "YES"])),
            "{data}"
        );
        assert_eq!(
            has(&data, "global", json!([user, "DELETE", "YES"])),
            !partial,
            "{data}"
        );
        assert!(has(&other, "global", json!([user, "DELETE", "YES"])));
        assert!(
            has(&data, "database", json!([role, "INSERT", "NO"])),
            "{data}"
        );
        assert!(!has(&other, "database", json!([role, "INSERT", "NO"])));
        assert!(!has(&data, "database", json!([role, "UPDATE", "NO"])));
        assert_eq!(
            has(&other, "database", json!([role, "UPDATE", "NO"])),
            !partial
        );
        assert!(has(&data, "roles", json!([user, role, "YES"])), "{data}");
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
                let sources = tree_run(
                    &restricted,
                    json!({"action":"accessSources","schema":schema}),
                )
                .await?;
                assert!(
                    sources["global"].as_array().unwrap().is_empty(),
                    "{sources}"
                );
                assert!(
                    sources["database"].as_array().unwrap().is_empty(),
                    "{sources}"
                );
                assert!(sources["roles"].as_array().unwrap().is_empty(), "{sources}");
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
            let matrix = tree_run(
                &restricted,
                json!({"action":"accessMatrix","schema":schema}),
            )
            .await?;
            assert!(matrix.to_string().contains("SELECT"), "{matrix}");
            for data in [matches, objects, matrix] {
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

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn completion_join_keys() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [false, true] {
            let s = tree_session(mysql).await?;
            let schema = if mysql { "helios_check" } else { "public" };
            let requested = if mysql { schema } else { "" };
            let parent = format!("join_parent_{}", std::process::id());
            let child = format!("join_child_{}", std::process::id());
            tree_sql(&s, &format!("CREATE TABLE {parent}(tenant INT, id INT, PRIMARY KEY (tenant,id));
                CREATE TABLE {child}(buyer INT, org INT, CONSTRAINT fk_buyer FOREIGN KEY (org,buyer) REFERENCES {parent}(tenant,id))")).await?;
            let keys = tree_run(&s, json!({"action":"joinKeys","schema":requested})).await;
            let catalog = tree_run(&s, json!({"action":"catalog","schema":requested})).await;
            tree_sql(&s, &format!("DROP TABLE {child}; DROP TABLE {parent}")).await?;
            assert!(catalog?
                .as_array()
                .unwrap()
                .iter()
                .any(|r| { r[0] == child && r[1] == "buyer" && (mysql || r[5] == schema) }));
            let keys = keys?;
            let rows: Vec<_> = keys
                .as_array()
                .unwrap()
                .iter()
                .filter(|r| r[1] == child)
                .collect();
            assert_eq!(
                json!(rows),
                json!([
                    [schema, child, "fk_buyer", "org", schema, parent, "tenant"],
                    [schema, child, "fk_buyer", "buyer", schema, parent, "id"]
                ])
            );
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn query_batches() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let table = format!("batches_{}", std::process::id());
            tree_sql(&s, &format!("CREATE TABLE {table}(id INT PRIMARY KEY)")).await?;
            let values = (1..=1200)
                .map(|n| format!("({n})"))
                .collect::<Vec<_>>()
                .join(",");
            tree_sql(&s, &format!("INSERT INTO {table} VALUES {values}")).await?;
            let select = |sql: String, task: &str| json!({"action":"query","sql":sql,"batchSize":500,"task":task});
            let next = |offset, size| json!({"action":"fetchNext","resultId":"rows","offset":offset,"size":size});
            let page =
                |offset| json!({"action":"readRows","resultId":"rows","offset":offset,"size":3});
            let count = || json!({"action":"countRows","resultId":"rows","task":"count"});
            let close = || json!({"action":"closeResult","resultId":"rows"});
            let sql = format!("WITH ids AS (SELECT id FROM {table}) SELECT id FROM ids GROUP BY id HAVING id > 10 ORDER BY id LIMIT 1001;");
            let first = tree_run(&s, select(sql, "rows")).await?;
            let grid = &first["sets"][0];
            assert_eq!(grid["rows"].as_array().unwrap().len(), 500);
            assert_eq!(grid["rows"][0][0], "11");
            assert_eq!(grid["hasMore"], true);
            assert_eq!(grid["canCount"], true);
            assert_eq!(grid["resultId"], "rows");
            assert_eq!(tree_run(&s, count()).await?, 1001);
            assert!(s
                .editor
                .fetch_next("other", "rows", 500, 500)
                .await
                .is_err());
            assert_eq!(
                tree_run(&s, next(500, 500)).await?,
                json!({"loadedRows":1000,"hasMore":true})
            );
            assert!(tree_run(&s, next(500, 500)).await.is_err());
            assert_eq!(
                tree_run(&s, page(499)).await?,
                json!([["510"], ["511"], ["512"]])
            );
            assert_eq!(
                tree_run(&s, next(1000, 100)).await?,
                json!({"loadedRows":1001,"hasMore":false})
            );
            assert_eq!(tree_run(&s, page(1000)).await?, json!([["1011"]]));
            tree_run(&s, close()).await?;
            assert!(tree_run(&s, page(0)).await.is_err());
            assert!(tree_run(&s, count()).await.is_err());
            for n in [0, 1, 500] {
                let short = tree_run(
                    &s,
                    select(format!("SELECT id FROM {table} LIMIT {n}"), "rows"),
                )
                .await?;
                assert_eq!(short["sets"][0]["loadedRows"], n);
                assert_eq!(short["sets"][0]["hasMore"], false);
            }
            let read = select(format!("SELECT * FROM {table} ORDER BY id"), "rows");
            tree_run(&s, read).await?;
            s.editor.cancel("rows").await?;
            assert!(tree_run(&s, next(500, 500)).await.is_err());
            assert_eq!(
                tree_run(&s, page(497)).await?,
                json!([["498"], ["499"], ["500"]])
            );
            tree_run(&s, close()).await?;
            let duplicate = select(
                format!("SELECT id, id, NULL AS blank FROM {table} ORDER BY id; -- 两个同名列"),
                "rows",
            );
            tree_run(&s, duplicate).await?;
            assert_eq!(tree_run(&s, count()).await?, 1200);
            let mut output = tempfile::tempfile().unwrap();
            use std::io::{Read, Seek};
            let n = s
                .editor
                .export_result(
                    &s.profile.database,
                    "rows",
                    500,
                    "json".into(),
                    output.try_clone().unwrap(),
                )
                .await?;
            assert_eq!(n, 500);
            output.rewind().unwrap();
            let mut data = String::new();
            output.read_to_string(&mut data).unwrap();
            let saved: Vec<Value> = serde_json::from_str(&data).unwrap();
            assert_eq!(saved[499], json!({"id":"500","id_2":"500","blank":null}));
            tree_run(&s, close()).await?;

            // Byte-limited batches and a spill to disk before the final row.
            let wide = select(
                format!("SELECT id, repeat('x',50000) AS note FROM {table} ORDER BY id LIMIT 225"),
                "rows",
            );
            let first = tree_run(&s, wide).await?;
            let mut loaded = first["sets"][0]["loadedRows"].as_u64().unwrap() as usize;
            assert!(loaded > 0 && loaded < 225);
            while loaded < 225 {
                let progress = tree_run(&s, next(loaded, 500)).await?;
                let n = progress["loadedRows"].as_u64().unwrap() as usize;
                assert!(n > loaded);
                loaded = n;
                assert_eq!(progress["hasMore"], loaded < 225);
            }
            assert_eq!(tree_run(&s, page(224)).await?[0][0], "225");
            assert_eq!(
                tree_run(&s, page(0)).await?[0][1].as_str().unwrap().len(),
                50000
            );
            tree_run(&s, close()).await?;

            let slow = if mysql {
                "SELECT SLEEP(8)"
            } else {
                "SELECT pg_sleep(8)"
            };
            let stop = async {
                tokio::time::sleep(Duration::from_millis(250)).await;
                s.editor.cancel("slow").await
            };
            let (result, cancelled) = tokio::join!(tree_run(&s, select(slow.into(), "slow")), stop);
            cancelled?;
            assert!(result.unwrap_err().contains("已停止"));
            // A second open result is independent. The third cannot exhaust
            // the pool, and reconnect transfers the cache without replaying SQL.
            let read = |task: &str| select(format!("SELECT id FROM {table} ORDER BY id"), task);
            tree_run(&s, read("rows")).await?;
            tree_run(&s, read("second")).await?;
            assert!(tree_run(&s, read("third"))
                .await
                .unwrap_err()
                .contains("已有两个"));
            assert_eq!(tree_run(&s, count()).await?, 1200);
            s.editor.close_result(&s.profile.database, "second").await?;
            tree_run(&s, read("third")).await?;
            let new = tree_session(mysql).await?;
            s.editor.transfer_results(&new.editor).await;
            assert!(tree_run(&s, page(0)).await.is_err());
            assert_eq!(tree_run(&new, page(0)).await?, json!([["1"], ["2"], ["3"]]));
            assert!(tree_run(&new, next(500, 500)).await.is_err());
            new.editor.clear().await;
            tree_sql(&s, &format!("DROP TABLE {table}")).await?;
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn million_row_result() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let sql = if mysql {
                "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
                 SELECT (a.i - 1) * 1000 + b.i AS id FROM n a CROSS JOIN n b ORDER BY id"
            } else {
                "SELECT generate_series(1, 1000000) AS id"
            };
            let query = json!({"action":"query","sql":sql,"task":"million","batchSize":5000});
            let first = tree_run(&s, query).await?;
            assert_eq!(first["sets"][0]["loadedRows"], 5000);
            assert_eq!(first["sets"][0]["rows"][0][0], "1");
            for offset in (5000..1_000_000).step_by(5000) {
                let next = s
                    .editor
                    .fetch_next(&s.profile.database, "million", offset, 5000)
                    .await?;
                assert_eq!(next["loadedRows"], offset + 5000);
                assert_eq!(next["hasMore"], offset + 5000 < 1_000_000);
            }
            for offset in [999_999, 499_999, 5000, 0] {
                let row = s
                    .editor
                    .read_rows(&s.profile.database, "million", offset, 1)
                    .await?;
                assert_eq!(row[0][0], (offset + 1).to_string());
            }
            s.editor.clear().await;
        }
        Ok(())
    })
}

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn er_diagram_catalog() -> Output<()> {
    tauri::async_runtime::block_on(async {
        for mysql in [true, false] {
            let s = tree_session(mysql).await?;
            let schema = if mysql { "helios_check" } else { "public" };
            let other = format!("er_schema_{}", std::process::id());
            let parent = format!("er_parent_{}", std::process::id());
            let child = format!("er_child_{}", std::process::id());
            let (setup, target, cleanup) = if mysql {
                (String::new(), schema, String::new())
            } else {
                (
                    format!("CREATE SCHEMA {other};"),
                    other.as_str(),
                    format!("DROP SCHEMA {other};"),
                )
            };
            tree_sql(&s, &format!("{setup}
                CREATE TABLE {target}.{parent}(tenant INT, id INT, PRIMARY KEY (tenant,id));
                CREATE TABLE {child}(id INT PRIMARY KEY, buyer INT, org INT NOT NULL,
                  CONSTRAINT er_uq UNIQUE (buyer,org),
                  CONSTRAINT er_fk FOREIGN KEY (org,buyer) REFERENCES {target}.{parent}(tenant,id) ON DELETE CASCADE);
                CREATE VIEW {child}_v AS SELECT id FROM {child}")).await?;
            if !mysql {
                tree_sql(
                    &s,
                    &format!(
                        "CREATE UNIQUE INDEX er_partial ON {child}(buyer) WHERE org=1;
                    CREATE UNIQUE INDEX er_incl ON {child}(org) INCLUDE(buyer)"
                    ),
                )
                .await?;
            }
            let diagram = tree_run(&s, json!({"action":"erDiagram"})).await;
            tree_sql(&s, &format!("DROP VIEW {child}_v; DROP TABLE {child}; DROP TABLE {target}.{parent}; {cleanup}")).await?;
            let diagram = diagram?;
            let columns = diagram["columns"].as_array().unwrap();
            assert!(columns
                .iter()
                .any(|c| c[0] == schema && c[1] == child && c[2] == "buyer" && c[4] == "YES"));
            assert!(columns
                .iter()
                .any(|c| c[1] == child && c[2] == "org" && c[4] == "NO"));
            assert!(!columns.iter().any(|c| c[1] == format!("{child}_v")));
            let keys = diagram["keys"].as_array().unwrap();
            assert_eq!(
                keys.iter()
                    .filter(|k| k[1] == parent && k[4] == "PK")
                    .count(),
                2
            );
            assert_eq!(
                keys.iter()
                    .filter(|k| k[1] == child && k[4] == "UK")
                    .count(),
                if mysql { 2 } else { 3 }
            );
            let pairs: Vec<_> = diagram["foreignKeys"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|f| f[1] == child)
                .collect();
            assert_eq!(pairs.len(), 2);
            assert_eq!(pairs[0][2], "er_fk");
            assert_eq!(pairs[0][3], "org");
            assert_eq!(pairs[0][4], target);
            assert_eq!(pairs[0][6], "tenant");
            assert_eq!(pairs[1][3], "buyer");
            assert_eq!(pairs[1][6], "id");
            assert_eq!(pairs[1][8], if mysql { "CASCADE" } else { "c" });
            if mysql {
                assert_eq!(pairs[0][10], "PRIMARY");
            }
        }
        Ok(())
    })
}
