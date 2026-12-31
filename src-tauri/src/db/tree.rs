use super::{Kind, Output};
use serde::Deserialize;

// One extra row tells the tree that another page is available.
const PAGE: usize = 201;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Relations {
    Tables,
    Views,
    Materialized,
}

const PG_RELATIONS: &str = "FROM pg_catalog.pg_class t
    JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
    WHERE t.relkind IN ('r','p','f','v','m')
    AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
    AND (pg_catalog.has_any_column_privilege(t.oid,'SELECT, INSERT, UPDATE, REFERENCES')
        OR pg_catalog.has_table_privilege(t.oid,'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'))";

const PG_TYPE: &str =
    "CASE t.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'BASE TABLE' END";

// Both axes of the permission editor share this snapshot. Keep visible relations
// even when no one has a table-level grant. Never expand inherited privileges.
pub(super) fn access_matrix(kind: Kind, schema: &str) -> String {
    let scope = kind.literal(schema);
    if kind == Kind::Mysql {
        format!("SELECT t.table_name,t.table_type,p.grantee,p.privilege_type,p.is_grantable
            FROM information_schema.tables t
            LEFT JOIN information_schema.table_privileges p
              ON BINARY p.table_schema=BINARY t.table_schema AND BINARY p.table_name=BINARY t.table_name
            WHERE BINARY t.table_schema=BINARY {scope}
            ORDER BY BINARY t.table_name")
    } else {
        format!(
            "WITH visible AS (SELECT t.relname, {PG_TYPE} AS kind, t.relacl
            {PG_RELATIONS} AND n.nspname={scope})
            SELECT v.relname,v.kind,r.rolname,a.privilege_type,
                CASE WHEN a.is_grantable THEN 'YES' ELSE 'NO' END
            FROM visible v LEFT JOIN LATERAL pg_catalog.aclexplode(v.relacl) a ON a.grantee<>0
            LEFT JOIN pg_catalog.pg_roles r ON r.oid=a.grantee
            ORDER BY v.relname"
        )
    }
}

