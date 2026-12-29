use super::{err, Database, Output, Table};
use serde_json::{json, Value};

// These requests take only identifiers. Definitions come from the visible
// catalog and are parsed on the client, never submitted as executable SQL.
impl Database {
    pub(super) async fn view_definition(&self, table: &Table) -> Output<Value> {
        let definition: Option<String> = match self {
            Self::My(pool) => sqlx::query_scalar(
                "SELECT view_definition FROM information_schema.views
                 WHERE BINARY table_schema=BINARY ? AND BINARY table_name=BINARY ?
                 AND view_definition IS NOT NULL AND CHAR_LENGTH(view_definition)<=250000",
            )
            .bind(&table.schema)
            .bind(&table.name)
            .fetch_optional(pool)
            .await
            .map_err(err)?,
            Self::Pg(pool) => sqlx::query_scalar(
                "SELECT view_definition::text FROM information_schema.views
                 WHERE table_schema=$1 AND table_name=$2 AND view_definition IS NOT NULL
                 AND length(view_definition)<=250000",
            )
            .bind(&table.schema)
            .bind(&table.name)
            .fetch_optional(pool)
            .await
            .map_err(err)?,
        };
        Ok(json!(definition))
    }

    pub(super) async fn view_consumers(&self, table: &Table) -> Output<Value> {
        let rows: Vec<(String, String)> = match self {
            Self::My(pool) => sqlx::query_as(
                "SELECT DISTINCT view_schema,view_name FROM information_schema.view_table_usage
                 WHERE BINARY table_schema=BINARY ? AND BINARY table_name=BINARY ?
                 AND view_schema=DATABASE() ORDER BY 1,2 LIMIT 51",
            )
            .bind(&table.schema)
            .bind(&table.name)
            .fetch_all(pool)
            .await
            .map_err(err)?,
            Self::Pg(pool) => sqlx::query_as(
                "SELECT DISTINCT vn.nspname::text,v.relname::text
                 FROM pg_catalog.pg_class t
                 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
                 JOIN pg_catalog.pg_depend d ON d.refobjid=t.oid
                    AND d.classid='pg_catalog.pg_rewrite'::pg_catalog.regclass
                    AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype='n'
                 JOIN pg_catalog.pg_rewrite r ON r.oid=d.objid AND r.rulename='_RETURN'
                 JOIN pg_catalog.pg_class v ON v.oid=r.ev_class AND v.oid<>t.oid
                 JOIN pg_catalog.pg_namespace vn ON vn.oid=v.relnamespace
                 WHERE n.nspname=$1 AND t.relname=$2 AND v.relkind IN ('v','m')
                 AND pg_catalog.has_schema_privilege(n.oid,'USAGE')
                 AND pg_catalog.has_any_column_privilege(t.oid,'SELECT')
                 AND pg_catalog.has_schema_privilege(vn.oid,'USAGE')
                 AND pg_catalog.has_any_column_privilege(v.oid,'SELECT')
                 ORDER BY 1,2 LIMIT 51",
            )
            .bind(&table.schema)
            .bind(&table.name)
            .fetch_all(pool)
            .await
            .map_err(err)?,
        };
        Ok(json!(rows
            .into_iter()
            .map(|(schema, name)| Table { schema, name })
            .collect::<Vec<_>>()))
    }
}
