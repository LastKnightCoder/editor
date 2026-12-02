use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryPolicy {
    checkpoint_versions: i64,
    checkpoint_replay_bytes: i64,
}

fn history_policy() -> &'static HistoryPolicy {
    static POLICY: std::sync::OnceLock<HistoryPolicy> = std::sync::OnceLock::new();
    POLICY.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../../../packages/db-schema/document-history-policy.json"
        ))
        .expect("正文历史快照策略配置无效")
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentHistoryWrite {
    operation_id: String,
    checkpoint: Option<String>,
    kind: Option<String>,
    target: Option<i64>,
    target_version: Option<String>,
    target_operation_id: Option<String>,
    /// 并入的最新记录操作 ID；`merged_state` 为该记录合并后的完整增量
    merge_into: Option<String>,
    #[serde(default)]
    strict_group: bool,
    merged_state: Option<String>,
    pub(crate) resource_proofs: Option<Vec<crate::history_resources::HistoryResourceCommit>>,
}
impl ContentHistoryWrite {
    pub(crate) fn is_action(&self) -> bool {
        matches!(self.kind.as_deref(), Some("undo" | "restore"))
    }
}

fn action_fingerprint(
    metadata: &Value,
    write: &ContentHistoryWrite,
    bytes: &[u8],
) -> Result<String, String> {
    let source = &metadata["source"];
    let input = json!({"source":[source["databaseName"],source["generation"],source["librarySourceId"],
        source["contentDocumentId"],source["contentId"],source["contentCreatedAt"]],"baseline":metadata["baselineId"],
        "operationId":write.operation_id,"kind":write.kind,"target":write.target,
        "targetVersion":write.target_version,"targetOperationId":write.target_operation_id,
        "proofs":write.resource_proofs,"updateHash":format!("{:x}",Sha256::digest(bytes))});
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&input).map_err(|e| e.to_string())?)
    ))
}

pub(crate) fn confirmed_action(
    db: &Connection,
    id: &str,
    metadata: &Value,
    write: &ContentHistoryWrite,
    bytes: &[u8],
) -> Result<bool, String> {
    let baseline = metadata["baselineId"].as_str().ok_or("正文历史缺少基线")?;
    let saved:Option<String>=db.query_row("SELECT fingerprint FROM local_history_action_receipts WHERE document_id=?1 AND baseline_id=?2 AND operation_id=?3",params![id,baseline,write.operation_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let Some(saved) = saved else { return Ok(false) };
    if saved != action_fingerprint(metadata, write, bytes)? {
        return Err("CONTENT_HISTORY_CONFLICT: 同一历史操作包含不同输入".into());
    }
    Ok(true)
}

pub(crate) fn confirm_action(
    db: &Connection,
    id: &str,
    metadata: &Value,
    write: &ContentHistoryWrite,
    bytes: &[u8],
) -> Result<(), String> {
    if !write.is_action() {
        return Ok(());
    }
    let baseline = metadata["baselineId"].as_str().ok_or("正文历史缺少基线")?;
    let fingerprint = action_fingerprint(metadata, write, bytes)?;
    db.execute("INSERT OR IGNORE INTO local_history_action_receipts(document_id,baseline_id,operation_id,fingerprint)VALUES(?1,?2,?3,?4)",params![id,baseline,write.operation_id,fingerprint]).map_err(|e|e.to_string())?;
    if !confirmed_action(db, id, metadata, write, bytes)? {
        return Err("CONTENT_HISTORY_CONFLICT: 历史操作回执未持久保存".into());
    }
    Ok(())
}

pub(crate) fn verify_resources(
    db: &Connection,
    metadata: &Value,
    write: &ContentHistoryWrite,
) -> Result<(), String> {
    if metadata["mode"] != "local" || !matches!(write.kind.as_deref(), Some("undo" | "restore")) {
        return Ok(());
    }
    let proofs = write
        .resource_proofs
        .as_ref()
        .ok_or("HISTORY_RESOURCE_UNAVAILABLE: 历史操作缺少资源依据")?;
    let expected = if write.kind.as_deref() == Some("undo") {
        2
    } else {
        1
    };
    if proofs.len() != expected {
        return Err("CONTENT_HISTORY_INVALID: 历史资源依据数量无效".into());
    }
    let target = proofs
        .first()
        .ok_or("CONTENT_HISTORY_INVALID: 缺少历史依据")?;
    let available: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM content_history_versions v WHERE v.id=?1 AND v.retired=0 AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id))",
        [&target.version_id], |row| row.get(0)
    ).map_err(|e|e.to_string())?;
    if !available {
        return Err("SCOPE_CONFLICT: 该历史版本已退役或不存在".into());
    }
    for proof in proofs {
        let scope = &proof.scope;
        if metadata["source"]["databaseName"] != scope.expected_database_name
            || metadata["source"]["generation"] != scope.expected_generation
            || metadata["source"]["librarySourceId"] != scope.expected_source_id
            || metadata["source"]["contentDocumentId"] != scope.expected_document_id
            || metadata["source"]["contentId"].as_i64() != Some(scope.content_id)
            || metadata["source"]["contentCreatedAt"].as_i64() != Some(scope.expected_created_at)
        {
            return Err("CONTENT_SOURCE_CONFLICT: 历史依据与本机会话不一致".into());
        }
        crate::history_resources::verify_basis(db, proof)?;
    }
    if target.version_id
        != json!([
            target.scope.expected_document_id,
            write
                .target_version
                .as_deref()
                .ok_or("CONTENT_HISTORY_INVALID: 缺少目标版本")?
        ])
        .to_string()
    {
        return Err("CONTENT_HISTORY_CONFLICT: 历史依据不是操作目标".into());
    }
    if expected == 2 {
        if db.query_row("SELECT EXISTS(SELECT 1 FROM content_history_versions WHERE target_id=?1 AND json_extract(metadata,'$.kind')='undo')",[&target.version_id],|row|row.get::<_,bool>(0)).map_err(|e|e.to_string())? {return Err("SCOPE_CONFLICT: 该历史已被撤销".into());}
        let previous: Option<String> = db
            .query_row(
                "SELECT previous_id FROM content_history_versions WHERE id=?1",
                [&target.version_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if previous.as_deref() != proofs.get(1).map(|p| p.version_id.as_str()) {
            return Err("CONTENT_HISTORY_CONFLICT: 撤销依据不是目标前序".into());
        }
    }
    Ok(())
}

fn archive_id(metadata: &Value) -> Option<String> {
    if metadata["mode"] != "local" {
        return None;
    }
    let source = &metadata["source"];
    Some(
        json!([
            source["librarySourceId"].as_str()?,
            source["contentDocumentId"].as_str()?
        ])
        .to_string(),
    )
}

pub fn prepare(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS local_content_history (
           document_id TEXT NOT NULL,
           sequence INTEGER NOT NULL,
           operation_id TEXT NOT NULL,
           baseline_id TEXT NOT NULL,
           checkpoint INTEGER NOT NULL,
           metadata TEXT NOT NULL,
           state BLOB NOT NULL,
           PRIMARY KEY(document_id, sequence),
           UNIQUE(document_id, operation_id)
        );
        CREATE TABLE IF NOT EXISTS local_history_action_receipts (
          document_id TEXT NOT NULL,baseline_id TEXT NOT NULL,operation_id TEXT NOT NULL,
          fingerprint TEXT NOT NULL,PRIMARY KEY(document_id,baseline_id,operation_id)
        );",
    )
}

