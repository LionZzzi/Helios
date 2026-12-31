use super::{Cell, Database, Kind, Output};
use serde_json::{json, Value};
use std::collections::HashMap;

const MATRIX_OPS: &str = "('SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER')";

impl Database {
    pub(super) async fn accounts(&self) -> Output<Value> {
        let mut partial = false;
        let data = match self {
            Self::Pg(_) => self.read("SELECT rolname,'',concat_ws(' · ',
                 CASE WHEN rolcanlogin THEN '可登录' ELSE '不可登录' END,
                 CASE WHEN rolsuper THEN '超级用户' END,CASE WHEN rolcreatedb THEN '可建库' END,
                 CASE WHEN rolcreaterole THEN '可创建角色' END,CASE WHEN rolreplication THEN '复制' END)
                 FROM pg_catalog.pg_roles ORDER BY rolname<>current_user,rolname".into(), 50_000).await?,
            Self::My(_) => {
                let result = self.read("SELECT User,Host,IF(account_locked='Y','已锁定','正常')
                  FROM mysql.user ORDER BY CONCAT(User,'@',Host)<>CURRENT_USER(),User,Host".into(),50_000).await;
                match result {
                    Ok(data) => data,
                    Err(_) => {
                        partial = true;
                        self.read("SELECT LEFT(CURRENT_USER(),CHAR_LENGTH(CURRENT_USER())-CHAR_LENGTH(SUBSTRING_INDEX(CURRENT_USER(),'@',-1))-1),
                           SUBSTRING_INDEX(CURRENT_USER(),'@',-1),'当前账号'".into(),1).await?
                    }
                }
            }
        };
        if data.truncated {
            return Err("用户数量超过 50000，无法完整加载".into());
        }
        Ok(json!({"accounts":data.rows,"partial":partial}))
    }

    async fn source_rows(&self, sql: String) -> Output<Vec<Vec<Cell>>> {
        let data = self.read(sql, 50_000).await?;
        if data.truncated {
            return Err("授权记录超过 50000 条".into());
        }
        Ok(data.rows)
    }

    // Keep wider grants separate from editable table grants. A single global
    // grant can cover thousands of objects, so never expand it in the catalog.
    pub(super) async fn access_sources(&self, schema: &str) -> Output<Value> {
        if self.kind() != Kind::Mysql {
            return Err("仅 MySQL 支持读取此授权范围".into());
        }
        let scope = Kind::Mysql.literal(schema);
        let settings = self
            .source_rows(
                "SHOW GLOBAL VARIABLES WHERE Variable_name IN
            ('partial_revokes','activate_all_roles_on_login','mandatory_roles')"
                    .into(),
            )
            .await?;
        let setting = |name: &str| {
            settings
                .iter()
                .find(|r| r[0].as_deref() == Some(name))
                .and_then(|r| r[1].as_deref())
        };
        let partial = setting("partial_revokes") == Some("ON");
        let mut missing = Vec::new();
        // USER_PRIVILEGES still lists a global privilege when a database has
        // been excluded. If restrictions cannot be read, omit that source.
        let except = if partial {
            format!("AND NOT EXISTS (
                SELECT 1 FROM mysql.user u
                CROSS JOIN JSON_TABLE(COALESCE(u.User_attributes, JSON_OBJECT()), '$.Restrictions[*]'
                    COLUMNS (db_name VARCHAR(64) PATH '$.Database',
                        NESTED PATH '$.Privileges[*]' COLUMNS (op VARCHAR(64) PATH '$'))) r
                WHERE BINARY p.grantee=BINARY CONCAT(CHAR(39),u.User,CHAR(39),'@',CHAR(39),u.Host,CHAR(39))
                  AND BINARY r.db_name=BINARY {scope} AND r.op=p.privilege_type)")
        } else {
            String::new()
        };
        let global = self.source_rows(format!(
            "SELECT p.grantee,p.privilege_type,p.is_grantable FROM information_schema.user_privileges p
             WHERE p.privilege_type IN {MATRIX_OPS} {except}"
        )).await.unwrap_or_else(|_| {
            missing.push("全局授权");
            Vec::new()
        });

        let matches = if partial {
            format!("BINARY table_schema=BINARY {scope}")
        } else {
            format!(
                "{scope} COLLATE utf8mb4_bin LIKE CONVERT(table_schema USING utf8mb4) ESCAPE 0x5c"
            )
        };
        let mut database = self
            .source_rows(format!(
            "SELECT grantee,privilege_type,is_grantable,table_schema,privilege_type IN {MATRIX_OPS}
             FROM information_schema.schema_privileges WHERE {matches}"
        ))
            .await
            .unwrap_or_else(|_| {
                missing.push("数据库授权");
                Vec::new()
            });
        // MySQL uses the first matching database pattern for each account,
        // even if that entry only contains privileges outside the matrix.
        let mut patterns = HashMap::new();
        database.retain_mut(|row| {
            let relevant = row.pop().flatten().as_deref() == Some("1");
            let pattern = row.pop().flatten();
            let first = patterns
                .entry(row[0].clone())
                .or_insert_with(|| pattern.clone());
            *first == pattern && relevant
        });

        let mut roles = Vec::new();
        if let Some(all) = setting("activate_all_roles_on_login") {
            let active = if all == "ON" {
                "TRUE"
            } else {
                "d.User IS NOT NULL"
            };
            roles = self
                .source_rows(format!(
                    "SELECT CONCAT(CHAR(39),e.TO_USER,CHAR(39),'@',CHAR(39),e.TO_HOST,CHAR(39)),
                        CONCAT(CHAR(39),e.FROM_USER,CHAR(39),'@',CHAR(39),e.FROM_HOST,CHAR(39)),
                        IF({active},'YES','NO')
                 FROM mysql.role_edges e LEFT JOIN mysql.default_roles d
                   ON d.User=e.TO_USER AND d.Host=e.TO_HOST
                  AND d.DEFAULT_ROLE_USER=e.FROM_USER AND d.DEFAULT_ROLE_HOST=e.FROM_HOST"
                ))
                .await
                .unwrap_or_else(|_| {
                    missing.push("登录角色");
                    Vec::new()
                });
        }
        if setting("mandatory_roles").is_some_and(|roles| !roles.is_empty()) {
            missing.push("强制角色");
        }
        let warning = (!missing.is_empty())
            .then(|| format!("未能合并{}，显示的权限可能不完整。", missing.join("、")));
        Ok(json!({"global":global,"database":database,"roles":roles,"warning":warning}))
    }

    pub(super) async fn grants(&self, name: &str, host: &str) -> Output<Value> {
        let k = self.kind();
        let sql = if k == Kind::Mysql {
            format!("SHOW GRANTS FOR {}@{}", k.quote(name), k.quote(host))
        } else {
            // Direct grants in the selected database. Do not present these as
            // effective privileges inherited via PUBLIC, role membership or ownership.
            let target = k.literal(name);
            format!("WITH target AS (SELECT oid FROM pg_catalog.pg_roles WHERE rolname={target})
             SELECT '成员 · '||m.roleid::regrole::text FROM pg_catalog.pg_auth_members m JOIN target t ON m.member=t.oid
             UNION ALL SELECT '数据库 · '||quote_ident(d.datname)||' · '||a.privilege_type FROM pg_catalog.pg_database d
               CROSS JOIN LATERAL pg_catalog.aclexplode(d.datacl) a JOIN target t ON t.oid=a.grantee WHERE d.datname=current_database()
             UNION ALL SELECT '模式 · '||quote_ident(n.nspname)||' · '||a.privilege_type FROM pg_catalog.pg_namespace n
               CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) a JOIN target t ON t.oid=a.grantee
             UNION ALL SELECT CASE WHEN c.relkind='S' THEN '序列' ELSE '表或视图' END||' · '||quote_ident(n.nspname)||'.'||quote_ident(c.relname)||' · '||a.privilege_type
               FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
               CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) a JOIN target t ON t.oid=a.grantee
             UNION ALL SELECT '函数或过程 · '||p.oid::regprocedure::text||' · '||a.privilege_type
               FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) a JOIN target t ON t.oid=a.grantee
             ORDER BY 1")
        };
        let mut data = self.read(sql, 50_000).await?;
        if data.truncated {
            return Err("授权数量超过 50000，无法完整加载".into());
        }
        if k == Kind::Mysql {
            for grant in data.rows.iter_mut().flatten().flatten() {
                if let Some(at) = grant.to_ascii_uppercase().find(" IDENTIFIED ") {
                    grant.truncate(at);
                }
            }
        }
        Ok(json!(data.rows))
    }
}
