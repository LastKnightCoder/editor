//! Native snapshot/CAS boundary. Planning runs outside the writer transaction.
use super::replica_native;
use rusqlite::{ffi, params, session::Session, Connection};
use serde_json::Value;
use std::collections::BTreeMap;
use std::slice;

#[cfg(test)]
mod installation_tests {
    use super::*;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        crate::database::migrator::ensure_main_schema(&connection).unwrap();
        connection
            .execute_batch(
                "INSERT INTO todo_group(id,title,create_time,update_time) VALUES(1,'group',1,1);
          INSERT INTO todo_item(id,group_id,title,create_time,update_time) VALUES(7,1,'task',2,2);",
            )
            .unwrap();
        connection
    }

    #[test]
    fn native_installation_preserves_unobserved_reminder_and_restores_scope_after_failure() {
        let mut source = database();
        let (_, bytes) = replica_native::capture_transaction(
            &mut source,
            &["todo_item", "item_reminder"],
            |tx| tx.execute("UPDATE todo_item SET remind_before=60000 WHERE id=7", []),
            |_, _| Ok(()),
        )
        .unwrap();
        let target = database();
        target
            .execute("INSERT INTO item_reminder VALUES('todo',7,120000)", [])
            .unwrap();
        let notification: i64 = target
            .query_row("SELECT max(seq) FROM data_change_log", [], |row| row.get(0))
            .unwrap();
        let stamp = token(&target).unwrap();
        assert!(commit(&target, &stamp, &bytes, &BTreeMap::new(), || {})
            .unwrap()
            .is_some());
        assert_eq!(
            target
                .query_row("SELECT offset_ms FROM item_reminder", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            120000
        );
        assert_eq!(
            target
                .query_row("SELECT active FROM replica_install_context", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
            0
        );
        assert!(
            target
                .query_row("SELECT max(seq) FROM data_change_log", [], |row| row
                    .get::<_, i64>(0))
                .unwrap()
                > notification
        );
        // 同一个旧值 changeset 再次强行安装发生冲突，作用域与原事实都必须保全。
        let stamp = token(&target).unwrap();
        assert!(commit(&target, &stamp, &bytes, &BTreeMap::new(), || {}).is_err());
        assert_eq!(
            target
                .query_row("SELECT active FROM replica_install_context", [], |row| row
                    .get::<_, i64>(
                    0
                ))
                .unwrap(),
            0
        );
        assert_eq!(
            target
                .query_row("SELECT offset_ms FROM item_reminder", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            120000
        );
        target
            .execute("UPDATE todo_item SET remind_before=300000 WHERE id=7", [])
            .unwrap();
        assert_eq!(
            target
                .query_row("SELECT count(*) FROM item_reminder", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            target
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }

    #[test]
    fn native_confirmation_keeps_binary_wide_integer_and_sql_types_and_rejects_trigger_rewrites() {
        let schema = "CREATE TABLE native_effect_facts(id INTEGER PRIMARY KEY,payload BLOB,wide INTEGER,mixed,note TEXT,nullable);INSERT INTO native_effect_facts VALUES(1,x'01',1,NULL,'before','present');";
        let mut source = Connection::open_in_memory().unwrap();
        source.execute_batch(schema).unwrap();
        let payload = vec![0_u8, 127, 128, 255, 0, 254];
        let (_, bytes) = replica_native::capture_transaction(
            &mut source, &["native_effect_facts"],
            |tx| tx.execute("UPDATE native_effect_facts SET payload=?1,wide=9007199254740993,mixed=17,note=?2,nullable=NULL", params![payload, "nul\0text"]),
            |_, _| Ok(()),
        ).unwrap();
        let target = Connection::open_in_memory().unwrap();
        target.execute_batch(schema).unwrap();
        target.execute_batch("CREATE TEMP TRIGGER rewrite_effect AFTER UPDATE ON main.native_effect_facts BEGIN UPDATE native_effect_facts SET mixed=CAST(NEW.mixed AS TEXT) WHERE id=NEW.id;END").unwrap();
        let stamp = token(&target).unwrap();
        assert!(commit(&target, &stamp, &bytes, &BTreeMap::new(), || {})
            .unwrap_err()
            .contains("Unexpected native side effects"));
        assert_eq!(
            target
                .query_row("SELECT payload FROM native_effect_facts", [], |row| row
                    .get::<_, Vec<u8>>(0))
                .unwrap(),
            vec![1]
        );
        assert_eq!(
            target
                .query_row("SELECT mixed IS NULL FROM native_effect_facts", [], |row| {
                    row.get::<_, bool>(0)
                })
                .unwrap(),
            true
        );
        target.execute_batch("DROP TRIGGER rewrite_effect").unwrap();
        let stamp = token(&target).unwrap();
        assert!(commit(&target, &stamp, &bytes, &BTreeMap::new(), || {})
            .unwrap()
            .is_some());
        let values = target
            .query_row(
                "SELECT payload,wide,mixed,note,nullable FROM native_effect_facts",
                [],
                |row| {
                    Ok((
                        row.get::<_, Vec<u8>>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, rusqlite::types::Value>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, rusqlite::types::Value>(4)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(
            values,
            (
                payload,
                9007199254740993,
                rusqlite::types::Value::Integer(17),
                "nul\0text".into(),
                rusqlite::types::Value::Null
            )
        );
    }
}

pub fn token(connection: &Connection) -> Result<String, String> {
    // SQLite计数器在重开后可重复；连接函数的身份不随读取事务回滚。
    let registered: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_function_list WHERE name='tau_replica_connection_id' AND narg=0 AND builtin=0)",
        [], |row| row.get(0),
    ).map_err(|e| e.to_string())?;
    if !registered {
        let identity = uuid::Uuid::new_v4().to_string();
        connection
            .create_scalar_function(
                "tau_replica_connection_id",
                0,
                rusqlite::functions::FunctionFlags::SQLITE_UTF8,
                move |_| Ok(identity.clone()),
            )
            .map_err(|e| e.to_string())?;
    }
    let identity: String = connection
        .query_row("SELECT tau_replica_connection_id()", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let data: i64 = connection
        .query_row("PRAGMA data_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let schema: i64 = connection
        .query_row("PRAGMA schema_version", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let changes = unsafe { ffi::sqlite3_total_changes64(connection.handle()) };
    Ok(format!("{identity}:{data}:{schema}:{changes}"))
}

pub fn snapshot(connection: &Connection) -> Result<(String, Vec<u8>), String> {
    let before = token(connection)?;
    let mut length = 0i64;
    let data =
        unsafe { ffi::sqlite3_serialize(connection.handle(), c"main".as_ptr(), &mut length, 0) };
    if data.is_null() || length <= 0 {
        return Err("SQLite snapshot unavailable".into());
    }
    let bytes = unsafe {
        let bytes = slice::from_raw_parts(data, length as usize).to_vec();
        ffi::sqlite3_free(data.cast());
        bytes
    };
    if before != token(connection)? {
        return Err("SQLite snapshot became stale".into());
    }
    Ok((before, bytes))
}

pub fn commit(
    connection: &Connection,
    expected: &str,
    bytes: &[u8],
    sequences: &BTreeMap<String, i64>,
    before_commit: impl FnOnce(),
) -> Result<Option<String>, String> {
    commit_with(connection, expected, bytes, sequences, || {
        before_commit();
        Ok(())
    })
}

pub(crate) fn commit_with(
    connection: &Connection,
    expected: &str,
    bytes: &[u8],
    sequences: &BTreeMap<String, i64>,
    before_commit: impl FnOnce() -> Result<(), String>,
) -> Result<Option<String>, String> {
    commit_observed(connection, expected, bytes, sequences, &[], before_commit)
}

pub(crate) fn commit_observed(
    connection: &Connection,
    expected: &str,
    bytes: &[u8],
    sequences: &BTreeMap<String, i64>,
    observed_tables: &[String],
    before_commit: impl FnOnce() -> Result<(), String>,
) -> Result<Option<String>, String> {
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(|e| e.to_string())?;
    let result = (|| {
        if token(connection)? != expected {
            return Ok(None);
        }
        let changes = replica_native::inspect(bytes)?;
        let mut tables = observed_tables.to_vec();
        for row in changes {
            let table = row.table().to_owned();
            let quoted = format!("\"{}\"", table.replace('"', "\"\""));
            let mut statement = connection
                .prepare(&format!("PRAGMA table_info({quoted})"))
                .map_err(|e| e.to_string())?;
            let keys = statement
                .query_map([], |row| row.get::<_, i64>(5))
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            let expected_keys = row.primary_key();
            if keys.is_empty()
                || keys.len() != expected_keys.len()
                || keys
                    .iter()
                    .zip(expected_keys)
                    .any(|(key, want)| (*key != 0) != *want)
            {
                return Err("Native schema changed; input retained".into());
            }
            if !tables.contains(&table) {
                tables.push(table);
            }
        }
        let mut session = Session::new(connection).map_err(|e| e.to_string())?;
        for table in &tables {
            session
                .attach(Some(table.as_str()))
                .map_err(|e| e.to_string())?;
        }
        let applied = replica_native::apply(connection, bytes)?;
        if applied.status != ffi::SQLITE_OK {
            return Err(format!("Native apply refused: {}", applied.status));
        }
        let mut actual = Vec::new();
        session
            .changeset_strm(&mut actual)
            .map_err(|e| e.to_string())?;
        drop(session);
        if !replica_native::same_effects(bytes, &actual)? {
            return Err("Unexpected native side effects; transaction rolled back".into());
        }
        for (table, sequence) in sequences {
            if *sequence < 0 {
                return Err("Invalid allocator sequence".into());
            }
            let schema: Option<String> = connection
                .query_row(
                    "SELECT sql FROM sqlite_schema WHERE type='table' AND name=?1",
                    [table],
                    |row| row.get(0),
                )
                .ok();
            if !schema.is_some_and(|sql| sql.to_ascii_uppercase().contains("AUTOINCREMENT")) {
                return Err("Unknown allocator table".into());
            }
            let found: i64 = connection
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_sequence WHERE name=?1",
                    [table],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if found == 0 {
                connection
                    .execute(
                        "INSERT INTO sqlite_sequence(name,seq) VALUES(?1,?2)",
                        params![table, sequence],
                    )
                    .map_err(|e| e.to_string())?;
            } else {
                connection
                    .execute(
                        "UPDATE sqlite_sequence SET seq=MAX(seq,?2) WHERE name=?1",
                        params![table, sequence],
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        before_commit()?;
        Ok(Some(token(connection)?))
    })();
    match result {
        Ok(Some(committed_token)) => {
            if let Err(error) = connection.execute_batch("COMMIT") {
                let _ = connection.execute_batch("ROLLBACK");
                return Err(error.to_string());
            }
            Ok(Some(committed_token))
        }
        Ok(None) => {
            connection
                .execute_batch("ROLLBACK")
                .map_err(|e| e.to_string())?;
            Ok(None)
        }
        Err(error) => {
            let rollback = connection.execute_batch("ROLLBACK");
            if let Err(rollback) = rollback {
                return Err(format!("{error}; rollback failed: {rollback}"));
            }
            Err(error)
        }
    }
}

pub fn scalar(value: rusqlite::types::ValueRef<'_>) -> Result<Value, String> {
    use rusqlite::types::ValueRef;
    Ok(match value {
        ValueRef::Null => serde_json::json!({"kind":"null"}),
        ValueRef::Integer(value) => serde_json::json!({"kind":"integer","value":value.to_string()}),
        ValueRef::Real(value) => serde_json::json!({"kind":"real","value":value}),
        ValueRef::Text(value) => {
            serde_json::json!({"kind":"text","value":std::str::from_utf8(value).map_err(|e|e.to_string())?})
        }
        ValueRef::Blob(value) => {
            serde_json::json!({"kind":"blob","value":value.iter().map(|byte|format!("{byte:02x}")).collect::<String>()})
        }
    })
}
