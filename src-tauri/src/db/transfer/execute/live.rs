use super::*;
use crate::{Profile, Session};
use serde_json::json;
use std::{env, sync::Arc};

#[test]
#[ignore = "requires disposable MySQL and PostgreSQL instances with helios_check"]
fn transfer_between_servers() -> Output<()> {
    tauri::async_runtime::block_on(exercise())
}

async fn exercise() -> Output<()> {
    let sessions = Sessions::default();
    for (id, user, port) in [
        ("mysql", "root", "HELIOS_MY_PORT"),
        ("postgres", "postgres", "HELIOS_PG_PORT"),
    ] {
        let p:Profile=serde_json::from_value(json!({
          "id":id, "kind":id, "host":"127.0.0.1", "port":env::var(port).unwrap().parse::<u16>().unwrap(),
          "database":"helios_check", "user":user,"remember":false,"tls":false
        })).unwrap();
        let (s, _) = Session::create(p, env::var("HELIOS_TEST_PASSWORD").unwrap()).await?;
        sessions.lock().await.insert(id.to_owned(), s);
    }
    let db = |id: &str, schema: &str| json!({"id":id,"schema":schema,"database":"helios_check"});
    let my = db("mysql", "helios_check");
    let pg = db("postgres", "public");
    let mysql = crate::current(&sessions, "mysql")
        .await?
        .database("")
        .await?;
    let postgres = crate::current(&sessions, "postgres")
        .await?
        .database("")
        .await?;
    let name = format!("transfer_{}", std::process::id());
    let other = format!("{name}_db");
    let other_my = json!({"id":"mysql","schema":other,"database":other});
    let other_pg = json!({"id":"postgres","schema":"public","database":other});
    mysql.read(format!("CREATE DATABASE {other}"), 0).await?;
    postgres.read(format!("CREATE DATABASE {other}"), 0).await?;
    mysql.read(format!("CREATE TABLE {name} (id int AUTO_INCREMENT PRIMARY KEY, title varchar(64), amount decimal(16,3), payload blob, id2 int, n INT AS (id2+2) STORED) ENGINE=InnoDB"),0).await?;
    mysql.read(format!("INSERT INTO {name}(title,amount,payload,id2) VALUES ('汉字',13.569,X'FF0001',1),(NULL,100,NULL,2),('',NULL,X'',3)"),0).await?;

    for (a, b, suffix, mode, stop) in [
        (&my, &pg, "", "copy", false),
        (&my, &other_my, "", "copy", false),
        (&pg, &other_pg, "", "copy", false),
        (&pg, &my, "_back", "copy", false),
        (&pg, &pg, "_empty", "structure", false),
        (&pg, &pg, "_partial", "copy", true),
        (&pg, &pg, "_native", "copy", false),
    ] {
        let mut job:Job=serde_json::from_value(json!({"route":{"from":a,"to":b},"id":"test","batchSize":2,"production":false,"tables":[{"source":name,"target":format!("{name}{suffix}"),"mode":mode}]})).unwrap();
        let pair = Pair::open(&sessions, &job.route).await?;
        let spec = &mut job.tables[0];
        let plan = pair.prepare(&job.route, spec).await?;
        assert!(plan.errors.is_empty(), "{:?}", plan.errors);
        spec.stamp = Some(plan.stamp);
        spec.columns = Some(
            plan.fields
                .iter()
                .map(|f| super::super::Mapping {
                    name: f.name.clone(),
                    target: f.target.clone(),
                })
                .collect(),
        );
        let (send, cancel) = watch::channel(false);
        let mut run = Run {
            cancel,
            emit: &|p| {
                if stop && p.committed > 0 {
                    send.send_replace(true);
                }
            },
            status: Progress::default(),
        };
        let result = execute(&pair, &job, &mut run).await?;
        assert_eq!(
            result[0].stage,
            if stop { "cancelled" } else { "done" },
            "{} → {}: {}\n{}\n{}",
            a,
            b,
            result[0].error,
            plan.ddl,
            plan.write_sql
        );
        assert_eq!(
            result[0].committed,
            if stop {
                2
            } else if mode == "structure" {
                0
            } else {
                3
            }
        );
        let dest = pair.target.database(&job.route.to.database).await?;
        let grid = dest
            .read(
                format!("SELECT id,title,amount,n FROM {name}{suffix} ORDER BY id"),
                10,
            )
            .await?;
        assert_eq!(grid.rows.len(), result[0].committed as usize);
        if mode != "structure" {
            assert_eq!(
                grid.rows[0],
                ["1", "汉字", "13.569", "3"].map(|s| Some(s.into()))
            );
            assert_eq!(grid.rows[1][1], None);
            if !stop {
                assert_eq!(grid.rows[2][1], Some("".into()));
            }
            let hex = if dest.kind() == Kind::Mysql {
                "LOWER(HEX(payload))"
            } else {
                "encode(payload,'hex')"
            };
            let binary = dest
                .read(format!("SELECT {hex} FROM {name}{suffix} ORDER BY id"), 10)
                .await?;
            assert_eq!(binary.rows[0][0].as_deref(), Some("ff0001"));
        }
    }
    postgres
        .read(format!("INSERT INTO {name}(title) VALUES('four')"), 0)
        .await?;
    let max = postgres
        .read(format!("SELECT MAX(id) FROM {name}"), 1)
        .await?;
    assert_eq!(max.rows[0][0].as_deref(), Some("4"));
    let mut job:Job=serde_json::from_value(json!({"route":{"from":my,"to":pg},"id":"append","batchSize":2,"production":false,"tables":[{"source":name,"target":format!("{name}_empty"),"mode":"append"}]})).unwrap();
    let pair = Pair::open(&sessions, &job.route).await?;
    let plan = pair.prepare(&job.route, &job.tables[0]).await?;
    assert!(plan.errors.is_empty(), "{:?}", plan.errors);
    assert!(plan.ddl.is_empty());
    let (tx, cancel) = watch::channel(false);
    let mut run = Run {
        cancel,
        emit: &|_| {},
        status: Progress::default(),
    };
    assert!(execute(&pair, &job, &mut run).await.is_err());
    job.tables[0].stamp = Some(plan.stamp);
    let result = execute(&pair, &job, &mut run).await?;
    assert_eq!(result[0].committed, 3, "{}", result[0].error);
    // A duplicate in the final batch rolls back that batch only and stops
    // subsequent tables. A later review must never silently replay the job.
    postgres.read(format!("CREATE TABLE {name}_existing (id integer PRIMARY KEY, title varchar(64), amount numeric(16,3), payload bytea, id2 integer, n integer)"),0).await?;
    postgres
        .read(format!("INSERT INTO {name}_existing(id) VALUES (3)"), 0)
        .await?;
    job.tables[0].target = format!("{name}_existing");
    job.tables.push(
        serde_json::from_value(
            json!({"source":name,"target":format!("{name}_later"),"mode":"structure"}),
        )
        .unwrap(),
    );
    for spec in &mut job.tables {
        spec.stamp = Some(pair.prepare(&job.route, spec).await?.stamp);
    }
    let result = execute(&pair, &job, &mut run).await?;
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].stage, "failed");
    assert_eq!(result[0].committed, 2);
    let count = postgres
        .read(format!("SELECT count(*) FROM {name}_existing"), 1)
        .await?;
    assert_eq!(count.rows[0][0].as_deref(), Some("3"));
    let later = postgres
        .read(format!("SELECT to_regclass('public.{name}_later')"), 1)
        .await?;
    assert_eq!(later.rows[0][0], None);
    drop(pair);
    let mut map = sessions.lock().await;
    let target = Arc::get_mut(map.get_mut("postgres").unwrap()).unwrap();
    target
        .profile
        .settings
        .production_databases
        .push("other".into());
    drop(map);
    let pair = Pair::open(&sessions, &job.route).await?;
    assert!(matches!(execute(&pair, &job, &mut run).await, Err(e) if e.contains("生产环境")));
    job.production = true;
    tx.send_replace(true);
    let cancelled = execute(&pair, &job, &mut run).await?;
    assert_eq!(cancelled[0].stage, "cancelled");
    assert!(!cancelled[0].created);
    Ok(())
}
