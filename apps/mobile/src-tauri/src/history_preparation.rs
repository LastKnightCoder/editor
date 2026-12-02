use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use tauri::AppHandle;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPreparationPayload {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub content_id: i64,
    pub expected_created_at: i64,
    pub expected_source_id: String,
    pub expected_document_id: String,
    pub expected_revision: String,
    pub expected_state_hash: String,
    pub cache_prefix: Option<HistoryCachePrefix>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCachePrefix {
    pub cache_id: String,
    pub cache_revision: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPreparationResult {
    pub phase: &'static str,
    pub prepared: bool,
}

pub(crate) fn attached_guard(
    db: &Connection,
    payload: &HistoryPreparationPayload,
) -> Result<bool, String> {
    let generation: String = db
        .query_row(
            "SELECT value FROM schema_meta WHERE key='local_generation'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if generation != payload.expected_generation {
        return Err("DATABASE_REPLACED: 历史准备上下文已失效".into());
    }
    let state: Option<Vec<u8>> = db.query_row("SELECT s.state FROM content_documents d JOIN contents c ON c.id=d.content_id JOIN content_document_states s USING(content_id) CROSS JOIN library_identity l WHERE d.content_id=?1 AND c.create_time=?2 AND d.document_id=?3 AND d.revision=?4 AND s.projection_revision=d.revision AND s.state_hash=?5 AND l.id=1 AND l.source_id=?6 AND NOT EXISTS(SELECT 1 FROM content_document_intents i WHERE i.content_id=d.content_id) AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=d.content_id)",params![payload.content_id,payload.expected_created_at,payload.expected_document_id,payload.expected_revision,payload.expected_state_hash,payload.expected_source_id],|row|row.get(0)).optional().map_err(|e|e.to_string())?;
    let Some(state) = state else { return Ok(false) };
    if format!("{:x}", Sha256::digest(&state)) != payload.expected_state_hash {
        return Err("CONTENT_STATE_CONFLICT: 历史准备正文摘要不一致，原材料保留".into());
    }
    let sessions: Vec<(String,String,String,Vec<u8>)> = db.prepare("SELECT id,metadata,state_hash,state FROM history_cache.sessions WHERE json_extract(metadata,'$.mode')='local' AND json_extract(metadata,'$.source.librarySourceId')=?1 AND json_extract(metadata,'$.source.contentDocumentId')=?2 LIMIT 17").and_then(|mut query|query.query_map(params![payload.expected_source_id,payload.expected_document_id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))?.collect::<rusqlite::Result<Vec<_>>>()).map_err(|e|e.to_string())?;
    if sessions.len() > 16 {
        return Err("CONTENT_HISTORY_CAPACITY: 同正文缓存分支超过准备预算，原文件保留".into());
    }
    for (id, raw, hash, bytes) in sessions {
        let metadata: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        if metadata["source"]["databaseName"] != payload.expected_database_name
            || metadata["source"]["contentId"].as_i64() != Some(payload.content_id)
            || metadata["source"]["contentCreatedAt"].as_i64() != Some(payload.expected_created_at)
        {
            return Err("CONTENT_SOURCE_CONFLICT: 历史缓存属于其他正文来源".into());
        }
        if metadata["source"]
            .get("generation")
            .is_some_and(|value| value != &payload.expected_generation)
        {
            return Ok(false);
        }
        if format!("{:x}", Sha256::digest(&bytes)) != hash {
            return Err("COLLAB_CACHE_CORRUPT: 历史准备缓存摘要错误，原文件保留".into());
        }
        let (updates,invalid,last):(i64,i64,i64)=db.query_row("SELECT count(*),coalesce(sum(CASE WHEN hash IS NULL THEN 1 ELSE 0 END),0),coalesce(max(id),0) FROM history_cache.updates WHERE document_id=?1",[&id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).map_err(|e|e.to_string())?;
        if invalid != 0 {
            return Err("COLLAB_CACHE_CORRUPT: 历史准备增量缺少摘要".into());
        }
        let drafts:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM history_cache.input_drafts WHERE document_id=?1 AND applied=0 UNION ALL SELECT 1 FROM history_cache.document_drafts WHERE document_id=?1 AND applied=0)",[&id],|row|row.get(0)).map_err(|e|e.to_string())?;
        if drafts {
            return Ok(false);
        }
        let revision = format!("{}:{:x}:{}", hash, Sha256::digest(raw.as_bytes()), last);
        let receipt:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM content_document_cache_receipts WHERE content_id=?1 AND cache_id=?2 AND cache_revision=?3 AND state_hash=?4)",params![payload.content_id,id,revision,payload.expected_state_hash],|row|row.get(0)).map_err(|e|e.to_string())?;
        let confirmed_key = format!("history-cache-prefix:{}", id);
        let confirmed: Option<String> = db
            .query_row(
                "SELECT value FROM history_cache.settings WHERE key=?1",
                [&confirmed_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if !receipt
            && !payload
                .cache_prefix
                .as_ref()
                .is_some_and(|prefix| prefix.cache_id == id && prefix.cache_revision == revision)
            && confirmed.as_deref()
                != Some(
                    json!([revision, payload.expected_state_hash])
                        .to_string()
                        .as_str(),
                )
            && !(updates == 0 && bytes == state)
        {
            return Ok(false);
        }
        let mut query = db
            .prepare(
                "SELECT state,hash FROM history_cache.updates WHERE document_id=?1 ORDER BY id",
            )
            .map_err(|e| e.to_string())?;
        let mut rows = query.query([&id]).map_err(|e| e.to_string())?;
        let mut total = bytes.len();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let delta: Vec<u8> = row.get(0).map_err(|e| e.to_string())?;
            let hash: String = row.get(1).map_err(|e| e.to_string())?;
            total += delta.len();
            if total > 64 * 1024 * 1024 {
                return Err("CONTENT_HISTORY_CAPACITY: 缓存前缀超过历史准备预算".into());
            }
            if format!("{:x}", Sha256::digest(&delta)) != hash {
                return Err("COLLAB_CACHE_CORRUPT: 历史准备增量摘要错误".into());
            }
        }
        db.execute("INSERT INTO history_cache.settings(key,value)VALUES(?1,?2) ON CONFLICT(key)DO UPDATE SET value=excluded.value WHERE value<>excluded.value",params![confirmed_key,json!([revision,payload.expected_state_hash]).to_string()]).map_err(|e|e.to_string())?;
    }
    Ok(true)
}

pub(crate) fn prepare(
    db: &mut Connection,
    cache_path: &Path,
    payload: &HistoryPreparationPayload,
) -> Result<HistoryPreparationResult, String> {
    if !db.is_autocommit() {
        return Err("历史准备不能持有业务事务".into());
    }
    if payload.content_id <= 0
        || payload.content_id > 9_007_199_254_740_991
        || payload.expected_state_hash.len() != 64
        || !payload
            .expected_state_hash
            .bytes()
            .all(|value| value.is_ascii_digit() || (b'a'..=b'f').contains(&value))
        || [
            &payload.expected_database_name,
            &payload.expected_generation,
            &payload.expected_source_id,
            &payload.expected_document_id,
            &payload.expected_revision,
        ]
        .iter()
        .any(|value| value.is_empty() || value.len() > 256)
        || payload
            .cache_prefix
            .as_ref()
            .is_some_and(|prefix| prefix.cache_id.len() > 256 || prefix.cache_revision.len() > 256)
    {
        return Err("CONTENT_HISTORY_INVALID: 历史准备来源或预算无效".into());
    }
    let generation: String = db
        .query_row(
            "SELECT value FROM schema_meta WHERE key='local_generation'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if generation != payload.expected_generation {
        return Err("DATABASE_REPLACED: 历史准备上下文已失效".into());
    }
    if !crate::database::capture::replica_writes_allowed(
        db,
        crate::history_archive::CAPTURE_TABLES,
    )? {
        return Ok(HistoryPreparationResult {
            phase: "migration-required",
            prepared: false,
        });
    }
    let prepared = crate::history_archive::capture_prepared(db, cache_path, payload)?;
    Ok(HistoryPreparationResult {
        phase: if prepared { "prepared" } else { "pending" },
        prepared,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPreparationPage {
    pub phase: &'static str,
    pub after: i64,
    pub has_more: bool,
    pub prepared: usize,
    pub pending: usize,
    pub issues: Vec<i64>,
}

pub(crate) fn prepare_page(
    db: &mut Connection,
    cache_path: &Path,
    database: &str,
    generation: &str,
    after: i64,
    limit: usize,
) -> Result<HistoryPreparationPage, String> {
    if after < 0 || limit == 0 || limit > 8 {
        return Err("CONTENT_HISTORY_INVALID: 历史准备分页超过预算".into());
    }
    let actual: String = db
        .query_row(
            "SELECT value FROM schema_meta WHERE key='local_generation'",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if actual != generation {
        return Err("DATABASE_REPLACED: 历史准备上下文已失效".into());
    }
    if !crate::database::capture::replica_writes_allowed(
        db,
        crate::history_archive::CAPTURE_TABLES,
    )? {
        return Ok(HistoryPreparationPage {
            phase: "migration-required",
            after,
            has_more: false,
            prepared: 0,
            pending: 0,
            issues: Vec::new(),
        });
    }
    db.execute(
        "ATTACH DATABASE ? AS history_pending",
        [cache_path.to_string_lossy().as_ref()],
    )
    .map_err(|e| e.to_string())?;
    let selected = (|| -> Result<Vec<HistoryPreparationPayload>, String> {
        let mut query=db.prepare("SELECT c.id,c.create_time,d.document_id,d.revision,s.state_hash,l.source_id FROM contents c JOIN content_documents d ON d.content_id=c.id JOIN content_document_states s USING(content_id) CROSS JOIN library_identity l LEFT JOIN content_document_history_receipts h USING(content_id)
          WHERE l.id=1 AND c.id>?1 AND s.projection_revision=d.revision
          AND NOT EXISTS(SELECT 1 FROM content_document_intents i WHERE i.content_id=c.id)
          AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=c.id)
          AND (h.state_hash IS NOT s.state_hash
            OR EXISTS(SELECT 1 FROM content_history_versions v WHERE v.document_id=d.document_id AND json_extract(v.metadata,'$.kind')='edit' AND json_extract(v.metadata,'$.sealed') IS NOT 1)
            OR EXISTS(SELECT 1 FROM history_pending.local_content_history e WHERE e.document_id=json_array(l.source_id,d.document_id) AND json_extract(e.metadata,'$.kind')!='baseline' AND NOT EXISTS(SELECT 1 FROM content_history_versions v WHERE v.document_id=d.document_id AND json_extract(v.metadata,'$.operationId')=e.operation_id))
            OR EXISTS(SELECT 1 FROM document_history_entries e WHERE e.document_id=d.document_id AND json_extract(e.metadata,'$.kind')!='baseline' AND NOT EXISTS(SELECT 1 FROM content_history_versions v WHERE v.document_id=d.document_id AND json_extract(v.metadata,'$.operationId')=e.operation_id)))
          ORDER BY c.id LIMIT ?2").map_err(|e|e.to_string())?;
        query
            .query_map(params![after, limit + 1], |row| {
                Ok(HistoryPreparationPayload {
                    expected_database_name: database.into(),
                    expected_generation: generation.into(),
                    content_id: row.get(0)?,
                    expected_created_at: row.get(1)?,
                    expected_document_id: row.get(2)?,
                    expected_revision: row.get(3)?,
                    expected_state_hash: row.get(4)?,
                    cache_prefix: None,
                    expected_source_id: row.get(5)?,
                })
            })
            .and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>())
            .map_err(|e| e.to_string())
    })();
    let detach = db
        .execute_batch("DETACH DATABASE history_pending")
        .map_err(|e| e.to_string());
    let mut selected = selected?;
    detach?;
    let more = selected.len() > limit;
    selected.truncate(limit);
    let mut page = HistoryPreparationPage {
        phase: "idle",
        after: selected.last().map(|row| row.content_id).unwrap_or(after),
        has_more: more,
        prepared: 0,
        pending: 0,
        issues: Vec::new(),
    };
    for payload in selected {
        match prepare(db, cache_path, &payload) {
            Ok(result) if result.prepared => page.prepared += 1,
            Ok(_) => page.pending += 1,
            Err(error) if error.starts_with("DATABASE_REPLACED") => return Err(error),
            Err(_) => page.issues.push(payload.content_id),
        }
    }
    if page.prepared + page.pending + page.issues.len() > 0 {
        page.phase = "prepared";
    }
    Ok(page)
}

pub(crate) fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut after = 0i64;
        let mut scope = String::new();
        let mut reported = false;
        loop {
            let handle = app.clone();
            let observed = scope.clone();
            let result = tauri::async_runtime::spawn_blocking(
                move || -> Result<(String, HistoryPreparationPage), String> {
                    let _lock = crate::collaboration::CACHE_WRITE_LOCK
                        .lock()
                        .map_err(|_| "缓存保存锁不可用")?;
                    let cache = crate::collaboration::session_store(&handle)?;
                    let path = cache.path().ok_or("历史缓存路径缺失")?.to_owned();
                    let mut db = crate::database::open_active_database(&handle)?;
                    let database = db.database_name().to_owned();
                    let generation = crate::database::history_generation(&db)?;
                    let key = json!([database, generation]).to_string();
                    let page = prepare_page(
                        &mut db,
                        Path::new(&path),
                        &database,
                        &generation,
                        if key == observed { after } else { 0 },
                        2,
                    )?;
                    Ok((key, page))
                },
            )
            .await;
            match result {
                Ok(Ok((key, page))) => {
                    scope = key;
                    after = if page.has_more { page.after } else { 0 };
                    if !page.issues.is_empty() {
                        if !reported {
                            eprintln!("[history-preparation] 部分原历史保留等待处理");
                        }
                        reported = true;
                    } else {
                        reported = false;
                    }
                }
                _ => {
                    if !reported {
                        eprintln!("[history-preparation] 准备中断，原材料与缺口保留");
                    }
                    reported = true;
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
}

#[tauri::command]
pub fn prepare_content_history(
    app: AppHandle,
    payload: HistoryPreparationPayload,
) -> Result<HistoryPreparationResult, String> {
    let _lock = crate::collaboration::CACHE_WRITE_LOCK
        .lock()
        .map_err(|_| "缓存保存锁不可用")?;
    let cache = crate::collaboration::session_store(&app)?;
    let path = cache.path().ok_or("历史缓存路径缺失")?.to_owned();
    let mut db = crate::database::open_active_database(&app)?;
    if db.database_name() != payload.expected_database_name {
        return Err("DATABASE_REPLACED: 历史资料库已切换".into());
    }
    prepare(&mut db, Path::new(&path), &payload)
}

#[cfg(test)]
#[path = "history_preparation_tests.rs"]
mod tests;
