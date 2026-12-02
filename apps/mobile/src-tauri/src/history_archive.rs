use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{
    functions::FunctionFlags, params, Connection, OptionalExtension, TransactionBehavior,
};
use serde_json::{json, Value};
use std::path::Path;
use tauri::AppHandle;

pub(crate) const CAPTURE_TABLES: &[&str] = &[
    "content_history_versions",
    "content_history_resources",
    "content_document_history_receipts",
];

macro_rules! archive_sql {
    ($name:literal) => {
        include_str!(concat!(
            "../../../../packages/db-schema/src/history-archive/",
            $name,
            ".sql"
        ))
    };
}

pub(crate) fn capture(
    db: &mut Connection,
    cache_path: &Path,
    document: Option<&str>,
    replacing: bool,
    preview: Option<i64>,
) -> Result<(), String> {
    if replacing
        && db
            .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
                row.get::<_, bool>(0)
            })
            .map_err(|e| e.to_string())?
    {
        return Err("REPLICA_BRANCH_REQUIRED: 增量资料库不能被整库替换，原数据和队列已保留".into());
    }
    capture_inner(db, cache_path, document, replacing, preview, None).map(|_| ())
}

pub(crate) fn capture_prepared(
    db: &mut Connection,
    cache_path: &Path,
    payload: &crate::history_preparation::HistoryPreparationPayload,
) -> Result<bool, String> {
    capture_inner(
        db,
        cache_path,
        Some(&payload.expected_document_id),
        false,
        None,
        Some(payload),
    )
}

