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

    // Keep pairs in constraint order. Completion needs just the current schema.
    // The ER view also needs incoming references from other PostgreSQL schemas.
    async fn foreign_keys(&self, schema: Option<&str>) -> Output<Grid> {
        let scope = schema.map(|s| self.kind().literal(s));
        let sql = match self {
            Self::My(_) => {
                let (extras, join) = if scope.is_none() {
                    (",r.update_rule,r.delete_rule,r.match_option,r.unique_constraint_name", "LEFT JOIN information_schema.referential_constraints r
                       ON r.constraint_schema=f.constraint_schema AND BINARY r.table_name=BINARY f.table_name
                       AND r.constraint_name=f.constraint_name")
                } else {
                    ("", "")
                };
                let db = scope.as_deref().unwrap_or("DATABASE()");
                format!(
                    "SELECT f.table_schema,f.table_name,f.constraint_name,f.column_name,
                        f.referenced_table_schema,f.referenced_table_name,f.referenced_column_name{extras}
                     FROM information_schema.key_column_usage f {join}
                     WHERE f.table_schema={db} AND f.referenced_table_name IS NOT NULL
                     ORDER BY BINARY f.table_name,f.constraint_name,f.ordinal_position LIMIT 10001"
                )
            }
            Self::Pg(_) => {
                let (filter, extras) = if let Some(s) = scope {
                    (
                        format!("n.nspname=COALESCE(NULLIF({s},''),current_schema())"),
                        "",
                    )
                } else {
                    (
                        "n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'".to_owned(),
                        ",f.confupdtype,f.confdeltype,f.confmatchtype",
                    )
                };
                format!(
                "SELECT n.nspname,t.relname,f.conname,a.attname,m.nspname,u.relname,b.attname{extras}
                 FROM pg_catalog.pg_constraint f
                 JOIN pg_catalog.pg_class t ON t.oid=f.conrelid
                 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 JOIN pg_catalog.pg_class u ON u.oid=f.confrelid
                 JOIN pg_catalog.pg_namespace m ON m.oid=u.relnamespace
                 CROSS JOIN LATERAL pg_catalog.generate_subscripts(f.conkey,1) AS pos(i)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=f.conkey[pos.i]
                 JOIN pg_catalog.pg_attribute b ON b.attrelid=u.oid AND b.attnum=f.confkey[pos.i]
                 WHERE f.contype='f' AND {filter}
                 AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                 AND pg_catalog.has_schema_privilege(m.oid,'USAGE')
                 AND NOT EXISTS (SELECT 1 FROM pg_catalog.generate_subscripts(f.conkey,1) AS k(j)
                    WHERE NOT pg_catalog.has_column_privilege(t.oid,f.conkey[k.j],'SELECT')
                       OR NOT pg_catalog.has_column_privilege(u.oid,f.confkey[k.j],'SELECT'))
                 ORDER BY n.nspname,t.relname,f.conname,pos.i LIMIT 10001"
                )
            }
        };
        self.read(sql, 10_000).await
    }

    pub(super) async fn join_keys(&self, schema: &str) -> Output<Value> {
        let rows = self.foreign_keys(Some(schema)).await?;
        if rows.truncated {
            return Err("外键目录过大，已跳过关联条件补全".into());
        }
        Ok(json!(rows.rows))
    }

    // Three bounded catalog reads independent of table count. An incomplete
    // unique index or foreign key would change the cardinality of the diagram.
    pub(super) async fn er_diagram(&self) -> Output<Value> {
        let (fields, indexes) = match self {
            Self::My(_) => (
                "SELECT c.table_schema,c.table_name,c.column_name,c.column_type,c.is_nullable,
                    c.column_comment,CASE WHEN c.ordinal_position=1 THEN t.table_comment END
                 FROM information_schema.columns c JOIN information_schema.tables t
                   ON t.table_schema=c.table_schema AND BINARY t.table_name=BINARY c.table_name
                 WHERE c.table_schema=DATABASE() AND t.table_type='BASE TABLE'
                   AND FIND_IN_SET('select',c.privileges)>0
                 ORDER BY BINARY c.table_name,c.ordinal_position LIMIT 50001",
                "SELECT table_schema,table_name,index_name,column_name,
                    CASE WHEN index_name='PRIMARY' THEN 'PK' ELSE 'UK' END
                 FROM information_schema.statistics
                 WHERE table_schema=DATABASE() AND non_unique=0
                 ORDER BY BINARY table_name,index_name,seq_in_index LIMIT 50001",
            ),
            Self::Pg(_) => (
                "SELECT n.nspname,t.relname,a.attname,pg_catalog.format_type(a.atttypid,a.atttypmod),
                    CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END,
                    pg_catalog.col_description(t.oid,a.attnum),
                    CASE WHEN row_number() OVER (PARTITION BY t.oid ORDER BY a.attnum)=1
                         THEN pg_catalog.obj_description(t.oid,'pg_class') END
                 FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped
                 WHERE t.relkind IN ('r','p','f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                   AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                   AND pg_catalog.has_column_privilege(t.oid,a.attnum,'SELECT')
                 ORDER BY n.nspname,t.relname,a.attnum LIMIT 50001",
                "SELECT n.nspname,t.relname,k.relname,a.attname,
                    CASE WHEN i.indisprimary THEN 'PK' ELSE 'UK' END
                 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class t ON t.oid=i.indrelid
                 JOIN pg_catalog.pg_class k ON k.oid=i.indexrelid
                 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 CROSS JOIN LATERAL pg_catalog.unnest(i.indkey) WITH ORDINALITY AS col(num,ord)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=col.num
                 WHERE i.indisunique AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL
                   AND col.ord<=i.indnkeyatts AND t.relkind IN ('r','p','f')
                   AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                   AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                   AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS c(num,ord)
                       WHERE c.ord<=i.indnkeyatts AND NOT pg_catalog.has_column_privilege(t.oid,c.num,'SELECT'))
                 ORDER BY n.nspname,t.relname,k.relname,col.ord LIMIT 50001",
            ),
        };
        let columns = self.read(fields.into(), 50_000).await?;
        let keys = self.read(indexes.into(), 50_000).await?;
        let links = self.foreign_keys(None).await?;
        if columns.truncated || keys.truncated || links.truncated {
            return Err(
                "ER 图目录过大，最多读取 50000 个字段、50000 个唯一索引列和 10000 对外键列。"
                    .into(),
            );
        }
        Ok(json!({"columns":columns.rows, "keys":keys.rows, "foreignKeys":links.rows}))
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
