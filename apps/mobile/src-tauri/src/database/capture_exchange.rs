use super::{
    capture::{verify_configuration, CaptureConfiguration},
    replica_commit, replica_native,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use tauri::{AppHandle, WebviewWindow};

const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_IMAGE: usize = 256 * 1024 * 1024;
pub(crate) const METADATA: &[&str] = &[
    "replica_state",
    "replica_identity",
    "replica_events",
    "replica_inbox",
    "replica_outbox",
    "replica_applications",
    "replica_rows",
    "replica_publications",
    "replica_publication_members",
    "replica_publication_pending",
    "replica_publication_links",
    "replica_publication_disputes",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureScope {
    pub database: String,
    pub configuration: CaptureConfiguration,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaptureReceipt {
    pub id: String,
    pub transaction_id: String,
    pub payload_hash: String,
}
fn batch_id(value: &str) -> Result<i64, String> {
    value
        .parse::<i64>()
        .ok()
        .filter(|id| *id > 0 && id.to_string() == value)
        .ok_or_else(|| "REPLICA_CAPTURE_INVALID: 批次游标无效".into())
}

pub(crate) fn read_batch(
    db: &Connection,
    receipt: &CaptureReceipt,
    configuration: &CaptureConfiguration,
) -> Result<Vec<u8>, String> {
    let id = batch_id(&receipt.id)?;
    let (transaction,raw,length,count,digest):(String,String,usize,usize,String)=db.query_row("SELECT transaction_id,configuration,byte_length,part_count,payload_hash FROM replica_capture_batches WHERE id=?1",[id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?))).map_err(|_|"REPLICA_CAPTURE_CONFLICT: 原批次已变化")?;
    if transaction != receipt.transaction_id
        || digest != receipt.payload_hash
        || serde_json::from_str::<CaptureConfiguration>(&raw).map_err(|e| e.to_string())?
            != *configuration
        || length == 0
        || length > MAX_BYTES
        || count != length.div_ceil(512 * 1024)
    {
        return Err("REPLICA_CAPTURE_CONFLICT: 原批次身份或容量不一致".into());
    }
    let mut statement = db
        .prepare(
            "SELECT part,bytes,sha256 FROM replica_capture_parts WHERE batch_id=?1 ORDER BY part",
        )
        .map_err(|e| e.to_string())?;
    let mut rows = statement.query([id]).map_err(|e| e.to_string())?;
    let mut result = Vec::with_capacity(length);
    let mut index = 0;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let part: i64 = row.get(0).map_err(|e| e.to_string())?;
        let bytes: Vec<u8> = row.get(1).map_err(|e| e.to_string())?;
        let sha: String = row.get(2).map_err(|e| e.to_string())?;
        if part != index
            || bytes.is_empty()
            || bytes.len() > 512 * 1024
            || result.len() + bytes.len() > length
            || format!("{:x}", Sha256::digest(&bytes)) != sha
        {
            return Err("REPLICA_CAPTURE_CORRUPT: 捕获分片不完整或摘要错误".into());
        }
        result.extend(bytes);
        index += 1;
    }
    if index as usize != count
        || result.len() != length
        || format!("{:x}", Sha256::digest(&result)) != digest
    {
        return Err("REPLICA_CAPTURE_CORRUPT: 原批次摘要不一致".into());
    }
    Ok(result)
}

pub(crate) fn inverse(
    db: &Connection,
    receipt: &CaptureReceipt,
    scope: &CaptureScope,
) -> Result<Vec<u8>, String> {
    verify_configuration(db, &scope.configuration)?;
    let bytes = read_batch(db, receipt, &scope.configuration)?;
    let mut output = std::ptr::null_mut();
    let mut length = 0;
    let status = unsafe {
        rusqlite::ffi::sqlite3changeset_invert(
            bytes.len() as i32,
            bytes.as_ptr().cast_mut().cast(),
            &mut length,
            &mut output,
        )
    };
    if status != rusqlite::ffi::SQLITE_OK {
        unsafe { rusqlite::ffi::sqlite3_free(output) };
        return Err(format!(
            "REPLICA_CAPTURE_CORRUPT: 原批次无法逆向读取: {status}"
        ));
    }
    if output.is_null() || length < 0 || length as usize > MAX_BYTES {
        unsafe { rusqlite::ffi::sqlite3_free(output) };
        return Err("REPLICA_CAPTURE_CAPACITY: 逆向批次超过预算".into());
    }
    let result = unsafe {
        let bytes = std::slice::from_raw_parts(output.cast::<u8>(), length as usize).to_vec();
        rusqlite::ffi::sqlite3_free(output);
        bytes
    };
    Ok(result)
}

pub(crate) fn commit(
    db: &Connection,
    scope: &CaptureScope,
    expected: &str,
    bytes: &[u8],
    receipts: &[CaptureReceipt],
) -> Result<Option<String>, String> {
    if bytes.len() > MAX_BYTES || receipts.is_empty() || receipts.len() > 256 {
        return Err("REPLICA_CAPTURE_CAPACITY: 转换提交超过预算".into());
    }
    for row in replica_native::inspect(bytes)? {
        if !METADATA.contains(&row.table()) {
            return Err("REPLICA_CAPTURE_INVALID: 转换提交不能覆盖业务事实或原批次".into());
        }
    }
    replica_commit::commit_with(db, expected, bytes, &BTreeMap::new(), || {
        verify_configuration(db, &scope.configuration)?;
        let state:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM replica_state WHERE id='main' AND source_id=?1 AND epoch=?2 AND actor_id=?3 AND profile_hash=?4)",params![scope.configuration.source_id,scope.configuration.epoch,scope.configuration.actor,scope.configuration.profile_hash],|row|row.get(0)).map_err(|e|e.to_string())?;
        if !state {
            return Err("REPLICA_CAPTURE_CONFLICT: 转换后的事件不属于捕获来源".into());
        }
        let mut query=db.prepare("SELECT id,transaction_id,payload_hash FROM replica_capture_batches ORDER BY id LIMIT ?1").map_err(|e|e.to_string())?;
        let heads = query
            .query_map([receipts.len()], |row| {
                Ok(CaptureReceipt {
                    id: row.get::<_, i64>(0)?.to_string(),
                    transaction_id: row.get(1)?,
                    payload_hash: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        if heads.len() != receipts.len()
            || heads.iter().zip(receipts).any(|(a, b)| {
                a.id != b.id
                    || a.transaction_id != b.transaction_id
                    || a.payload_hash != b.payload_hash
            })
        {
            return Err("REPLICA_CAPTURE_CONFLICT: 捕获确认不是准确队首".into());
        }
        drop(query);
        for receipt in receipts {
            db.execute(
                "DELETE FROM replica_capture_batches WHERE id=?1",
                [batch_id(&receipt.id)?],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

#[derive(Serialize)]
pub struct CaptureSnapshot {
    pub stamp: String,
    pub image: String,
}
#[derive(Deserialize)]
pub struct InverseRequest {
    pub scope: CaptureScope,
    pub receipt: CaptureReceipt,
}
#[derive(Deserialize)]
pub struct CommitRequest {
    pub scope: CaptureScope,
    pub expected: String,
    pub bytes: String,
    pub receipts: Vec<CaptureReceipt>,
}

#[derive(Serialize)]
pub struct CaptureObservation {
    pub stamp: String,
    pub pending: bool,
}

#[derive(Deserialize)]
pub struct CaptureTailRequest {
    pub scope: CaptureScope,
    pub expected: String,
    pub after: String,
}
#[derive(Serialize)]
pub struct CaptureTailBatch {
    pub receipt: CaptureReceipt,
    pub bytes: String,
}
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum CaptureTail {
    SnapshotRequired,
    Ready {
        stamp: String,
        batches: Vec<CaptureTailBatch>,
        sequences: BTreeMap<String, String>,
    },
}
pub(crate) fn tail(db: &Connection, request: &CaptureTailRequest) -> Result<CaptureTail, String> {
    verify_configuration(db, &request.scope.configuration)?;
    let after = batch_id(&request.after)?;
    let stamp = replica_commit::token(db)?;
    let Some(chain) = super::capture::continuation_batches(&request.expected, &stamp) else {
        return Ok(CaptureTail::SnapshotRequired);
    };
    if chain.is_empty() || chain.len() > 256 || chain.iter().any(|id| *id <= after) {
        return Ok(CaptureTail::SnapshotRequired);
    }
    let headers=db.prepare("SELECT id,transaction_id,payload_hash FROM replica_capture_batches WHERE id>?1 ORDER BY id LIMIT 257").map_err(|e|e.to_string())?.query_map([after],|row|Ok(CaptureReceipt{id:row.get::<_,i64>(0)?.to_string(),transaction_id:row.get(1)?,payload_hash:row.get(2)?})).map_err(|e|e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e|e.to_string())?;
    if headers.len() != chain.len()
        || headers
            .iter()
            .zip(&chain)
            .any(|(receipt, id)| receipt.id != id.to_string())
    {
        return Ok(CaptureTail::SnapshotRequired);
    }
    let mut total = 0;
    let mut batches = Vec::new();
    for receipt in headers {
        let length: usize = db
            .query_row(
                "SELECT byte_length FROM replica_capture_batches WHERE id=?1",
                [batch_id(&receipt.id)?],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if length > 16 * 1024 * 1024 || total > 16 * 1024 * 1024 - length {
            return Ok(CaptureTail::SnapshotRequired);
        }
        total += length;
        let bytes = read_batch(db, &receipt, &request.scope.configuration)?;
        batches.push(CaptureTailBatch {
            receipt,
            bytes: STANDARD.encode(bytes),
        });
    }
    let mut statement = db.prepare("SELECT name,CAST(seq AS INTEGER),typeof(seq) IN ('integer','real') AND seq>=0 AND seq=CAST(seq AS INTEGER) FROM sqlite_sequence").map_err(|e|e.to_string())?;
    let mut rows = statement.query([]).map_err(|e| e.to_string())?;
    let mut sequences = BTreeMap::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let name: String = row.get(0).map_err(|e| e.to_string())?;
        if !request.scope.configuration.tables.contains(&name) {
            continue;
        }
        if !row.get::<_, bool>(2).map_err(|e| e.to_string())? {
            return Err("REPLICA_CAPTURE_INVALID: 分配水位不是准确整数".into());
        }
        sequences.insert(
            name,
            row.get::<_, i64>(1).map_err(|e| e.to_string())?.to_string(),
        );
    }
    Ok(CaptureTail::Ready {
        stamp,
        batches,
        sequences,
    })
}

#[tauri::command]
pub async fn replica_capture_tail(
    app: AppHandle,
    window: WebviewWindow,
    payload: CaptureTailRequest,
) -> Result<CaptureTail, String> {
    crate::plugin_transport::window_allowed(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = super::open_active_database(&app)?;
        if db.database_name() != payload.scope.database {
            return Err("DATABASE_REPLACED: 捕获资料库已切换".into());
        }
        let tx = db.transaction().map_err(|e| e.to_string())?;
        tail(&tx, &payload)
    })
    .await
    .map_err(|_| "REPLICA_CAPTURE_FAILED: 捕获尾段读取中断".to_string())?
}

#[tauri::command]
pub async fn replica_capture_observe(
    app: AppHandle,
    window: WebviewWindow,
    payload: CaptureScope,
) -> Result<CaptureObservation, String> {
    crate::plugin_transport::window_allowed(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = super::open_active_database(&app)?;
        if db.database_name() != payload.database {
            return Err("DATABASE_REPLACED: 捕获资料库已切换".into());
        }
        let tx = db.transaction().map_err(|e| e.to_string())?;
        verify_configuration(&tx, &payload.configuration)?;
        let pending = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM replica_capture_batches)",
                [],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(CaptureObservation {
            stamp: replica_commit::token(&tx)?,
            pending,
        })
    })
    .await
    .map_err(|_| "REPLICA_CAPTURE_FAILED: 捕获水位读取中断".to_string())?
}

#[tauri::command]
pub async fn replica_capture_snapshot(
    app: AppHandle,
    window: WebviewWindow,
    payload: CaptureScope,
) -> Result<CaptureSnapshot, String> {
    crate::plugin_transport::window_allowed(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = super::open_active_database(&app)?;
        if db.database_name() != payload.database {
            return Err("DATABASE_REPLACED: 捕获资料库已切换".into());
        }
        let tx = db.transaction().map_err(|e| e.to_string())?;
        verify_configuration(&tx, &payload.configuration)?;
        let pages: i64 = tx
            .pragma_query_value(None, "page_count", |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let size: i64 = tx
            .pragma_query_value(None, "page_size", |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if pages.saturating_mul(size) > MAX_IMAGE as i64 {
            return Err("REPLICA_CAPTURE_CAPACITY: 首次本机规划映像超过预算，原批次保留".into());
        }
        let (stamp, image) = replica_commit::snapshot(&tx)?;
        Ok(CaptureSnapshot {
            stamp,
            image: STANDARD.encode(image),
        })
    })
    .await
    .map_err(|_| "REPLICA_CAPTURE_FAILED: 捕获读取任务中断".to_string())?
}
#[tauri::command]
pub async fn replica_capture_inverse(
    app: AppHandle,
    window: WebviewWindow,
    payload: InverseRequest,
) -> Result<String, String> {
    crate::plugin_transport::window_allowed(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = super::open_active_database(&app)?;
        if db.database_name() != payload.scope.database {
            return Err("DATABASE_REPLACED: 捕获资料库已切换".into());
        }
        let tx = db.transaction().map_err(|e| e.to_string())?;
        inverse(&tx, &payload.receipt, &payload.scope).map(|bytes| STANDARD.encode(bytes))
    })
    .await
    .map_err(|_| "REPLICA_CAPTURE_FAILED: 捕获读取任务中断".to_string())?
}
#[tauri::command]
pub async fn replica_capture_commit(
    app: AppHandle,
    window: WebviewWindow,
    payload: CommitRequest,
) -> Result<Option<String>, String> {
    crate::plugin_transport::window_allowed(&window)?;
    if payload.bytes.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("REPLICA_CAPTURE_CAPACITY: 元数据增量超过预算".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let db = super::open_active_database(&app)?;
        if db.database_name() != payload.scope.database {
            return Err("DATABASE_REPLACED: 捕获资料库已切换".into());
        }
        let bytes = STANDARD.decode(payload.bytes).map_err(|e| e.to_string())?;
        commit(
            &db,
            &payload.scope,
            &payload.expected,
            &bytes,
            &payload.receipts,
        )
    })
    .await
    .map_err(|_| "REPLICA_CAPTURE_FAILED: 捕获提交任务中断，原批次保留".to_string())?
}

#[cfg(test)]
#[path = "capture_exchange_tests.rs"]
mod tests;
