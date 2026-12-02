use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::content_state::ContentDocumentStateResponse;

const MAX_BYTES: usize = 8 * 1024 * 1024;
const ENTRY_SQL: &str =
    include_str!("../../../../../packages/db-schema/src/history-archive/intent-entry.sql");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentIntentReplay {
    id: String,
    hash: String,
    checkpoint: bool,
    state: String,
}

struct Version {
    key: String,
    previous: Option<String>,
    checkpoint: bool,
    metadata: String,
    state: Vec<u8>,
}

pub(super) struct PreparedIntentHistory {
    versions: Vec<Version>,
}

fn fail(message: &str) -> String {
    format!("CONTENT_STATE_CONFLICT: {message}，原意图已保留")
}

pub(super) fn prepare(
    tx: &Transaction<'_>,
    content_id: i64,
    base: Option<&ContentDocumentStateResponse>,
    entries: Option<&[ContentIntentReplay]>,
) -> Result<Option<PreparedIntentHistory>, String> {
    let Some(base) = base else { return Ok(None) };
    let Some(entries) = entries else {
        if base.intents.iter().any(|entry| entry.kind == "snapshot") {
            return Err(fail("正文快照意图缺少可恢复的逐次历史"));
        }
        return Ok(None);
    };
    if entries.len() != base.intents.len() {
        return Err(fail("正文意图历史与待确认水位不对应"));
    }
    let mut previous = format!("base:{}", base.hash);
    let mut versions = vec![Version {
        key: previous.clone(),
        previous: None,
        checkpoint: true,
        metadata: json!({"operationId":format!("baseline:{}",base.hash),"kind":"baseline",
            "time":0,"actorId":"","actorName":""})
        .to_string(),
        state: STANDARD
            .decode(&base.state)
            .map_err(|_| fail("历史起点编码无效"))?,
    }];
    for (entry, intent) in entries.iter().zip(&base.intents) {
        if entry.id != intent.id
            || entry.hash.len() != 64
            || !entry
                .hash
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || entry.state.len() > MAX_BYTES.div_ceil(3) * 4
        {
            return Err(fail("正文意图历史的身份或容量无效"));
        }
        let state = STANDARD
            .decode(&entry.state)
            .map_err(|_| fail("历史增量编码无效"))?;
        if state.is_empty()
            || state.len() > MAX_BYTES
            || (entry.checkpoint && format!("{:x}", Sha256::digest(&state)) != entry.hash)
        {
            return Err(fail("正文意图历史摘要或容量无效"));
        }
        let (key, metadata): (String, String) = tx
            .query_row(
                ENTRY_SQL,
                params![content_id, entry.id, entry.hash],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| fail(&e.to_string()))?;
        versions.push(Version {
            key: key.clone(),
            previous: Some(previous),
            checkpoint: entry.checkpoint,
            metadata,
            state,
        });
        previous = key;
    }
    Ok(Some(PreparedIntentHistory { versions }))
}

pub(super) fn commit(
    tx: &Transaction<'_>,
    content_id: i64,
    value: PreparedIntentHistory,
) -> Result<(), String> {
    let document: String = tx
        .query_row(
            "SELECT document_id FROM content_documents WHERE content_id=?1",
            [content_id],
            |row| row.get(0),
        )
        .map_err(|e| fail(&e.to_string()))?;
    for version in value.versions {
        let existing: Option<(Option<String>, bool, String, Vec<u8>, String)> = tx.query_row(
            "SELECT json_extract(previous_id,'$[1]'),checkpoint,metadata,state,payload_codec FROM content_history_versions WHERE document_id=?1 AND version_key=?2",
            params![document, version.key], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?)))
            .optional().map_err(|e| fail(&e.to_string()))?;
        if let Some((previous, checkpoint, metadata, state, codec)) = existing {
            let old: Value =
                serde_json::from_str(&metadata).map_err(|_| fail("已存历史元数据无效"))?;
            let expected: Value =
                serde_json::from_str(&version.metadata).map_err(|_| fail("意图历史元数据无效"))?;
            if previous != version.previous
                || checkpoint != version.checkpoint
                || crate::history_payload::decode(&codec, &state)? != version.state
                || (version.previous.is_some() && old != expected)
            {
                return Err(fail("同一正文历史身份对应不同记录"));
            }
            continue;
        }
        tx.execute("INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state)
            SELECT json_array(?1,?2),?1,COALESCE(MAX(sequence),-1)+1,?2,CASE WHEN ?3 IS NOT NULL THEN json_array(?1,?3) END,?4,?5,?6 FROM content_history_versions WHERE document_id=?1",
            params![document,version.key,version.previous,version.checkpoint,version.metadata,version.state])
            .map_err(|e| fail(&e.to_string()))?;
    }
    Ok(())
}
