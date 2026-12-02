use super::legacy_history_payload as payload;
use super::recovery_rows::RecoveryRowStore;
use rusqlite::{params, types::Value, Connection};

const SCHEMA: &str =
    include_str!("../../../../../packages/db-schema/schema/main/14_content_history_versions.sql");
const UPGRADE: &str =
    include_str!("../../../../../packages/db-schema/src/history-archive/upgrade.sql");

pub(super) fn migrate(conn: &Connection) -> Result<(), String> {
    let columns = conn
        .prepare("PRAGMA table_info(content_history_versions)")
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get::<_, String>(1))?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|e| e.to_string())?;
    if columns.is_empty() || columns.iter().any(|column| column == "id") {
        return Ok(());
    }
    if conn.is_autocommit() {
        return Err("正文历史升级必须在开库事务中执行".into());
    }
    let has_replica:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_state')",[],|row|row.get(0)).map_err(|e|e.to_string())?;
    if has_replica
        && conn
            .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
                row.get::<_, bool>(0)
            })
            .map_err(|e| e.to_string())?
    {
        return Err("旧复制日志必须先完成显式历史身份迁移，原队列已保留".into());
    }
    let encoded = columns.iter().any(|name| name == "payload");
    let mut known = vec![
        "document_id",
        "sequence",
        "version_key",
        "previous_key",
        "target_key",
        "checkpoint",
        "metadata",
        "state",
    ];
    if encoded {
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main/54_replication.sql"
        ))
        .map_err(|e| e.to_string())?;
        known.retain(|name| *name != "state");
        known.extend(["payload", "payload_codec", "retired"]);
    }
    if columns.len() != known.len()
        || columns
            .iter()
            .any(|column| !known.contains(&column.as_str()))
    {
        return Err("正文历史包含未知字段，已保留原资料".into());
    }
    if encoded {
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main/57_recovery_records.sql"
        ))
        .map_err(|e| e.to_string())?;
        let source: String = conn
            .query_row(
                "SELECT source_id FROM library_identity WHERE id=1",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let archive = RecoveryRowStore::new(conn, &source, &["content_history_versions"])?;
        let rows = conn
            .prepare("SELECT document_id,sequence FROM content_history_versions ORDER BY rowid")
            .and_then(|mut stmt| {
                stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()
            })
            .map_err(|e| e.to_string())?;
        for (document, sequence) in rows {
            let component = serde_json::to_string(&[document.clone(), sequence.to_string()])
                .map_err(|e| e.to_string())?;
            let record = archive.capture(
                "content_history_versions",
                &[Value::Text(document), Value::Integer(sequence)],
                "legacy-history-payload",
                &component,
            )?;
            archive.verify(&record.id)?;
        }
    }
    let objects = conn.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND (type IN ('view','trigger') OR (type='index' AND tbl_name='content_history_versions')) ORDER BY rowid")
        .and_then(|mut stmt| stmt.query_map([], |row| Ok((row.get::<_, String>(0)?,row.get::<_, String>(1)?,row.get::<_, String>(2)?)))?.collect::<Result<Vec<_>, _>>())
        .map_err(|e| e.to_string())?;
    for (kind, name, _) in objects.iter().filter(|(kind, _, _)| kind != "index") {
        conn.execute_batch(&format!("DROP {kind} \"{}\"", name.replace('"', "\"\"")))
            .map_err(|e| e.to_string())?;
    }
    let definition = SCHEMA
        .split_once(';')
        .ok_or("正文历史定义缺失")?
        .0
        .replace("content_history_versions", "_tau_history_versions");
    conn.execute_batch(&definition).map_err(|e| e.to_string())?;
    if encoded {
        let mut statement=conn.prepare("SELECT rowid,document_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,payload,payload_codec,retired FROM content_history_versions ORDER BY rowid").map_err(|e|e.to_string())?;
        let mut rows = statement.query([]).map_err(|e| e.to_string())?;
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let raw: Option<Vec<u8>> = row.get(8).map_err(|e| e.to_string())?;
            let codec: String = row.get(9).map_err(|e| e.to_string())?;
            let state = raw.map(|raw| payload::decode(&codec, &raw)).transpose()?;
            conn.execute("INSERT INTO _tau_history_versions(rowid,id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,retired)
                VALUES(?1,json_array(?2,?4),?2,?3,?4,CASE WHEN ?5 IS NOT NULL THEN json_array(?2,?5) END,CASE WHEN ?6 IS NOT NULL THEN json_array(?2,?6) END,?7,?8,?9,?10)",
                params![row.get::<_,i64>(0).map_err(|e|e.to_string())?,row.get::<_,String>(1).map_err(|e|e.to_string())?,row.get::<_,i64>(2).map_err(|e|e.to_string())?,row.get::<_,String>(3).map_err(|e|e.to_string())?,row.get::<_,Option<String>>(4).map_err(|e|e.to_string())?,row.get::<_,Option<String>>(5).map_err(|e|e.to_string())?,row.get::<_,i64>(6).map_err(|e|e.to_string())?,row.get::<_,String>(7).map_err(|e|e.to_string())?,state,row.get::<_,i64>(10).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
        }
        drop(rows);
        drop(statement);
        conn.execute_batch("DROP TABLE content_history_versions; ALTER TABLE _tau_history_versions RENAME TO content_history_versions").map_err(|e|e.to_string())?;
    } else {
        conn.execute_batch(UPGRADE).map_err(|e| e.to_string())?;
    }
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    for kind in ["index", "view", "trigger"] {
        for (_, _, sql) in objects.iter().filter(|(item, name, _)| {
            item == kind
                && !(encoded
                    && ["idx_content_history_cold", "idx_content_history_recent"]
                        .contains(&name.as_str()))
        }) {
            conn.execute_batch(sql).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
