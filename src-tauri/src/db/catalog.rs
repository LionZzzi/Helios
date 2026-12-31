use super::*;

impl Database {
    pub async fn info(&self) -> Output<Value> {
        let sql = match self {
            Self::My(_) => "SELECT VERSION(), DATABASE()",
            Self::Pg(_) => "SELECT current_setting('server_version'), current_database()",
        };
        let data = self.read(sql.into(), 1).await?;
        let row = data.rows.first().ok_or("未能获取数据库版本")?;
        Ok(json!({"version":row[0],"database":row[1]}))
    }

    // One catalog request per target rather than one round trip per table.
    pub(super) async fn catalog(&self, schema: &str) -> Output<Value> {
        let s = self.kind().literal(schema);
        let sql=match self {
            Self::My(_)=>format!("SELECT c.table_name,c.column_name,c.column_type,c.column_comment,
             CASE WHEN c.ordinal_position=1 AND t.table_type='BASE TABLE' THEN t.table_comment END
             FROM information_schema.columns c JOIN information_schema.tables t
             ON t.table_schema=c.table_schema AND t.table_name=c.table_name
             WHERE c.table_schema={s} ORDER BY c.table_name,c.ordinal_position LIMIT 50001"),
            Self::Pg(_)=>format!("SELECT t.relname,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),
              pg_catalog.col_description(t.oid,a.attnum),CASE WHEN a.attnum=1 THEN pg_catalog.obj_description(t.oid,'pg_class') END,
              n.nspname
              FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class t ON t.oid=a.attrelid
              JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
              WHERE a.attnum>0 AND NOT a.attisdropped AND t.relkind IN ('r','p','v','m','f')
              AND n.nspname=COALESCE(NULLIF({s},''),current_schema())
              AND pg_catalog.has_schema_privilege(n.oid,'USAGE') AND pg_catalog.has_column_privilege(t.oid,a.attnum,'SELECT')
              ORDER BY t.relname,a.attnum LIMIT 50001")
        };
        let rows = self.read(sql, 50_000).await?;
        Ok(json!(rows.rows))
    }

    // Keep pairs in constraint order. Parsing the tree's human-readable
    // definitions would break on quoted names and composite keys.
    pub(super) async fn join_keys(&self, schema: &str) -> Output<Value> {
        let s = self.kind().literal(schema);
        let sql = match self {
            Self::My(_) => format!(
                "SELECT table_schema,table_name,constraint_name,column_name,
                        referenced_table_schema,referenced_table_name,referenced_column_name
                 FROM information_schema.key_column_usage
                 WHERE table_schema={s} AND referenced_table_name IS NOT NULL
                 ORDER BY table_name,constraint_name,ordinal_position LIMIT 10001"
            ),
            Self::Pg(_) => format!(
                "SELECT n.nspname,t.relname,f.conname,a.attname,m.nspname,u.relname,b.attname
                 FROM pg_catalog.pg_constraint f
                 JOIN pg_catalog.pg_class t ON t.oid=f.conrelid
                 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 JOIN pg_catalog.pg_class u ON u.oid=f.confrelid
                 JOIN pg_catalog.pg_namespace m ON m.oid=u.relnamespace
                 CROSS JOIN LATERAL pg_catalog.generate_subscripts(f.conkey,1) AS pos(i)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=f.conkey[pos.i]
                 JOIN pg_catalog.pg_attribute b ON b.attrelid=u.oid AND b.attnum=f.confkey[pos.i]
                 WHERE f.contype='f' AND n.nspname=COALESCE(NULLIF({s},''),current_schema())
                 AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                 AND pg_catalog.has_schema_privilege(m.oid,'USAGE')
                 AND NOT EXISTS (SELECT 1 FROM pg_catalog.generate_subscripts(f.conkey,1) AS k(j)
                    WHERE NOT pg_catalog.has_column_privilege(t.oid,f.conkey[k.j],'SELECT')
                       OR NOT pg_catalog.has_column_privilege(u.oid,f.confkey[k.j],'SELECT'))
                 ORDER BY t.relname,f.conname,pos.i LIMIT 10001"
            ),
        };
        let rows = self.read(sql, 10_000).await?;
        if rows.truncated {
            return Err("外键目录过大，已跳过关联条件补全".into());
        }
        Ok(json!(rows.rows))
    }

    pub(super) async fn mysql_ddl(&self, path: &str) -> Output<String> {
        self.read(format!("SHOW CREATE TABLE {path}"), 1)
            .await?
            .rows
            .first()
            .and_then(|r| r.get(1))
            .and_then(Option::as_ref)
            .map(|s| format!("{s};"))
            .ok_or_else(|| "无法读取表定义".into())
    }

    pub(super) async fn ddl(&self, table: &Table) -> Output<Value> {
        let info = self.columns(table, false).await?;
        if !info.readable {
            return Err("没有读取该对象的权限".into());
        }
        let k = self.kind();
        let path = k.path(table);
        if k == Kind::Mysql {
            return Ok(json!(self.mysql_ddl(&path).await?));
        }
        let oid = format!("{}::regclass", k.literal(&path));
        if info.is_view {
            let view = self
                .read(format!("SELECT pg_catalog.pg_get_viewdef(oid,true), relkind FROM pg_catalog.pg_class WHERE oid={oid}"), 1)
                .await?;
            let select = view
                .rows
                .first()
                .and_then(|r| r[0].as_deref())
                .ok_or("无法读取视图定义")?;
            let prefix = if view.rows[0][1].as_deref() == Some("m") {
                "MATERIALIZED "
            } else {
                ""
            };
            return Ok(json!(format!("CREATE {prefix}VIEW {path} AS\n{select}")));
        }
        let fields=self.read(format!("SELECT quote_ident(attname) || ' ' || format_type(atttypid,atttypmod) ||
          CASE WHEN attidentity='a' THEN ' GENERATED ALWAYS AS IDENTITY' WHEN attidentity='d' THEN ' GENERATED BY DEFAULT AS IDENTITY'
          WHEN attgenerated<>'' THEN ' GENERATED ALWAYS AS ('||pg_get_expr(adbin,adrelid)||') STORED'
          WHEN adbin IS NOT NULL THEN ' DEFAULT '||pg_get_expr(adbin,adrelid) ELSE '' END ||
          CASE WHEN attnotnull THEN ' NOT NULL' ELSE '' END
          FROM pg_catalog.pg_attribute LEFT JOIN pg_catalog.pg_attrdef ON adrelid=attrelid AND adnum=attnum
          WHERE attrelid={oid} AND attnum>0 AND NOT attisdropped ORDER BY attnum"),4096).await?;
        let constraints=self.read(format!("SELECT 'CONSTRAINT '||quote_ident(conname)||' '||pg_get_constraintdef(oid)
           FROM pg_catalog.pg_constraint WHERE conrelid={oid} AND contype IN ('p','f','u','c','x') ORDER BY conname"),4096).await?;
        let lines = fields
            .rows
            .into_iter()
            .chain(constraints.rows)
            .flatten()
            .flatten()
            .collect::<Vec<_>>();
        Ok(json!(format!(
            "-- 根据 PostgreSQL 目录生成的字段与约束摘要\nCREATE TABLE {path} (\n  {}\n);",
            lines.join(",\n  ")
        )))
    }
}