pub fn record(
    connection: &Connection,
    metadata: &Value,
    bytes: &[u8],
    snapshot: bool,
    write: Option<&ContentHistoryWrite>,
) -> Result<(), String> {
    let Some(id) = archive_id(metadata) else {
        return Ok(());
    };
    if bytes.is_empty() {
        return Ok(());
    }
    let baseline = metadata["baselineId"].as_str().ok_or("正文历史缺少基线")?;
    let head: Option<(i64, String, i64)> = connection
        .query_row(
            "SELECT sequence,baseline_id,checkpoint FROM local_content_history
             WHERE document_id=?1 ORDER BY sequence DESC LIMIT 1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let sequence = head.as_ref().map(|row| row.0 + 1).unwrap_or(0);
    let prior = head.as_ref().filter(|row| row.1 == baseline);
    if snapshot {
        if prior.is_some() {
            return Ok(());
        }
    } else if prior.is_none() {
        return Err("本机历史缺少当前正文基线，请重新打开正文".into());
    }
    let mut replay_bytes = 0i64;
    if let (Some(head), Some(input)) = (prior, write) {
        replay_bytes=connection.query_row("SELECT coalesce(sum(length(state)),0) FROM local_content_history WHERE document_id=?1 AND sequence>?2",params![id,head.2],|row|row.get(0)).map_err(|e|e.to_string())?;
        if merge(connection, &id, head.0, head.2, replay_bytes, input)? {
            return Ok(());
        }
        if input.strict_group && input.merge_into.is_some() {
            return Err("HISTORY_GROUP_CHANGED".into());
        }
    }
    let operation_id = if snapshot {
        format!("baseline:{sequence}")
    } else {
        write
            .map(|input| input.operation_id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
    };
    if operation_id.len() > 128 || operation_id.is_empty() {
        return Err("本机历史操作身份无效".into());
    }
    let kind = if snapshot {
        "baseline"
    } else {
        match write.and_then(|input| input.kind.as_deref()) {
            Some("undo") => "undo",
            Some("restore") => "restore",
            None | Some("edit") => "edit",
            _ => return Err("本机历史操作类型无效".into()),
        }
    };
    let encoded = write.and_then(|input| input.checkpoint.as_deref());
    if !snapshot
        && encoded.is_none()
        && prior.is_some_and(|row| {
            sequence - row.2 >= history_policy().checkpoint_versions
                || replay_bytes + bytes.len() as i64 >= history_policy().checkpoint_replay_bytes
        })
    {
        return Err("HISTORY_CHECKPOINT_REQUIRED".into());
    }
    let checkpoint = prior
        .filter(|_| encoded.is_none())
        .map(|row| row.2)
        .unwrap_or(sequence);
    let state = if let Some(encoded) = encoded {
        if encoded.len() > 12 * 1024 * 1024 {
            return Err("本机历史检查点超过限制".into());
        }
        STANDARD
            .decode(encoded)
            .map_err(|error| error.to_string())?
    } else {
        bytes.to_vec()
    };
    let native_target=match write.and_then(|w| w.target_version.as_deref().zip(w.target_operation_id.as_deref())) {
        Some((key,op))=>connection.query_row(
          "SELECT sequence FROM local_content_history WHERE document_id=?1 AND operation_id=?2 AND (json_extract(metadata,'$.kind')!='baseline' OR 'mobile-base:'||baseline_id=?3)",
          params![id,op,key],|r|r.get::<_,i64>(0)).optional().map_err(|e|e.to_string())?,
        None=>write.and_then(|w|w.target)
    };
    let millis = now_millis()?;
    let value = json!({
        "sequence": sequence,
        "operationId": operation_id,
        "actorId": if snapshot { "" } else { "local" },
        "actorName": if snapshot { "" } else { "本机" },
        "kind": kind,
        "time": millis,
        "target": native_target,
        "targetVersion": write.and_then(|input| input.target_version.as_ref()),
    });
    connection
        .execute(
            "INSERT INTO local_content_history VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![
                id,
                sequence,
                operation_id,
                baseline,
                checkpoint,
                value.to_string(),
                state
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// 把本次编辑并入最新记录；最新记录不是客户端预期的那条时返回 false，按新记录写入。
fn merge(
    connection: &Connection,
    id: &str,
    sequence: i64,
    checkpoint: i64,
    replay_bytes: i64,
    input: &ContentHistoryWrite,
) -> Result<bool, String> {
    let (Some(target), Some(encoded)) = (&input.merge_into, &input.merged_state) else {
        return Ok(false);
    };
    if checkpoint == sequence || input.kind.as_deref().is_some_and(|kind| kind != "edit") {
        return Ok(false);
    }
    if input.operation_id.is_empty()
        || input.operation_id.len() > 128
        || encoded.len() > 12 * 1024 * 1024
    {
        return Err("本机历史合并参数无效".into());
    }
    let (operation_id, raw, old_bytes): (String, String,i64) = connection
        .query_row(
            "SELECT operation_id,metadata,length(state) FROM local_content_history WHERE document_id=?1 AND sequence=?2",
            params![id, sequence],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| error.to_string())?;
    let mut entry: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    if &operation_id != target || entry["kind"] != "edit" || entry["sealed"] == true {
        return Ok(false);
    }
    let state = STANDARD
        .decode(encoded)
        .map_err(|error| error.to_string())?;
    if state.is_empty() {
        return Err("本机历史合并内容为空".into());
    }
    let (state, checkpoint) = if replay_bytes - old_bytes + state.len() as i64
        >= history_policy().checkpoint_replay_bytes
    {
        let encoded = input
            .checkpoint
            .as_ref()
            .ok_or("HISTORY_CHECKPOINT_REQUIRED")?;
        let full = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
        if full.is_empty() || full.len() > 8 * 1024 * 1024 {
            return Err("正文历史快照大小无效".into());
        }
        (full, sequence)
    } else {
        (state, checkpoint)
    };
    let start = entry
        .get("startTime")
        .cloned()
        .unwrap_or_else(|| entry["time"].clone());
    entry["startTime"] = start;
    entry["time"] = json!(now_millis()?);
    if entry.get("groupOperationId").is_none() {
        entry["groupOperationId"] = json!(operation_id);
    }
    entry["operationId"] = json!(input.operation_id);
    connection
        .execute(
            "UPDATE local_content_history SET operation_id=?1,metadata=?2,state=?3,checkpoint=?6
             WHERE document_id=?4 AND sequence=?5",
            params![
                input.operation_id,
                entry.to_string(),
                state,
                id,
                sequence,
                checkpoint
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(true)
}

fn now_millis() -> Result<u128, String> {
    Ok(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_millis())
}

#[cfg(test)]
pub(crate) fn seal(connection: &Connection, id: &str, sequence: i64) -> Result<(), String> {
    connection
        .execute(
            "UPDATE local_content_history SET metadata=json_set(metadata,'$.sealed',json('true'))
             WHERE document_id=?1 AND sequence=?2 AND json_extract(metadata,'$.kind')='edit'",
            params![id, sequence],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn collab_local_history(
    app: AppHandle,
    document_id: String,
    before: Option<i64>,
    sequence: Option<i64>,
    dependency_of: Option<i64>,
) -> Result<Value, String> {
    let _lock = crate::collaboration::CACHE_WRITE_LOCK
        .lock()
        .map_err(|_| "缓存保存锁不可用")?;
    let connection = crate::collaboration::session_store(&app)?;
    let metadata: String = connection
        .query_row(
            "SELECT metadata FROM sessions WHERE id=?1",
            [document_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let value = serde_json::from_str(&metadata).map_err(|error| error.to_string())?;
    crate::history_archive::read(&app, &connection, &value, before, sequence, dependency_of)
}
