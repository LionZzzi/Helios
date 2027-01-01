// Plans are derived from both live catalogs. Only identifiers and mapping choices
// cross the command boundary as inputs, never executable SQL or type expressions.
use super::{Column, Database, Kind, Output, Table};
use crate::{current, Session, Sessions};
use serde::{Deserialize, Serialize};
use std::{
    collections::{hash_map::DefaultHasher, HashSet},
    hash::{Hash, Hasher},
    sync::Arc,
};
use tokio::time::timeout;

pub(crate) mod execute;
mod types;

#[derive(Deserialize, Hash)]
pub(crate) struct Endpoint {
    id: String,
    database: String,
    schema: String,
}
#[derive(Deserialize, Hash)]
pub(crate) struct Route {
    from: Endpoint,
    to: Endpoint,
}

#[derive(Deserialize, Hash, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Copy,
    Structure,
    Append,
}
#[derive(Deserialize, Hash)]
struct Mapping {
    name: String,
    target: Option<String>,
}
#[derive(Deserialize)]
pub(crate) struct Spec {
    source: String,
    target: String,
    mode: Mode,
    columns: Option<Vec<Mapping>>,
    stamp: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Field {
    name: String,
    ty: String,
    pk: bool,
    target: Option<String>,
    target_type: String,
}
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Plan {
    fields: Vec<Field>,
    targets: Vec<Column>,
    ddl: String,
    read_sql: String,
    write_sql: String,
    warnings: Vec<String>,
    errors: Vec<String>,
    stamp: String,
    #[serde(skip)]
    insert: String,
    #[serde(skip)]
    types: Vec<String>,
    #[serde(skip)]
    sequences: Vec<String>,
}

struct Pair {
    source: Arc<Session>,
    target: Arc<Session>,
    native: bool,
    same_schema: bool,
}

fn identifier(k: Kind, name: &str) -> bool {
    !name.trim().is_empty()
        && !name.contains('\0')
        && match k {
            Kind::Mysql => name.chars().count() <= 64 && !name.ends_with(' '),
            Kind::Postgres => name.len() <= 63,
        }
}

fn key(k: Kind, s: &str) -> String {
    if k == Kind::Mysql {
        s.to_lowercase()
    } else {
        s.to_owned()
    }
}

impl Pair {
    async fn open(sessions: &Sessions, route: &Route) -> Output<Self> {
        let source = current(sessions, &route.from.id).await?;
        let target = current(sessions, &route.to.id).await?;
        let a = &source.profile;
        let b = &target.profile;
        if b.read_only {
            return Err("只读连接不能作为传输目标".into());
        }
        for (end, k) in [(&route.from, a.kind), (&route.to, b.kind)] {
            if !identifier(k, &end.database)
                || !identifier(k, &end.schema)
                || (k == Kind::Mysql && end.schema != end.database)
            {
                return Err("请选择有效的数据库和模式".into());
            }
        }
        let same_db = a.kind == Kind::Mysql || route.from.database == route.to.database;
        let native = Arc::ptr_eq(&source, &target) && same_db;
        let jump = |s: &Session| {
            s.profile
                .ssh
                .as_ref()
                .map(|j| (j.host.to_lowercase(), j.port))
        };
        let same_schema = same_db
            && a.kind == b.kind
            && a.host.eq_ignore_ascii_case(&b.host)
            && a.port == b.port
            && jump(&source) == jump(&target)
            && key(b.kind, &route.from.schema) == key(b.kind, &route.to.schema);
        Ok(Self {
            source,
            target,
            native,
            same_schema,
        })
    }

    fn validate(&self, specs: &[Spec]) -> Output<()> {
        let k = self.target.profile.kind;
        let mut targets = HashSet::new();
        let sources: HashSet<_> = specs.iter().map(|s| key(k, &s.source)).collect();
        for s in specs {
            if !identifier(self.source.profile.kind, &s.source) || !identifier(k, &s.target) {
                return Err("表名为空、过长或不合法".into());
            }
            let name = key(k, &s.target);
            if self.same_schema && sources.contains(&name) {
                return Err(format!(
                    "目标表 {} 也是本次传输的源表，请更换目标",
                    s.target
                ));
            }
            if !targets.insert(name) {
                return Err(format!("多张表指向相同的目标 {}", s.target));
            }
        }
        Ok(())
    }

