use super::recovery_rows::{canonical_json, RecoveryRowStore, PART_BYTES};
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

const FIRST_SQL: &str =
    include_str!("../../../../../packages/db-schema/src/operation-subject/pending-first.sql");
const NEXT_SQL: &str =
    include_str!("../../../../../packages/db-schema/src/operation-subject/pending-next.sql");
const PREPARE_SQL: &str =
    include_str!("../../../../../packages/db-schema/src/operation-subject/prepare.sql");
const LEGACY_SQL: &str =
    include_str!("../../../../../packages/db-schema/src/operation-subject/legacy.sql");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationPreparationPayload {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub after_id: Option<String>,
    pub limit: usize,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationPreparationPage {
    pub after_id: String,
    pub has_more: bool,
    pub prepared: usize,
    pub recovered: usize,
    pub issues: Vec<serde_json::Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationPreparationProgress {
    pub phase: &'static str,
    #[serde(flatten)]
    pub page: OperationPreparationPage,
}

fn preparation_cursor(after: Option<&str>, limit: usize) -> Result<Option<i64>, String> {
    if limit == 0 || limit > 1000 {
        return Err("活动准备分页参数无效".into());
    }
    after
        .map(|value| {
            value
                .parse::<i64>()
                .ok()
                .filter(|parsed| parsed.to_string() == value)
                .ok_or_else(|| "活动准备游标无效".to_string())
        })
        .transpose()
}

fn check_generation(conn: &Connection, expected: Option<&str>) -> Result<(), String> {
    if let Some(expected) = expected {
        let actual: Option<String> = conn
            .query_row(
                "SELECT value FROM schema_meta WHERE key='local_generation'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if actual.as_deref() != Some(expected) {
            return Err("DATABASE_REPLACED: 活动准备上下文已失效".into());
        }
    }
    Ok(())
}

pub(super) fn prepare_background_page(
    conn: &mut Connection,
    after: Option<&str>,
    limit: usize,
    expected_generation: Option<&str>,
) -> Result<OperationPreparationProgress, String> {
    preparation_cursor(after, limit)?;
    let phase = {
        let tx = crate::database::capture::transaction(&conn).map_err(|e| e.to_string())?;
        check_generation(&tx, expected_generation)?;
        let pending: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM operation WHERE subject IS NULL)",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        let phase = if !pending {
            "idle"
        } else if tx
            .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
                row.get::<_, bool>(0)
            })
            .map_err(|e| e.to_string())?
        {
            "migration-required"
        } else {
            "prepared"
        };
        tx.commit().map_err(|e| e.to_string())?;
        phase
    };
    let page = if phase == "prepared" {
        prepare_page(conn, after, limit, expected_generation)?
    } else {
        OperationPreparationPage {
            after_id: after.unwrap_or("0").into(),
            has_more: false,
            prepared: 0,
            recovered: 0,
            issues: Vec::new(),
        }
    };
    Ok(OperationPreparationProgress { phase, page })
}

