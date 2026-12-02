use regex::Regex;
use rusqlite::Connection;

struct SchemaObject {
    kind: String,
    name: String,
    table: String,
    sql: String,
}
struct Column {
    name: String,
    not_null: bool,
    primary: i64,
    hidden: bool,
}
fn identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}
fn columns(conn: &Connection, table: &str) -> Result<Vec<Column>, String> {
    conn.prepare(&format!("PRAGMA table_xinfo({})", identifier(table)))
        .map_err(|e| e.to_string())?
        .query_map([], |row| {
            Ok(Column {
                name: row.get(1)?,
                not_null: row.get(3)?,
                primary: row.get(5)?,
                hidden: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// Session 忽略无主键和 NULL 主键；保留旧表额外列、rowid 和依赖对象。
pub(super) fn migrate(conn: &Connection, schema: &str) -> Result<(), String> {
    if conn.is_autocommit() {
        return Err("主键升级必须在开库事务中执行".into());
    }
    let expected = Connection::open_in_memory().map_err(|e| e.to_string())?;
    expected.execute_batch(schema).map_err(|e| e.to_string())?;
    let objects = conn
        .prepare(
            "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid",
        )
        .map_err(|e| e.to_string())?
        .query_map([], |row| {
            Ok(SchemaObject {
                kind: row.get(0)?,
                name: row.get(1)?,
                table: row.get(2)?,
                sql: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut upgrades = Vec::new();
    for table in objects.iter().filter(|object| object.kind == "table") {
        let mut target: Vec<_> = columns(&expected, &table.name)?
            .into_iter()
            .filter(|column| column.primary > 0)
            .collect();
        target.sort_by_key(|column| column.primary);
        if target.is_empty() {
            continue;
        }
        let actual = columns(conn, &table.name)?;
        let mut current: Vec<_> = actual.iter().filter(|column| column.primary > 0).collect();
        current.sort_by_key(|column| column.primary);
        let missing: Vec<_> = target
            .iter()
            .filter(|column| {
                column.not_null
                    && !actual
                        .iter()
                        .any(|item| item.name == column.name && item.not_null)
            })
            .collect();
        let same_key = current
            .iter()
            .map(|column| &column.name)
            .eq(target.iter().map(|column| &column.name));
        if same_key && missing.is_empty() {
            continue;
        }
        if !current.is_empty() && !same_key {
            return Err(format!("无法自动改变已有主键，保留原资料: {}", table.name));
        }
        if target
            .iter()
            .any(|column| !actual.iter().any(|item| item.name == column.name))
        {
            return Err(format!("主键升级列缺失，保留原资料: {}", table.name));
        }
        let start = table.sql.find('(').ok_or("无法读取主键表定义")?;
        let mut definition = table.sql[start..].to_owned();
        for column in missing {
            let pattern = Regex::new(&format!(
                r#"(?i)([,(]\s*"?{}"?\s+\w+)"#,
                regex::escape(&column.name)
            ))
            .map_err(|e| e.to_string())?;
            if !pattern.is_match(&definition) {
                return Err(format!("无法读取主键定义: {}.{}", table.name, column.name));
            }
            definition = pattern
                .replace(&definition, |captures: &regex::Captures<'_>| {
                    format!("{} NOT NULL", &captures[1])
                })
                .into_owned();
        }
        if current.is_empty() {
            let end = definition.rfind(')').ok_or("无法读取主键表边界")?;
            let key = target
                .iter()
                .map(|column| identifier(&column.name))
                .collect::<Vec<_>>()
                .join(",");
            definition.insert_str(end, &format!(", PRIMARY KEY({key})"));
        }
        upgrades.push((table, definition, actual));
    }
    if upgrades.is_empty() {
        return Ok(());
    }
    for object in objects
        .iter()
        .filter(|object| object.kind == "view" || object.kind == "trigger")
    {
        conn.execute_batch(&format!(
            "DROP {} {}",
            object.kind,
            identifier(&object.name)
        ))
        .map_err(|e| e.to_string())?;
    }
    for (table, definition, columns) in upgrades {
        let temporary = identifier(&format!("_tau_replica_key_{}", table.name));
        let mut names: Vec<_> = columns
            .iter()
            .filter(|column| !column.hidden)
            .map(|column| identifier(&column.name))
            .collect();
        if !table.sql.to_ascii_uppercase().contains("WITHOUT ROWID") {
            let rowid = ["rowid", "_rowid_", "oid"]
                .into_iter()
                .find(|alias| {
                    !columns
                        .iter()
                        .any(|column| column.name.eq_ignore_ascii_case(alias))
                })
                .ok_or("主键表的 rowid 别名均被占用")?;
            names.insert(0, rowid.to_owned());
        }
        let projection = names.join(",");
        let original = identifier(&table.name);
        conn.execute_batch(&format!(
            "CREATE TABLE {temporary} {definition};
             INSERT INTO {temporary}({projection}) SELECT {projection} FROM {original};
             DROP TABLE {original}; ALTER TABLE {temporary} RENAME TO {original};"
        ))
        .map_err(|e| format!("{} 主键升级失败: {e}", table.name))?;
        for index in objects
            .iter()
            .filter(|object| object.kind == "index" && object.table == table.name)
        {
            conn.execute_batch(&index.sql).map_err(|e| e.to_string())?;
        }
    }
    for kind in ["view", "trigger"] {
        for object in objects.iter().filter(|object| object.kind == kind) {
            conn.execute_batch(&object.sql).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