    async fn prepare(&self, route: &Route, spec: &Spec) -> Output<Plan> {
        let from = self.source.database(&route.from.database).await?;
        let to = self.target.database(&route.to.database).await?;
        let source = Table {
            schema: route.from.schema.clone(),
            name: spec.source.clone(),
        };
        let target = Table {
            schema: route.to.schema.clone(),
            name: spec.target.clone(),
        };
        let src = from.columns(&source, false).await?;
        if !src.readable || src.is_view {
            return Err("请选择可读取全部字段的源表".into());
        }
        if self.native && from.kind() == Kind::Mysql && !src.writable && spec.mode == Mode::Copy {
            return Err("新建并复制数据需要 InnoDB 表，请改为仅结构或追加到 InnoDB 表".into());
        }
        let targets = if spec.mode == Mode::Append {
            let info = to.columns(&target, false).await?;
            if !info.writable || info.is_view {
                return Err("只能追加到支持事务的普通表".into());
            }
            info.cols
        } else {
            let k = to.kind();
            let name = k.literal(&spec.target);
            let schema = k.literal(&target.schema);
            let exists = match k {
                Kind::Mysql => format!("SELECT 1 FROM information_schema.tables WHERE table_schema={schema} AND table_name={name} LIMIT 1"),
                Kind::Postgres => format!("SELECT 1 FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON t.relnamespace=n.oid WHERE n.nspname={schema} AND t.relname={name} LIMIT 1"),
            };
            if !to.read(exists, 1).await?.rows.is_empty() {
                return Err(format!("目标 {} 已存在，请改名或选择追加", spec.target));
            }
            vec![]
        };
        let mut pk = Vec::new();
        if spec.mode != Mode::Append && src.cols.iter().any(|c| c.pk) {
            let k = from.kind();
            let name = k.literal(&source.name);
            let schema = k.literal(&source.schema);
            let sql = match k {
                Kind::Mysql => format!("SELECT column_name FROM information_schema.key_column_usage WHERE BINARY table_schema=BINARY {schema} AND BINARY table_name=BINARY {name} AND constraint_name='PRIMARY' ORDER BY ordinal_position"),
                Kind::Postgres => format!("SELECT a.attname FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_class t ON c.conrelid=t.oid JOIN pg_catalog.pg_namespace n ON t.relnamespace=n.oid CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS x(num,pos) JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=x.num WHERE c.contype='p' AND n.nspname={schema} AND t.relname={name} ORDER BY x.pos"),
            };
            pk = from
                .read(sql, 4096)
                .await?
                .rows
                .into_iter()
                .flatten()
                .flatten()
                .collect();
        }
        self.plan(route, spec, &src.cols, targets, &pk)
    }