fn legacy_subject(conn: &Connection, source: &str, id: i64) -> Result<String, String> {
    let (type_kind,type_bytes,id_kind,id_bytes):(String,i64,String,i64)=conn.query_row("SELECT typeof(operation_content_type),COALESCE(length(CAST(operation_content_type AS BLOB)),0),typeof(operation_id),COALESCE(length(CAST(operation_id AS BLOB)),0) FROM operation WHERE id=?1",[id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).map_err(|e|e.to_string())?;
    if type_bytes + id_bytes <= 65536 {
        return conn
            .query_row(LEGACY_SQL, params![source, id], |row| row.get(0))
            .map_err(|e| e.to_string());
    }
    let encoding: String = conn
        .pragma_query_value(None, "encoding", |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    hash.update(canonical_json(&json!([
        encoding, type_kind, type_bytes, id_kind, id_bytes
    ])));
    for (name, length) in [
        ("operation_content_type", type_bytes),
        ("operation_id", id_bytes),
    ] {
        let mut query = conn
            .prepare(&format!(
                "SELECT substr(CAST({name} AS BLOB),?1,?2) FROM operation WHERE id=?3"
            ))
            .map_err(|e| e.to_string())?;
        for offset in (0..length).step_by(PART_BYTES) {
            let count = (length - offset).min(PART_BYTES as i64);
            let bytes: Vec<u8> = query
                .query_row(params![offset + 1, count, id], |row| row.get(0))
                .map_err(|e| e.to_string())?;
            if bytes.len() != count as usize {
                return Err("活动地址保全过程中发生变化".into());
            }
            hash.update(bytes);
        }
    }
    Ok(canonical_json(
        &json!({"v":1,"kind":"legacy-digest","source":source,"key":format!("{:x}",hash.finalize())}),
    ))
}

fn recover(
    conn: &Connection,
    store: &RecoveryRowStore<'_>,
    source: &str,
    id: i64,
    reason: &str,
) -> Result<(), String> {
    let subject = legacy_subject(conn, source, id)?;
    let time=conn.query_row("SELECT CASE WHEN typeof(operation_time) IN('integer','real') THEN operation_time ELSE NULL END FROM operation WHERE id=?1",[id],|row|row.get::<_,rusqlite::types::Value>(0)).map_err(|e|e.to_string())?;
    let time = match time {
        rusqlite::types::Value::Real(value) if !value.is_finite() => rusqlite::types::Value::Null,
        other => other,
    };
    let record = store.capture(
        "operation",
        &[id.into()],
        reason,
        &format!("operation:{id}"),
    )?;
    conn.execute(
        "INSERT INTO operation_recovery(record_id,operation_time,subject)VALUES(?1,?2,?3)",
        params![record.id, time, subject],
    )
    .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM operation WHERE id=?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(super) fn prepare_page(
    conn: &mut Connection,
    after: Option<&str>,
    limit: usize,
    expected_generation: Option<&str>,
) -> Result<OperationPreparationPage, String> {
    let after = preparation_cursor(after, limit)?;
    if !conn.is_autocommit() {
        return Err("活动分页准备需要独立事务".into());
    }
    let tx = crate::database::capture::transaction_with_behavior(&conn, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    check_generation(&tx, expected_generation)?;
    if tx
        .query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
            row.get::<_, bool>(0)
        })
        .map_err(|e| e.to_string())?
    {
        return Err("已有复制日志的活动转换需要显式迁移，原事件保留".into());
    }
    let encoding: String = tx
        .pragma_query_value(None, "encoding", |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if !["UTF-8", "UTF-16le", "UTF-16be"].contains(&encoding.as_str()) {
        return Err("活动文本编码不受支持".into());
    }
    let mut statement = tx
        .prepare(if after.is_some() { NEXT_SQL } else { FIRST_SQL })
        .map_err(|e| e.to_string())?;
    let args = if let Some(after) = after {
        vec![after, (limit + 1) as i64]
    } else {
        vec![(limit + 1) as i64]
    };
    let mut rows = statement
        .query_map(rusqlite::params_from_iter(args), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    drop(statement);
    let has_more = rows.len() > limit;
    rows.truncate(limit);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as i64;
    tx.execute("INSERT OR IGNORE INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source',?1,?2)",params![uuid::Uuid::new_v4().to_string(),now]).map_err(|e|e.to_string())?;
    let source: String = tx
        .query_row(
            "SELECT value FROM schema_meta WHERE key='operation_subject_source'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let store = RecoveryRowStore::new(&tx, &source, &["operation"])?;
    let (mut prepared, mut recovered) = (0, 0);
    for (id, bytes) in &rows {
        if *bytes > 65536 {
            recover(&tx, &store, &source, *id, "activity-row-too-large")?;
            recovered += 1;
            continue;
        }
        let (lossless,time_valid)=tx.query_row("SELECT operation_time,operation_content_type,operation_action,operation_id,CAST(operation_time AS BLOB),CAST(operation_content_type AS BLOB),CAST(operation_action AS BLOB),CAST(operation_id AS BLOB) FROM operation WHERE id=?1",[id],|row|{
            let mut lossless=true;
            for index in 0..4 {
                if let ValueRef::Text(bytes)=row.get_ref(index)? {
                    let Ok(value)=std::str::from_utf8(bytes)else{lossless=false;continue;};
                    let encoded=match encoding.as_str(){"UTF-8"=>value.as_bytes().to_vec(),"UTF-16le"=>value.encode_utf16().flat_map(u16::to_le_bytes).collect(),_=>value.encode_utf16().flat_map(u16::to_be_bytes).collect()};
                    let original:Vec<u8>=row.get(index+4)?;if original!=encoded{lossless=false;}
                }
            }
            let time_valid=match row.get_ref(0)?{ValueRef::Integer(_)=>true,ValueRef::Real(value)=>value.is_finite(),_=>false};
            Ok((lossless,time_valid))
        }).map_err(|e|e.to_string())?;
        if !lossless {
            recover(&tx, &store, &source, *id, "activity-text-not-lossless")?;
            recovered += 1;
        } else if !time_valid {
            recover(&tx, &store, &source, *id, "activity-time-not-publishable")?;
            recovered += 1;
        } else {
            prepared += tx
                .execute(PREPARE_SQL, params![source, id])
                .map_err(|e| e.to_string())?;
        }
    }
    let result = OperationPreparationPage {
        after_id: rows
            .last()
            .map(|row| row.0)
            .or(after)
            .unwrap_or(0)
            .to_string(),
        has_more,
        prepared,
        recovered,
        issues: vec![],
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        conn.execute_batch("DROP TRIGGER trg_operation_subject;INSERT INTO schema_meta(key,value,updated_at)VALUES('local_generation','generation',1);INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(-8,1,7,'content','update'),(1,1,7,CAST(x'61FF' AS TEXT),'update')").unwrap();
        conn
    }
    #[test]
    fn stale_scope_and_invalid_cursors_do_not_prepare_or_drop_rows() {
        let mut conn = database();
        assert!(prepare_page(&mut conn, None, 2, Some("stale"))
            .unwrap_err()
            .contains("DATABASE_REPLACED"));
        for cursor in ["+1", "-0", "9223372036854775808", "01"] {
            assert!(prepare_page(&mut conn, Some(cursor), 2, Some("generation")).is_err());
        }
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM operation WHERE subject IS NULL",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        let first = prepare_page(&mut conn, None, 1, Some("generation")).unwrap();
        assert_eq!(first.after_id, "-8");
        assert_eq!(first.prepared, 1);
        let last = prepare_page(&mut conn, Some(&first.after_id), 1, Some("generation")).unwrap();
        assert_eq!(last.recovered, 1);
        assert!(!last.has_more);
        assert_eq!(
            prepare_page(&mut conn, None, 2, Some("generation"))
                .unwrap()
                .prepared,
            0
        );
    }
    #[test]
    fn partitioned_recovery_failure_and_existing_replica_log_preserve_originals() {
        let mut conn = database();
        conn.execute_batch("UPDATE operation SET operation_action=CAST(zeroblob(70000) AS TEXT) WHERE id=1;CREATE TRIGGER reject_recovery_part BEFORE INSERT ON recovery_record_parts WHEN NEW.part_index=1 BEGIN SELECT RAISE(ABORT,'recovery-failure');END").unwrap();
        assert!(prepare_page(&mut conn, None, 2, Some("generation"))
            .unwrap_err()
            .contains("recovery-failure"));
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM operation WHERE subject IS NULL",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM recovery_records", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        conn.execute_batch("INSERT INTO replica_state(id,source_id,epoch,profile_hash,actor_id,next_sequence,lamport,revision,checkpoint,materialized)VALUES('main','s','e','p','a',0,0,0,x'00',x'00')").unwrap();
        assert!(prepare_page(&mut conn, None, 2, Some("generation"))
            .unwrap_err()
            .contains("显式迁移"));
    }

    #[test]
    fn background_idle_checks_are_read_only_and_stale_generation_never_looks_ready() {
        let mut conn = database();
        conn.execute("DELETE FROM operation", []).unwrap();
        let before = conn.total_changes();
        assert!(prepare_background_page(&mut conn, None, 128, Some("stale"))
            .unwrap_err()
            .contains("DATABASE_REPLACED"));
        for _ in 0..2 {
            let page = prepare_background_page(&mut conn, None, 128, Some("generation")).unwrap();
            assert_eq!(page.phase, "idle");
            assert_eq!(page.page.prepared + page.page.recovered, 0);
        }
        assert_eq!(conn.total_changes(), before);
        assert!(!conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_meta WHERE key='operation_subject_source')",
                [],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
    }

    #[test]
    fn background_pages_keep_signed_cursor_and_preserve_existing_replica_log() {
        let mut conn = database();
        let first = prepare_background_page(&mut conn, None, 1, Some("generation")).unwrap();
        assert_eq!(first.phase, "prepared");
        assert_eq!(first.page.after_id, "-8");
        assert!(first.page.has_more);
        conn.execute_batch("INSERT INTO replica_state(id,source_id,epoch,profile_hash,actor_id,next_sequence,lamport,revision,checkpoint,materialized)VALUES('main','s','e','p','a',0,0,0,x'CAFE',x'BEEF')").unwrap();
        let before = conn.total_changes();
        let held =
            prepare_background_page(&mut conn, Some(&first.page.after_id), 1, Some("generation"))
                .unwrap();
        assert_eq!(held.phase, "migration-required");
        assert_eq!(conn.total_changes(), before);
        assert_eq!(
            conn.query_row(
                "SELECT hex(checkpoint)||hex(materialized) FROM replica_state",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "CAFEBEEF"
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM operation WHERE subject IS NULL",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }
}
