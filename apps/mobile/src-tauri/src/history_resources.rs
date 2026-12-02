use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tauri::AppHandle;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryResourceScope {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub content_id: i64,
    pub expected_created_at: i64,
    pub expected_source_id: String,
    pub expected_document_id: String,
}

#[derive(Debug, Serialize)]
pub struct HistoryResourceVersion {
    id: String,
    document_id: String,
    version_key: String,
    previous_id: Option<String>,
    target_id: Option<String>,
    checkpoint: i64,
    metadata: String,
    state: Option<String>,
    retired: i64,
    #[serde(skip)]
    state_length: usize,
}

impl HistoryResourceVersion {
    fn payload_hash(&self) -> Result<String, String> {
        let mut digest = Sha256::new();
        digest.update(
            serde_json::to_vec(&json!([
                self.id,
                self.document_id,
                self.version_key,
                self.previous_id,
                self.target_id,
                self.checkpoint,
                self.metadata,
                self.retired
            ]))
            .map_err(|e| e.to_string())?,
        );
        if let Some(state) = &self.state {
            digest.update(STANDARD.decode(state).map_err(|e| e.to_string())?);
        }
        Ok(format!("{:x}", digest.finalize()))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryResourceCandidate {
    pub phase: &'static str,
    pub ready: bool,
    pub chain: Vec<HistoryResourceVersion>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryResourceSet {
    pub payload_hash: String,
    pub state_hash: Option<String>,
    pub resources: Vec<String>,
    pub unresolved: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryResourceProof {
    pub id: String,
    pub payload_hash: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryResourceCommit {
    pub scope: HistoryResourceScope,
    pub version_id: String,
    pub chain: Vec<HistoryResourceProof>,
    pub value: HistoryResourceSet,
}

pub(crate) fn scope(db: &Connection, request: &HistoryResourceScope) -> Result<(), String> {
    if request.content_id <= 0
        || request.content_id > 9_007_199_254_740_991
        || [
            &request.expected_database_name,
            &request.expected_generation,
            &request.expected_source_id,
            &request.expected_document_id,
        ]
        .iter()
        .any(|v| v.is_empty() || v.len() > 256)
    {
        return Err("CONTENT_HISTORY_INVALID: 资源准备来源无效".into());
    }
    if crate::database::history_generation(db)? != request.expected_generation {
        return Err("DATABASE_REPLACED: 历史资源准备上下文已失效".into());
    }
    let matches: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM contents c JOIN content_documents d ON d.content_id=c.id CROSS JOIN library_identity l WHERE c.id=?1 AND c.create_time=?2 AND d.document_id=?3 AND l.id=1 AND l.source_id=?4 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=c.id))",params![request.content_id,request.expected_created_at,request.expected_document_id,request.expected_source_id],|row|row.get(0)).map_err(|e|e.to_string())?;
    if !matches {
        return Err("CONTENT_SOURCE_CONFLICT: 历史资源准备正文来源已变化".into());
    }
    Ok(())
}

fn read_version(db: &Connection, id: &str) -> Result<HistoryResourceVersion, String> {
    let (mut version, state, codec) = db.query_row("SELECT id,document_id,version_key,previous_id,target_id,checkpoint,metadata,state,retired,payload_codec FROM content_history_versions WHERE id=?1",[id],|row| {
        let state: Option<Vec<u8>> = row.get(7)?;
        Ok((HistoryResourceVersion { id:row.get(0)?,document_id:row.get(1)?,version_key:row.get(2)?,previous_id:row.get(3)?,target_id:row.get(4)?,checkpoint:row.get(5)?,metadata:row.get(6)?,state:None,retired:row.get(8)?,state_length:0 }, state, row.get::<_, String>(9)?))
    }).map_err(|e|format!("CONTENT_HISTORY_CONFLICT: 原历史版本缺失: {e}"))?;
    if let Some(state) = state {
        let raw = crate::history_payload::decode(&codec, &state)?;
        version.state_length = raw.len();
        version.state = Some(STANDARD.encode(raw));
    }
    Ok(version)
}

fn chain(db: &Connection, id: &str, document: &str) -> Result<Vec<HistoryResourceVersion>, String> {
    let mut current = read_version(db, id)?;
    let metadata: serde_json::Value =
        serde_json::from_str(&current.metadata).map_err(|e| e.to_string())?;
    if metadata["kind"] == "edit" && metadata["sealed"] != true {
        return Err("CONTENT_HISTORY_PENDING: 历史版本尚未封口".into());
    }
    if current.document_id != document {
        return Err("CONTENT_SOURCE_CONFLICT: 原历史属于其他正文".into());
    }
    if current.retired == 1 && current.state.is_none() {
        return Ok(vec![current]);
    }
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    let mut total = 0;
    loop {
        if current.document_id != document
            || !seen.insert(current.id.clone())
            || current.state.is_none()
        {
            return Err("CONTENT_HISTORY_CONFLICT: 历史链不完整或循环，原材料保留".into());
        }
        total += current.state_length;
        if total > 64 * 1024 * 1024 || result.len() >= 8192 {
            return Err("CONTENT_HISTORY_CAPACITY: 历史资源回放超过预算".into());
        }
        let complete = current.checkpoint == 1;
        let previous = current.previous_id.clone();
        result.push(current);
        if complete {
            break;
        }
        current = read_version(
            db,
            &previous.ok_or("CONTENT_HISTORY_CONFLICT: 原历史缺少检查点")?,
        )?;
    }
    result.reverse();
    Ok(result)
}

pub(crate) fn version_candidate(
    db: &Connection,
    request: &HistoryResourceScope,
    id: &str,
) -> Result<HistoryResourceCandidate, String> {
    scope(db, request)?;
    Ok(HistoryResourceCandidate {
        phase: "pending",
        ready: false,
        chain: chain(db, id, &request.expected_document_id)?,
    })
}

pub(crate) fn verify_basis(db: &Connection, request: &HistoryResourceCommit) -> Result<(), String> {
    scope(db, &request.scope)?;
    if request.chain.is_empty() || request.chain.len() > 8192 {
        return Err("CONTENT_HISTORY_INVALID: 历史依据超过预算".into());
    }
    let actual = chain(db, &request.version_id, &request.scope.expected_document_id)?;
    if actual.len() != request.chain.len() {
        return Err("CONTENT_HISTORY_CONFLICT: 历史依据已变化".into());
    }
    for (version, proof) in actual.iter().zip(&request.chain) {
        if version.id != proof.id || version.payload_hash()? != proof.payload_hash {
            return Err("CONTENT_HISTORY_CONFLICT: 历史依据已变化".into());
        }
    }
    let target = actual
        .last()
        .ok_or("CONTENT_HISTORY_CONFLICT: 历史依据缺失")?;
    if target.payload_hash()? != request.value.payload_hash {
        return Err("CONTENT_HISTORY_CONFLICT: 清单原载荷不一致".into());
    }
    if request.value.state_hash.is_none() || !request.value.unresolved.is_empty() {
        return Err(
            "HISTORY_RESOURCE_UNAVAILABLE: 部分附件没有可验证的历史副本，原正文保留".into(),
        );
    }
    let saved: Option<String> = db
        .query_row(
            "SELECT data FROM content_history_resources WHERE version_id=?1",
            [&request.version_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(raw) = saved {
        let value: HistoryResourceSet = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        if value != request.value {
            return Err("CONTENT_HISTORY_CONFLICT: 历史资源清单与回放不一致".into());
        }
    }
    for id in &request.value.resources {
        if !db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM resource_blobs WHERE id=?1)",
                [id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|e| e.to_string())?
        {
            return Err("RESOURCE_PENDING: 历史资源清单尚未接收".into());
        }
    }
    Ok(())
}

pub(crate) fn read_candidate(
    db: &mut Connection,
    request: &HistoryResourceScope,
) -> Result<HistoryResourceCandidate, String> {
    let tx = db.transaction().map_err(|e| e.to_string())?;
    scope(&tx, request)?;
    if !crate::database::capture::replica_writes_allowed(
        &tx,
        crate::history_archive::CAPTURE_TABLES,
    )? {
        return Ok(HistoryResourceCandidate {
            phase: "migration-required",
            ready: false,
            chain: vec![],
        });
    }
    let id: Option<String> = tx.query_row("SELECT v.id FROM content_history_versions v LEFT JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=?1 AND r.version_id IS NULL AND (json_extract(v.metadata,'$.kind')!='edit' OR json_extract(v.metadata,'$.sealed')=1) ORDER BY v.sequence,v.id LIMIT 1",[&request.expected_document_id],|row|row.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(id) = id {
        return Ok(HistoryResourceCandidate {
            phase: "pending",
            ready: false,
            chain: chain(&tx, &id, &request.expected_document_id)?,
        });
    }
    let missing: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM content_history_versions v LEFT JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=?1 AND r.version_id IS NULL)",[&request.expected_document_id],|row|row.get(0)).map_err(|e|e.to_string())?;
    Ok(HistoryResourceCandidate {
        phase: if missing { "pending" } else { "prepared" },
        ready: !missing,
        chain: vec![],
    })
}

pub(crate) fn commit(db: &mut Connection, request: &HistoryResourceCommit) -> Result<(), String> {
    let sha = |value: &str| {
        value.len() == 64
            && value
                .bytes()
                .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
    };
    let ordered =
        |values: &[String]| values.iter().all(|v| sha(v)) && values.windows(2).all(|v| v[0] < v[1]);
    if request.chain.is_empty()
        || request.chain.len() > 8192
        || request.version_id.len() > 2048
        || !sha(&request.value.payload_hash)
        || request.value.state_hash.as_deref().is_some_and(|v| !sha(v))
        || !ordered(&request.value.resources)
        || !ordered(&request.value.unresolved)
        || serde_json::to_vec(&request.value)
            .map_err(|e| e.to_string())?
            .len()
            > 64 * 1024 * 1024
    {
        return Err("CONTENT_HISTORY_INVALID: 历史资源清单或前缀无效".into());
    }
    let tx =
        crate::database::capture::transaction_with_behavior(db, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
    scope(&tx, &request.scope)?;
    if !crate::database::capture::replica_writes_allowed(
        &tx,
        crate::history_archive::CAPTURE_TABLES,
    )? {
        return Err("CONTENT_HISTORY_MIGRATION_REQUIRED: 旧复制日志未完成迁移".into());
    }
    let actual = chain(
        &tx,
        &request.version_id,
        &request.scope.expected_document_id,
    )?;
    if actual.len() != request.chain.len() {
        return Err("CONTENT_HISTORY_CONFLICT: 历史链在计算期间已变化".into());
    }
    for (version, proof) in actual.iter().zip(&request.chain) {
        if version.id != proof.id || version.payload_hash()? != proof.payload_hash {
            return Err("CONTENT_HISTORY_CONFLICT: 历史载荷在计算期间已变化，原件保留".into());
        }
    }
    let target = actual
        .last()
        .ok_or("CONTENT_HISTORY_CONFLICT: 历史链为空")?;
    if target.payload_hash()? != request.value.payload_hash
        || ((target.state.is_none()) != request.value.state_hash.is_none())
    {
        return Err("CONTENT_HISTORY_CONFLICT: 清单绑定的原载荷不一致".into());
    }
    for id in &request.value.resources {
        if !tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM resource_blobs WHERE id=?1)",
                [id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|e| e.to_string())?
        {
            return Err("CONTENT_HISTORY_PENDING: 资源清单缺失，原历史保留".into());
        }
    }
    let saved: Option<String> = tx
        .query_row(
            "SELECT data FROM content_history_resources WHERE version_id=?1",
            [&request.version_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(saved) = saved {
        let saved: HistoryResourceSet = serde_json::from_str(&saved).map_err(|e| e.to_string())?;
        if saved != request.value {
            return Err("CONTENT_HISTORY_CONFLICT: 同一历史版本的清单矛盾".into());
        }
    } else {
        let value = serde_json::to_value(&request.value).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO content_history_resources(version_id,data)VALUES(?1,?2)",
            params![request.version_id, value.to_string()],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn read_content_history_resources(
    app: AppHandle,
    payload: HistoryResourceScope,
) -> Result<HistoryResourceCandidate, String> {
    let mut db = crate::database::open_active_database(&app)?;
    if db.database_name() != payload.expected_database_name {
        return Err("DATABASE_REPLACED: 历史资源资料库已切换".into());
    }
    read_candidate(&mut db, &payload)
}

#[tauri::command]
pub fn commit_content_history_resources(
    app: AppHandle,
    payload: HistoryResourceCommit,
) -> Result<(), String> {
    let mut db = crate::database::open_active_database(&app)?;
    if db.database_name() != payload.scope.expected_database_name {
        return Err("DATABASE_REPLACED: 历史资源资料库已切换".into());
    }
    commit(&mut db, &payload)
}

#[cfg(test)]
#[path = "history_resources_tests.rs"]
mod tests;