pub(super) fn relations(
    kind: Kind,
    schema: &str,
    group: Option<Relations>,
    offset: u32,
) -> Output<String> {
    let name = kind.literal(schema);
    let sql = if kind == Kind::Mysql {
        let filter = match group {
            None => "",
            Some(Relations::Tables) => " AND table_type NOT IN ('VIEW','SYSTEM VIEW')",
            Some(Relations::Views) => " AND table_type IN ('VIEW','SYSTEM VIEW')",
            Some(Relations::Materialized) => return Err("MySQL 不支持物化视图".into()),
        };
        format!("SELECT table_name, table_type, CASE WHEN table_type='BASE TABLE' THEN table_comment END
          FROM information_schema.tables WHERE BINARY table_schema=BINARY {name}{filter} ORDER BY BINARY table_name")
    } else {
        let filter = match group {
            None => "",
            Some(Relations::Tables) => " AND t.relkind IN ('r','p','f')",
            Some(Relations::Views) => " AND t.relkind='v'",
            Some(Relations::Materialized) => " AND t.relkind='m'",
        };
        // Keep a partition reachable at the root if its parent isn't visible in this schema.
        format!("SELECT t.relname, {PG_TYPE}, pg_catalog.obj_description(t.oid,'pg_class')
          {PG_RELATIONS} AND n.nspname={name}{filter}
          AND (NOT t.relispartition OR NOT EXISTS (
             SELECT 1 FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class parent ON i.inhparent=parent.oid
             WHERE i.inhrelid=t.oid AND parent.relnamespace=t.relnamespace
             AND pg_catalog.has_any_column_privilege(parent.oid,'SELECT, INSERT, UPDATE, REFERENCES')))
          ORDER BY t.relname")
    };
    Ok(format!("{sql} LIMIT {PAGE} OFFSET {offset}"))
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum Group {
    Procedures,
    Functions,
    Aggregates,
    Sequences,
    Types,
    Events,
    Extensions,
    EventTriggers,
    Triggers,
    Indexes,
    ForeignKeys,
    Constraints,
    Partitions,
}

// Metadata rows are [name, secondary label, detail, optional identity].
// Identifiers supplied by the webview are compared as data, never as SQL fragments.
pub(super) fn metadata(
    k: Kind,
    group: Group,
    schema: &str,
    table: &str,
    offset: u32,
) -> Output<String> {
    let s = k.literal(schema);
    let t = k.literal(table);
    let query = match k {
        Kind::Mysql => mysql_metadata(group, &s, &t, table.is_empty())?,
        Kind::Postgres => pg_metadata(group, &s, &t)?,
    };
    Ok(format!("{query} ORDER BY 1,2 LIMIT {PAGE} OFFSET {offset}"))
}

fn mysql_metadata(group: Group, s: &str, t: &str, whole_schema: bool) -> Output<String> {
    use Group::*;
    let sql = match group {
        Functions | Procedures => {
            let ty = if matches!(group,Functions) {"FUNCTION"} else {"PROCEDURE"};
            format!("SELECT routine_name, dtd_identifier, routine_comment FROM information_schema.routines
               WHERE BINARY routine_schema=BINARY {s} AND routine_type='{ty}'")
        }
        Events => format!("SELECT event_name,status,CONCAT_WS(' ',event_type,interval_value,interval_field,execute_at,event_comment)
           FROM information_schema.events WHERE BINARY event_schema=BINARY {s}"),
        Triggers => {
            let on = if whole_schema {String::new()} else {format!("AND BINARY event_object_table=BINARY {t}")};
            format!("SELECT trigger_name,event_object_table,CONCAT_WS(' ',action_timing,event_manipulation,action_statement)
                FROM information_schema.triggers WHERE BINARY trigger_schema=BINARY {s} {on}")
        }
        Indexes => format!("SELECT index_name,CONCAT(IF(non_unique=0,'UNIQUE ',''),index_type),
            GROUP_CONCAT(CONCAT_WS(' ',COALESCE(column_name,'(expression)'),IF(collation='D','DESC',NULL)) ORDER BY seq_in_index SEPARATOR ', ')
            FROM information_schema.statistics WHERE BINARY table_schema=BINARY {s} AND BINARY table_name=BINARY {t}
            GROUP BY index_name,non_unique,index_type"),
        ForeignKeys => format!("SELECT constraint_name,CONCAT(referenced_table_schema,'.',referenced_table_name),
            GROUP_CONCAT(CONCAT(column_name,' → ',referenced_column_name) ORDER BY ordinal_position SEPARATOR ', ')
            FROM information_schema.key_column_usage WHERE BINARY table_schema=BINARY {s} AND BINARY table_name=BINARY {t}
            AND referenced_table_name IS NOT NULL GROUP BY constraint_name,referenced_table_schema,referenced_table_name"),
        Constraints => format!("SELECT c.constraint_name, c.constraint_type,
            GROUP_CONCAT(k.column_name ORDER BY k.ordinal_position SEPARATOR ', ')
            FROM information_schema.table_constraints c
            LEFT JOIN information_schema.key_column_usage k ON k.constraint_schema=c.constraint_schema
               AND k.table_name=c.table_name AND k.constraint_name=c.constraint_name
            WHERE BINARY c.table_schema=BINARY {s} AND BINARY c.table_name=BINARY {t} AND c.constraint_type<>'FOREIGN KEY'
            GROUP BY c.constraint_name,c.constraint_type"),
        Partitions => format!("SELECT partition_name, partition_method,
            CONCAT_WS(' ',partition_expression,partition_description,GROUP_CONCAT(subpartition_name ORDER BY subpartition_ordinal_position))
            FROM information_schema.partitions WHERE BINARY table_schema=BINARY {s} AND BINARY table_name=BINARY {t}
            AND partition_name IS NOT NULL GROUP BY partition_name,partition_method,partition_expression,partition_description"),
        _ => return Err("MySQL 不支持该分组".into())
    };
    Ok(sql)
}

fn pg_metadata(group: Group, s: &str, t: &str) -> Output<String> {
    use Group::*;
    let scope = format!(
        "JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname={s} AND c.relname={t} AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
        AND pg_catalog.has_any_column_privilege(c.oid,'SELECT, INSERT, UPDATE, REFERENCES')"
    );
    let sql = match group {
        Procedures | Functions | Aggregates => {
            let types = match group {Procedures => "'p'", Aggregates => "'a'", _ => "'f','w'"};
            let details = if matches!(group,Aggregates) {
                "concat_ws(' · ',pg_catalog.pg_get_function_result(p.oid), 'SFUNC '||a.aggtransfn::text, 'STYPE '||a.aggtranstype::regtype::text)"
            } else {"concat_ws(' · ',pg_catalog.pg_get_function_result(p.oid),pg_catalog.obj_description(p.oid,'pg_proc'))"};
            format!("SELECT p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid),{details},p.oid::text
              FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
              LEFT JOIN pg_catalog.pg_aggregate a ON a.aggfnoid=p.oid
              WHERE n.nspname={s} AND p.prokind IN ({types}) AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                AND pg_catalog.has_function_privilege(p.oid,'EXECUTE')")
        }
        Sequences => format!("SELECT sequencename,data_type::text,concat_ws(' · ','起始 '||start_value,'步长 '||increment_by,
            '最小 '||min_value,'最大 '||max_value,'缓存 '||cache_size,CASE WHEN cycle THEN '循环' END)
            FROM pg_catalog.pg_sequences WHERE schemaname={s} AND pg_catalog.has_schema_privilege(schemaname,'USAGE')
            AND pg_catalog.has_sequence_privilege(pg_catalog.format('%I.%I',schemaname,sequencename),'USAGE,SELECT,UPDATE')"),
        Types => format!("SELECT y.typname, CASE y.typtype WHEN 'e' THEN 'enum' WHEN 'c' THEN 'composite'
            WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range' WHEN 'm' THEN 'multirange' ELSE 'base' END,
            CASE y.typtype WHEN 'e' THEN (SELECT string_agg(e.enumlabel,', ' ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e WHERE e.enumtypid=y.oid)
            WHEN 'c' THEN (SELECT string_agg(a.attname||' '||pg_catalog.format_type(a.atttypid,a.atttypmod),', ' ORDER BY a.attnum)
                FROM pg_catalog.pg_attribute a WHERE a.attrelid=y.typrelid AND a.attnum>0 AND NOT a.attisdropped)
            WHEN 'd' THEN pg_catalog.format_type(y.typbasetype,y.typtypmod)
            WHEN 'r' THEN (SELECT pg_catalog.format_type(r.rngsubtype,NULL) FROM pg_catalog.pg_range r WHERE r.rngtypid=y.oid)
            ELSE pg_catalog.obj_description(y.oid,'pg_type') END
            FROM pg_catalog.pg_type y JOIN pg_catalog.pg_namespace n ON n.oid=y.typnamespace
            LEFT JOIN pg_catalog.pg_class c ON c.oid=y.typrelid
            WHERE n.nspname={s} AND y.typisdefined AND y.typtype IN ('e','d','c','r','m','b') AND y.typelem=0
              AND (y.typrelid=0 OR c.relkind='c') AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
              AND pg_catalog.has_type_privilege(y.oid,'USAGE')"),
        Extensions => "SELECT e.extname,e.extversion,concat_ws(' · ',n.nspname,pg_catalog.obj_description(e.oid,'pg_extension'))
            FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace".into(),
        EventTriggers => "SELECT evtname,evtevent,concat_ws(' · ',evtfoid::regprocedure::text,evtowner::regrole::text,
            CASE WHEN evtenabled='D' THEN '停用' ELSE '启用' END, array_to_string(evttags,', ')) FROM pg_catalog.pg_event_trigger".into(),
        Indexes => format!("SELECT idx.relname,CASE WHEN i.indisprimary THEN 'PRIMARY' WHEN i.indisunique THEN 'UNIQUE' ELSE am.amname END,
            pg_catalog.pg_get_indexdef(idx.oid) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid
            JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid JOIN pg_catalog.pg_am am ON am.oid=idx.relam {scope}"),
        ForeignKeys | Constraints => {
            let filter = if matches!(group,ForeignKeys){"AND x.contype='f'"} else {"AND x.contype<>'f'"};
            format!("SELECT x.conname,CASE x.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'f' THEN x.confrelid::regclass::text
                WHEN 'u' THEN 'UNIQUE' WHEN 'c' THEN 'CHECK' WHEN 'x' THEN 'EXCLUDE' WHEN 'n' THEN 'NOT NULL' END,
                pg_catalog.pg_get_constraintdef(x.oid) FROM pg_catalog.pg_constraint x
                JOIN pg_catalog.pg_class c ON c.oid=x.conrelid {scope} {filter}")
        }
        Triggers => format!("SELECT g.tgname,CASE WHEN g.tgenabled='D' THEN '停用' ELSE '启用' END,
            pg_catalog.pg_get_triggerdef(g.oid,true) FROM pg_catalog.pg_trigger g
            JOIN pg_catalog.pg_class c ON c.oid=g.tgrelid {scope} AND NOT g.tgisinternal"),
        Partitions => format!("SELECT child.relname,cn.nspname,pg_catalog.pg_get_expr(child.relpartbound,child.oid)
            FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class child ON child.oid=i.inhrelid
            JOIN pg_catalog.pg_namespace cn ON cn.oid=child.relnamespace JOIN pg_catalog.pg_class c ON c.oid=i.inhparent
            {scope} AND child.relispartition AND pg_catalog.has_schema_privilege(cn.oid,'USAGE')
            AND pg_catalog.has_any_column_privilege(child.oid,'SELECT, INSERT, UPDATE, REFERENCES')"),
        _ => return Err("PostgreSQL 不支持该分组".into())
    };
    Ok(sql)
}

impl super::Database {
    pub(super) async fn object_source(
        &self,
        group: Group,
        schema: &str,
        name: &str,
        identity: Option<&str>,
    ) -> Output<serde_json::Value> {
        use Group::*;
        let k = self.kind();
        let (sql, idx) = if k == Kind::Mysql {
            let (ty, idx) = match group {
                Functions => ("FUNCTION", 2),
                Procedures => ("PROCEDURE", 2),
                Triggers => ("TRIGGER", 2),
                Events => ("EVENT", 3),
                _ => return Err("不支持该定义".into()),
            };
            (
                format!("SHOW CREATE {ty} {}.{}", k.quote(schema), k.quote(name)),
                idx,
            )
        } else {
            let ty = match group {
                Functions => "'f','w'",
                Procedures => "'p'",
                _ => return Err("不支持该定义".into()),
            };
            let oid = identity
                .and_then(|v| v.parse::<u32>().ok())
                .ok_or("缺少函数标识")?;
            (format!("SELECT pg_catalog.pg_get_functiondef(p.oid)
                FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON p.pronamespace=n.oid
                WHERE p.oid={oid} AND n.nspname={} AND p.proname={} AND p.prokind IN ({ty})
                AND pg_catalog.has_schema_privilege(n.oid,'USAGE') AND pg_catalog.has_function_privilege(p.oid,'EXECUTE')",k.literal(schema),k.literal(name)),0)
        };
        let rows = self.read(sql, 1).await?;
        let text = rows
            .rows
            .first()
            .and_then(|r| r.get(idx))
            .and_then(Option::as_ref)
            .ok_or("对象已变更或无权读取定义，请刷新后重试")?;
        Ok(serde_json::json!(text))
    }
}

// Server-side matches cover unloaded schemas and pages, independently of
// the completion catalog. The last column names the matched field or owner.
pub(super) fn search(kind: Kind, term: &str, offset: u32) -> Output<String> {
    if term.trim().is_empty() || term.len() > 1024 {
        return Err("请输入 1 至 1024 字节的搜索词".into());
    }
    let needle = kind.literal(term);
    let sql = if kind == Kind::Mysql {
        let relation =
            "CASE WHEN t.table_type IN ('VIEW','SYSTEM VIEW') THEN 'views' ELSE 'tables' END";
        format!("SELECT t.table_schema,t.table_name,{relation},NULL,t.table_comment,NULL,NULL
            FROM information_schema.tables t WHERE BINARY t.table_schema=BINARY DATABASE()
            AND LOCATE(LOWER({needle}),LOWER(CONVERT(CONCAT_WS(' ',t.table_name,t.table_comment) USING utf8mb4)))>0
            UNION ALL SELECT t.table_schema,t.table_name,{relation},c.column_type,c.column_comment,NULL,c.column_name
            FROM information_schema.columns c JOIN information_schema.tables t
            ON c.table_schema=t.table_schema AND c.table_name=t.table_name
            WHERE BINARY c.table_schema=BINARY DATABASE()
            AND LOCATE(LOWER({needle}),LOWER(CONVERT(CONCAT_WS(' ',c.column_name,c.column_comment) USING utf8mb4)))>0
            UNION ALL SELECT routine_schema,routine_name,IF(routine_type='FUNCTION','functions','procedures'),dtd_identifier,routine_comment,NULL,NULL
            FROM information_schema.routines WHERE BINARY routine_schema=BINARY DATABASE()
              AND LOCATE(LOWER({needle}),LOWER(CONVERT(routine_name USING utf8mb4)))>0
            UNION ALL SELECT trigger_schema,trigger_name,'triggers',event_object_table,action_timing,NULL,event_object_table
            FROM information_schema.triggers WHERE BINARY trigger_schema=BINARY DATABASE()
              AND LOCATE(LOWER({needle}),LOWER(CONVERT(trigger_name USING utf8mb4)))>0
            UNION ALL SELECT event_schema,event_name,'events',status,NULL,NULL,NULL
            FROM information_schema.events WHERE BINARY event_schema=BINARY DATABASE()
              AND LOCATE(LOWER({needle}),LOWER(CONVERT(event_name USING utf8mb4)))>0
            UNION ALL SELECT table_schema,index_name,'indexes',table_name,index_type,NULL,table_name
            FROM information_schema.statistics WHERE BINARY table_schema=BINARY DATABASE() AND seq_in_index=1
              AND LOCATE(LOWER({needle}),LOWER(CONVERT(index_name USING utf8mb4)))>0
            UNION ALL SELECT constraint_schema,constraint_name,'constraints',table_name,constraint_type,NULL,table_name
            FROM information_schema.table_constraints WHERE BINARY table_schema=BINARY DATABASE() AND constraint_type<>'FOREIGN KEY'
              AND LOCATE(LOWER({needle}),LOWER(CONVERT(constraint_name USING utf8mb4)))>0
            UNION ALL SELECT constraint_schema,constraint_name,'foreignKeys',table_name,referenced_table_name,NULL,table_name
            FROM information_schema.key_column_usage WHERE BINARY constraint_schema=BINARY DATABASE() AND ordinal_position=1 AND referenced_table_name IS NOT NULL
              AND LOCATE(LOWER({needle}),LOWER(CONVERT(constraint_name USING utf8mb4)))>0")
    } else {
        format!("WITH rel AS (SELECT t.oid,n.nspname::text AS ns,t.relname::text AS name,
            CASE t.relkind WHEN 'v' THEN 'views' WHEN 'm' THEN 'materialized' ELSE 'tables' END AS kind,
            pg_catalog.obj_description(t.oid,'pg_class') AS note {PG_RELATIONS}
            AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema')
            SELECT ns,name,kind,NULL::text,note,NULL::text,NULL::text FROM rel
             WHERE strpos(lower(concat_ws(' ',name,note)),lower({needle}))>0
            UNION ALL SELECT r.ns,r.name,r.kind,pg_catalog.format_type(a.atttypid,a.atttypmod),
               pg_catalog.col_description(a.attrelid,a.attnum),NULL,a.attname
             FROM rel r JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid
             WHERE a.attnum>0 AND NOT a.attisdropped AND pg_catalog.has_column_privilege(r.oid,a.attnum,'SELECT')
               AND strpos(lower(concat_ws(' ',a.attname,pg_catalog.col_description(a.attrelid,a.attnum))),lower({needle}))>0
            UNION ALL SELECT n.nspname,p.proname,
              CASE p.prokind WHEN 'p' THEN 'procedures' WHEN 'a' THEN 'aggregates' ELSE 'functions' END,
              pg_catalog.pg_get_function_identity_arguments(p.oid),pg_catalog.pg_get_function_result(p.oid),p.oid::text,NULL
              FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                AND pg_catalog.has_function_privilege(p.oid,'EXECUTE') AND strpos(lower(p.proname),lower({needle}))>0
            UNION ALL SELECT r.ns,i.relname,'indexes',r.name,pg_catalog.pg_get_indexdef(i.oid),NULL,r.name
              FROM rel r JOIN pg_catalog.pg_index x ON x.indrelid=r.oid JOIN pg_catalog.pg_class i ON x.indexrelid=i.oid
              WHERE strpos(lower(i.relname),lower({needle}))>0
            UNION ALL SELECT r.ns,x.conname,CASE WHEN x.contype='f' THEN 'foreignKeys' ELSE 'constraints' END,r.name,
              pg_catalog.pg_get_constraintdef(x.oid),NULL,r.name FROM rel r JOIN pg_catalog.pg_constraint x ON x.conrelid=r.oid
              WHERE strpos(lower(x.conname),lower({needle}))>0
            UNION ALL SELECT r.ns,g.tgname,'triggers',r.name,pg_catalog.pg_get_triggerdef(g.oid,true),NULL,r.name
              FROM rel r JOIN pg_catalog.pg_trigger g ON g.tgrelid=r.oid WHERE NOT g.tgisinternal AND strpos(lower(g.tgname),lower({needle}))>0
            UNION ALL SELECT n.nspname,c.relname,'sequences',NULL,NULL,NULL,NULL
              FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
              WHERE c.relkind='S' AND n.nspname !~ '^pg_' AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
              AND CASE WHEN c.relkind='S' THEN pg_catalog.has_sequence_privilege(c.oid,'USAGE,SELECT,UPDATE') ELSE false END AND strpos(lower(c.relname),lower({needle}))>0
            UNION ALL SELECT n.nspname,y.typname,'types',pg_catalog.format_type(y.oid,NULL),pg_catalog.obj_description(y.oid,'pg_type'),NULL,NULL
              FROM pg_catalog.pg_type y JOIN pg_catalog.pg_namespace n ON n.oid=y.typnamespace LEFT JOIN pg_catalog.pg_class c ON c.oid=y.typrelid
              WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND y.typisdefined AND y.typtype IN ('e','d','c','r','m','b') AND y.typelem=0
                AND (y.typrelid=0 OR c.relkind='c') AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                AND pg_catalog.has_type_privilege(y.oid,'USAGE') AND strpos(lower(y.typname),lower({needle}))>0
            UNION ALL SELECT '',extname,'extensions',extversion,pg_catalog.obj_description(oid,'pg_extension'),NULL,NULL
              FROM pg_catalog.pg_extension WHERE strpos(lower(extname),lower({needle}))>0
            UNION ALL SELECT '',evtname,'eventTriggers',evtevent,evtfoid::regprocedure::text,NULL,NULL
              FROM pg_catalog.pg_event_trigger WHERE strpos(lower(evtname),lower({needle}))>0")
    };
    Ok(format!(
        "{sql} ORDER BY 1,2,3,6,7 LIMIT {PAGE} OFFSET {offset}"
    ))
}