fn capture_inner(
    db: &mut Connection,
    cache_path: &Path,
    document: Option<&str>,
    replacing: bool,
    preview: Option<i64>,
    publication: Option<&crate::history_preparation::HistoryPreparationPayload>,
) -> Result<bool, String> {
    let encoded_backup = {
        let cache = Connection::open(cache_path).map_err(|e| e.to_string())?;
        let columns = cache
            .prepare("PRAGMA table_info(library_history_backup)")
            .and_then(|mut stmt| {
                stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(1)?, row.get::<_, bool>(3)?))
                })?
                .collect::<Result<Vec<_>, _>>()
            })
            .map_err(|e| e.to_string())?;
        if !columns.is_empty() {
            let tx = cache.unchecked_transaction().map_err(|e| e.to_string())?;
            if !columns.iter().any(|(name, _)| name == "retired") {
                tx.execute_batch("ALTER TABLE library_history_backup ADD COLUMN retired INTEGER NOT NULL DEFAULT 0").map_err(|e|e.to_string())?;
            }
            if columns
                .iter()
                .any(|(name, not_null)| name == "state" && *not_null)
            {
                let sql: String = tx
                    .query_row(
                        "SELECT sql FROM sqlite_schema WHERE name='library_history_backup'",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                let pattern = regex::Regex::new(r"(?i)state\s+BLOB\s+NOT\s+NULL")
                    .map_err(|e| e.to_string())?;
                if !pattern.is_match(&sql) {
                    return Err("历史备份布局无法读取，原文件保留".into());
                }
                let objects=tx.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name='library_history_backup' AND type IN('index','trigger') AND sql IS NOT NULL ORDER BY rowid").and_then(|mut stmt|stmt.query_map([],|row|row.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()).map_err(|e|e.to_string())?;
                tx.execute_batch(&pattern.replace(&sql, "state BLOB").replacen(
                    "library_history_backup",
                    "_tau_history_backup",
                    1,
                ))
                .map_err(|e| e.to_string())?;
                tx.execute_batch("INSERT INTO _tau_history_backup SELECT * FROM library_history_backup;DROP TABLE library_history_backup;ALTER TABLE _tau_history_backup RENAME TO library_history_backup").map_err(|e|e.to_string())?;
                for object in objects {
                    tx.execute_batch(&object).map_err(|e| e.to_string())?;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        columns.iter().any(|(name, _)| name == "payload_codec")
    };
    if encoded_backup {
        db.create_scalar_function(
            "tau_history_payload",
            2,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |context| {
                let codec = context.get::<String>(0)?;
                let bytes = context.get::<Vec<u8>>(1)?;
                crate::database::legacy_history_payload::decode(&codec, &bytes).map_err(|error| {
                    rusqlite::Error::UserFunctionError(Box::new(std::io::Error::other(error)))
                })
            },
        )
        .map_err(|e| e.to_string())?;
    }
    db.execute(
        "ATTACH DATABASE ? AS history_cache",
        [cache_path.to_string_lossy().as_ref()],
    )
    .map_err(|e| e.to_string())?;
    let result = (|| -> Result<bool, String> {
        let tx =
            crate::database::capture::transaction_with_behavior(db, TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?;
        if !crate::database::capture::replica_writes_allowed(&tx, CAPTURE_TABLES)? {
            return Err("CONTENT_HISTORY_MIGRATION_REQUIRED: 历史捕获尚未接管旧复制日志".into());
        }
        if let Some(payload) = publication {
            if !crate::history_preparation::attached_guard(&tx, payload)? {
                return Ok(false);
            }
        }
        let capture = (|| -> rusqlite::Result<()> {
            tx.execute_batch(archive_sql!("documents"))?;
            tx.execute(archive_sql!("select-documents"), [document])?;
            tx.execute_batch(&if encoded_backup {archive_sql!("recover").replace("b.state","CASE WHEN b.state IS NULL THEN NULL ELSE tau_history_payload(b.payload_codec,b.state) END")} else {archive_sql!("recover").to_owned()})?;
            for input in [archive_sql!("closed-input"), archive_sql!("mobile-input")] {
                tx.execute_batch(input)?;
                tx.execute_batch(archive_sql!("resolve-versions"))?;
                tx.execute_batch(archive_sql!("capture"))?;
                tx.execute_batch("DROP VIEW temp.history_payload; DROP VIEW temp.history_input; DROP VIEW temp.history_raw")?;
            }
            if document.is_none() || preview.is_some() || publication.is_some() {
                tx.execute(archive_sql!("fix-versions"), [preview])?;
            }
            if replacing {
                tx.execute_batch(&if encoded_backup {
                    archive_sql!("preserve")
                        .replace(
                            "metadata,state,retired)",
                            "metadata,state,retired,payload_codec)",
                        )
                        .replace("v.state,v.retired", "v.state,v.retired,'raw'")
                } else {
                    archive_sql!("preserve").to_owned()
                })?;
            }
            if document.is_none() || preview.is_some() || publication.is_some() {
                tx.execute("UPDATE history_cache.local_content_history AS e SET metadata=json_set(metadata,'$.sealed',json('true'))
            WHERE document_id IN (SELECT cache_id FROM temp.history_documents) AND sequence=(
            SELECT MAX(sequence) FROM history_cache.local_content_history WHERE document_id=e.document_id)
            AND json_extract(metadata,'$.kind')='edit' AND json_extract(metadata,'$.sealed') IS NOT 1
            AND (?1 OR EXISTS(SELECT 1 FROM content_history_versions v JOIN temp.history_documents d USING(document_id)
              WHERE d.cache_id=e.document_id AND v.sequence=?2 AND json_extract(v.metadata,'$.operationId')=e.operation_id))",params![document.is_none()||publication.is_some(),preview])?;
            }
            if let Some(payload) = publication {
                tx.execute("INSERT INTO content_document_history_receipts(content_id,state_hash)VALUES(?1,?2) ON CONFLICT(content_id)DO UPDATE SET state_hash=excluded.state_hash WHERE state_hash<>excluded.state_hash",params![payload.content_id,payload.expected_state_hash])?;
            }
            tx.execute_batch("DROP TABLE temp.history_documents")?;
            Ok(())
        })();
        capture.map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    })();
    let detach = db
        .execute_batch("DETACH DATABASE history_cache")
        .map_err(|e| e.to_string());
    match (result, detach) {
        (Err(error), _) | (_, Err(error)) => Err(error),
        (Ok(prepared), Ok(())) => Ok(prepared),
    }
}

pub(crate) fn read(
    app: &AppHandle,
    cache: &Connection,
    session: &Value,
    before: Option<i64>,
    sequence: Option<i64>,
) -> Result<Value, String> {
    let source = &session["source"];
    let document = source["contentDocumentId"].as_str().ok_or("正文身份缺失")?;
    let library = source["librarySourceId"].as_str().ok_or("资料库身份缺失")?;
    let mut db = crate::database::open_active_database(app)?;
    let scope = crate::history_resources::HistoryResourceScope {
        expected_database_name: source["databaseName"]
            .as_str()
            .ok_or("正文历史缺少资料库名")?
            .into(),
        expected_generation: source["generation"]
            .as_str()
            .ok_or("正文历史缺少资料库代次")?
            .into(),
        content_id: source["contentId"].as_i64().ok_or("正文历史缺少内容地址")?,
        expected_created_at: source["contentCreatedAt"]
            .as_i64()
            .ok_or("正文历史缺少创建身份")?,
        expected_source_id: library.into(),
        expected_document_id: document.into(),
    };
    if session["mode"] != "local" || db.database_name() != scope.expected_database_name {
        return Err("正文历史来源已变化".into());
    }
    crate::history_resources::scope(&db, &scope)?;
    if !crate::database::capture::replica_writes_allowed(&db, CAPTURE_TABLES)? {
        return Err("CONTENT_HISTORY_MIGRATION_REQUIRED: 历史捕获尚未接管旧复制日志".into());
    }
    capture(
        &mut db,
        Path::new(cache.path().ok_or("正文历史库路径缺失")?),
        Some(document),
        false,
        sequence,
    )?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let mut result = read_versions(&tx, document, before, sequence)?;
    if let Some(sequence) = sequence {
        let id: String = tx
            .query_row(
                "SELECT id FROM content_history_versions WHERE document_id=?1 AND sequence=?2",
                params![document, sequence],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        result["resourceCandidate"] = serde_json::to_value(
            crate::history_resources::version_candidate(&tx, &scope, &id)?,
        )
        .map_err(|e| e.to_string())?;
        result["resourceScope"] = serde_json::to_value(&scope).map_err(|e| e.to_string())?;
        let inventory: Option<String> = tx
            .query_row(
                "SELECT data FROM content_history_resources WHERE version_id=?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        result["resourceInventory"] = inventory
            .map(|raw| serde_json::from_str::<Value>(&raw))
            .transpose()
            .map_err(|e| e.to_string())?
            .unwrap_or(Value::Null);
    }
    Ok(result)
}

pub(crate) fn read_versions(
    db: &Connection,
    document: &str,
    before: Option<i64>,
    sequence: Option<i64>,
) -> Result<Value, String> {
    db.execute_batch(
        &archive_sql!("entries").replace("CREATE TEMP VIEW", "CREATE TEMP VIEW IF NOT EXISTS"),
    )
    .map_err(|e| e.to_string())?;
    let Some(sequence) = sequence else {
        let mut stmt = db
            .prepare(archive_sql!("list"))
            .map_err(|e| e.to_string())?;
        let raw = stmt
            .query_map(params![document, before], |r| r.get::<_, String>(0))
            .and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>())
            .map_err(|e| e.to_string())?;
        return raw
            .iter()
            .map(|r| serde_json::from_str(r))
            .collect::<Result<Vec<Value>, _>>()
            .map(Value::Array)
            .map_err(|e| e.to_string());
    };
    let (raw, previous,key,undone):(String,Option<i64>,String,bool)=db.query_row("SELECT metadata,previous_sequence,version_key,undone FROM temp.history_version_entries WHERE document_id=? AND sequence=?",params![document,sequence],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|e|e.to_string())?;
    let entry: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(archive_sql!("read"))
        .map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query(params![document, sequence])
        .map_err(|e| e.to_string())?;
    let mut updates = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        if updates.is_empty() && !row.get::<_, bool>(1).map_err(|e| e.to_string())? {
            return Err("历史版本缺少起点".into());
        }
        updates.push(STANDARD.encode(row.get::<_, Vec<u8>>(0).map_err(|e| e.to_string())?));
    }
    if updates.is_empty() {
        return Err("历史版本缺少数据".into());
    }
    Ok(
        json!({"entry":entry,"updates":updates,"previousSequence":previous,"versionKey":key,"undone":undone}),
    )
}

#[cfg(test)]
#[path = "history_archive_tests.rs"]
mod tests;
