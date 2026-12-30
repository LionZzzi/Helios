use super::{Database, Kind, Output};
use serde_json::{json, Value};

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