    fn plan(
        &self,
        route: &Route,
        spec: &Spec,
        cols: &[Column],
        targets: Vec<Column>,
        pk: &[String],
    ) -> Output<Plan> {
        let a = self.source.profile.kind;
        let b = self.target.profile.kind;
        let path =
            |k: Kind, schema: &str, name: &str| format!("{}.{}", k.quote(schema), k.quote(name));
        let src = path(a, &route.from.schema, &spec.source);
        let dst = path(b, &route.to.schema, &spec.target);
        let append = spec.mode == Mode::Append;
        let data = spec.mode != Mode::Structure;
        let mut result = Plan {
            targets,
            ..Default::default()
        };
        let seq = |c: &Column| c.default.as_deref().is_some_and(|s| s.contains("nextval("));
        if let Some(mappings) = &spec.columns {
            if mappings.len() != cols.len()
                || mappings.iter().zip(cols).any(|(m, c)| m.name != c.name)
            {
                return Err("源表字段已变化，请重新选择表".into());
            }
        }
        let full = spec
            .columns
            .as_ref()
            .is_none_or(|v| v.iter().all(|m| m.target.as_ref() == Some(&m.name)));
        // Copying a serial default with LIKE would keep using the source sequence.
        let native = self.native && !append && full && !cols.iter().any(seq);
        let mut definitions = Vec::new();
        let mut used = HashSet::new();
        let mut reads = Vec::new();
        let mut writes = Vec::new();
        let mut identity = false;
        let mut names = std::collections::HashMap::new();
        for (i, c) in cols.iter().enumerate() {
            let chosen = if let Some(mappings) = &spec.columns {
                mappings[i].target.clone()
            } else if append {
                result
                    .targets
                    .iter()
                    .find(|t| t.name == c.name && !t.generated && !seq(t))
                    .map(|t| t.name.clone())
            } else {
                Some(c.name.clone())
            };
            let mut field = Field {
                name: c.name.clone(),
                ty: c.ty.clone(),
                pk: c.pk,
                target: chosen.clone(),
                target_type: String::new(),
            };
            let mapped = if native
                && a == Kind::Mysql
                && (c.ty.starts_with("enum(") || c.ty.starts_with("set("))
            {
                Some(c.ty.clone())
            } else {
                types::convert(a, b, &c.ty)
            };
            if !append {
                field.target_type = mapped.clone().unwrap_or_default();
            }
            if let Some(name) = chosen {
                if !identifier(b, &name) || !used.insert(key(b, &name)) {
                    result.errors.push(format!("目标字段「{name}」无效或重复"));
                }
                let target = result.targets.iter().find(|t| t.name == name);
                if append {
                    if let Some(t) = target.filter(|t| !t.generated && !seq(t)) {
                        field.target_type = t.ty.clone();
                        if !mapped
                            .as_ref()
                            .is_some_and(|ty| types::compatible(ty, &t.ty))
                        {
                            result.errors.push(format!(
                                "{} 的 {} 无法安全写入 {} 的 {}",
                                c.name, c.ty, name, t.ty
                            ));
                        }
                        if c.nullable && !t.nullable {
                            result
                                .warnings
                                .push(format!("{} 如有 NULL，写入 {} 会失败", c.name, name));
                        }
                    } else {
                        result.errors.push(format!("目标字段 {name} 不可写"));
                    }
                } else if mapped.is_none() && !(native && !data) {
                    result
                        .errors
                        .push(format!("{} 的类型 {} 暂不支持，请跳过该列", c.name, c.ty));
                }
                let q = b.quote(&name);
                names.insert(c.name.as_str(), q.clone());
                let ty = &field.target_type;
                let auto = c.auto || seq(c);
                if !native && !append && !ty.is_empty() {
                    let mut def = format!("{q} {ty}");
                    if !c.nullable {
                        def.push_str(" NOT NULL");
                    }
                    if auto
                        && b == Kind::Postgres
                        && matches!(ty.as_str(), "smallint" | "integer" | "bigint")
                    {
                        def.push_str(" GENERATED BY DEFAULT AS IDENTITY");
                        result.sequences.push(name.clone());
                    } else if auto
                        && b == Kind::Mysql
                        && pk.first() == Some(&c.name)
                        && ty.contains("int")
                    {
                        def.push_str(" AUTO_INCREMENT");
                    } else if auto {
                        result
                            .warnings
                            .push(format!("{} 将保留为普通列，不会自动编号", c.name));
                    }
                    definitions.push(def);
                }
                if native && c.auto && b == Kind::Postgres {
                    identity = true;
                    result.sequences.push(name.clone());
                }
                if data && !(native && c.generated && !c.auto) && !ty.is_empty() && mapped.is_some()
                {
                    let col = a.quote(&c.name);
                    let expression = if types::binary(&c.ty) {
                        if a == Kind::Mysql {
                            format!("HEX({col})")
                        } else {
                            format!("encode({col},'hex')")
                        }
                    } else if a != b && c.ty == "boolean" {
                        format!("{col}::integer")
                    } else if a != b && c.ty.ends_with("with time zone") {
                        format!("({col} AT TIME ZONE 'UTC')")
                    } else {
                        col
                    };
                    reads.push(expression);
                    writes.push(q);
                    result.types.push(ty.clone());
                }
            }
            result.fields.push(field);
        }
        if used.is_empty() || (data && writes.is_empty()) {
            result.errors.push("请至少映射一个可写字段".into());
        }
        if append {
            for t in &result.targets {
                if !t.nullable
                    && t.default.is_none()
                    && !t.generated
                    && !used.contains(&key(b, &t.name))
                {
                    result
                        .errors
                        .push(format!("目标必填字段 {} 尚未映射", t.name));
                }
            }
        } else if native {
            result.ddl = match b {
                Kind::Mysql => format!("CREATE TABLE {dst} LIKE {src}"),
                Kind::Postgres => format!("CREATE TABLE {dst} (LIKE {src} INCLUDING ALL)"),
            };
            result
                .warnings
                .push("使用原生 LIKE 建表，不复制外键、触发器和权限。".into());
        } else {
            let keys = pk
                .iter()
                .filter_map(|n| names.get(n.as_str()).cloned())
                .collect::<Vec<_>>();
            let count = cols.iter().filter(|c| c.pk).count();
            if count > 0 && (keys.len() != count || pk.len() != count) {
                result.errors.push("新建表需要保留完整主键".into());
            } else if !keys.is_empty() {
                definitions.push(format!("PRIMARY KEY ({})", keys.join(", ")));
            }
            let engine = if b == Kind::Mysql {
                " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
            } else {
                ""
            };
            result.ddl = format!(
                "CREATE TABLE {dst} (\n  {}\n){engine}",
                definitions.join(",\n  ")
            );
            result.warnings.push("按映射创建字段、非空约束和主键。普通默认值、索引、外键、注释、分区和触发器不复制，计算列存为普通列。".into());
        }
        if data && result.errors.is_empty() {
            result.read_sql = format!("SELECT {} FROM {src}", reads.join(", "));
            let override_id = if identity {
                " OVERRIDING SYSTEM VALUE"
            } else {
                ""
            };
            result.insert = format!(
                "INSERT INTO {dst} ({}){override_id} VALUES ",
                writes.join(", ")
            );
            result.write_sql = result.statement(b, 1);
        }
        if !data {
            result.sequences.clear();
        }
        if append && result.fields.iter().any(|f| f.target.is_none()) {
            result.warnings.push(
                "未匹配和自动生成的目标列默认跳过。请检查跳过的字段，目标表会自行生成编号。".into(),
            );
        }
        if a != b
            && cols
                .iter()
                .any(|c| c.ty.ends_with("with time zone") || c.ty.starts_with("timestamp"))
        {
            result
                .warnings
                .push("带时区的时间戳按 UTC 传输，请核对目标类型和时区。".into());
        }
        // Detect stale previews. The writer always regenerates its SQL, even on a match.
        let mut hash = DefaultHasher::new();
        (
            route,
            &spec.source,
            &spec.target,
            &spec.mode,
            cols,
            &result.targets,
            pk,
            &result.ddl,
            &result.read_sql,
            &result.write_sql,
            Arc::as_ptr(&self.source),
            Arc::as_ptr(&self.target),
        )
            .hash(&mut hash);
        result.stamp = hash.finish().to_string();
        Ok(result)
    }
}

impl Plan {
    fn statement(&self, k: Kind, rows: usize) -> String {
        let mut i = 0;
        let groups = (0..rows)
            .map(|_| {
                let args = self
                    .types
                    .iter()
                    .map(|ty| {
                        i += 1;
                        types::parameter(k, ty, i)
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("({args})")
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!("{}{groups}", self.insert)
    }
}

#[tauri::command]
pub(crate) async fn preview_transfer(
    sessions: tauri::State<'_, Sessions>,
    route: Route,
    table: Spec,
) -> Output<Plan> {
    let pair = Pair::open(&sessions, &route).await?;
    pair.validate(std::slice::from_ref(&table))?;
    timeout(
        pair.source
            .profile
            .duration()
            .max(pair.target.profile.duration()),
        pair.prepare(&route, &table),
    )
    .await
    .map_err(|_| "读取表结构超时")?
}

#[cfg(test)]
mod tests;
