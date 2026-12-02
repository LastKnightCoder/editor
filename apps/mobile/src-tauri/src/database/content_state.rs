use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

const MAX_STATE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentDocumentStateWrite {
    pub title: String,
    pub expected_title: Option<String>,
    pub state: String,
    pub hash: String,
    pub expected_hash: Option<String>,
    pub intent_watermark: Option<String>,
    pub intent_history: Option<Vec<super::content_intent_history::ContentIntentReplay>>,
    pub initial_state: Option<ContentInitialStateWrite>,
    pub cache_receipt: Option<ContentCacheReceipt>,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContentCacheReceipt {
    pub cache_id: String,
    pub cache_revision: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentInitialStateWrite {
    pub id: String,
    pub state: String,
    pub hash: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ContentDocumentIntent {
    pub id: String,
    pub base_hash: String,
    pub kind: String,
    pub payload: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentDocumentStateResponse {
    pub state: String,
    pub hash: String,
    pub projection_revision: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub intents: Vec<ContentDocumentIntent>,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ContentStateReadResponse {
    Checkpoint(ContentDocumentStateResponse),
    Initial {
        initial: ContentDocumentIntent,
        intents: Vec<ContentDocumentIntent>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadContentStatePayload {
    pub content_id: i64,
    pub expected_database_name: String,
    pub expected_generation: String,
    pub expected_source_id: String,
    pub expected_document_id: String,
    pub expected_revision: String,
}

pub(super) struct ContentStateContext<'a> {
    pub generation: Option<&'a str>,
    pub content_id: i64,
    pub source_id: Option<&'a str>,
    pub document_id: Option<&'a str>,
    pub revision: Option<&'a str>,
}

pub(super) struct PreparedContentState {
    bytes: Vec<u8>,
    hash: String,
    content_unchanged: bool,
    projection_unchanged: bool,
    already_committed: bool,
    format_version: i64,
    title: String,
    history: Option<super::content_intent_history::PreparedIntentHistory>,
    cache_receipt: Option<ContentCacheReceipt>,
}

impl PreparedContentState {
    pub(super) fn write_metadata(
        &self,
        tx: &Transaction<'_>,
        context: &ContentStateContext<'_>,
        content: &Value,
        contracts: Option<&Value>,
        now: i64,
    ) -> Result<bool, String> {
        if !self.content_unchanged {
            return Ok(false);
        }
        if !self.projection_unchanged {
            super::content_contracts::write(
                tx,
                context.content_id,
                content,
                contracts,
                context.revision,
                context.document_id,
                context.source_id,
                now,
                Some(self),
            )?;
            tx.execute(
                "UPDATE content_documents SET format_version=?1 WHERE content_id=?2",
                params![self.format_version, context.content_id],
            )
            .map_err(|e| fail(&e.to_string()))?;
        }
        Ok(true)
    }
}

fn fail(message: &str) -> String {
    format!("CONTENT_STATE_CONFLICT: {message}")
}

fn head(conn: &Connection, context: &ContentStateContext<'_>) -> Result<String, String> {
    if context.generation != Some(super::schema::database_generation(conn)?.as_str()) {
        return Err("DATABASE_REPLACED: 正文候选代次已变化".into());
    }
    super::collaboration::assert_content_local(conn, context.content_id)?;
    let row: Option<(String, String, i64)> = conn
        .query_row(
            "SELECT document_id,revision,format_version FROM content_documents WHERE content_id=?1",
            [context.content_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|e| fail(&e.to_string()))?;
    let (document, revision, version) = row.ok_or_else(|| fail("正文不存在"))?;
    let source: Option<String> = conn
        .query_row(
            "SELECT source_id FROM library_identity WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| fail(&e.to_string()))?;
    if context.document_id != Some(document.as_str())
        || context.source_id != source.as_deref()
        || source.is_none()
    {
        return Err(fail("资料库或正文身份已变化"));
    }
    if version != 4 && version != 5 {
        return Err(fail("正文格式不兼容"));
    }
    Ok(revision)
}

pub(super) fn read(
    conn: &Connection,
    content_id: i64,
) -> Result<Option<ContentDocumentStateResponse>, String> {
    let row: Option<(String, String, Vec<u8>)> = conn.query_row(
        "SELECT projection_revision,state_hash,state FROM content_document_states WHERE content_id=?1", [content_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).optional().map_err(|e| fail(&e.to_string()))?;
    if row.is_none()
        && (conn
            .query_row(
                "SELECT state_established FROM content_documents WHERE content_id=?1",
                [content_id],
                |row| row.get::<_, bool>(0),
            )
            .optional()
            .map_err(|e| fail(&e.to_string()))?
            == Some(true))
    {
        return Err(fail("正文原检查点缺失，待处理意图已保留"));
    }
    if row.is_none() {
        super::content_intents::initial(conn, content_id)?;
    }
    row.map(|(projection_revision, hash, bytes)| {
        if bytes.len() > MAX_STATE_BYTES || format!("{:x}", Sha256::digest(&bytes)) != hash {
            return Err(fail("正文检查点摘要或容量不一致"));
        }
        Ok(ContentDocumentStateResponse {
            state: STANDARD.encode(bytes),
            hash,
            projection_revision,
            intents: {
                let mut query = conn.prepare("SELECT intent_id,base_hash,kind,payload FROM content_document_intents WHERE content_id=?1 ORDER BY sequence").map_err(|e| fail(&e.to_string()))?;
                let rows = query.query_map([content_id], |row| Ok(ContentDocumentIntent { id: row.get(0)?, base_hash: row.get(1)?, kind: row.get(2)?, payload: row.get(3)? })).map_err(|e| fail(&e.to_string()))?;
                rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| fail(&e.to_string()))?
            },
        })
    })
    .transpose()
}

pub(super) fn read_response(
    conn: &Connection,
    content_id: i64,
) -> Result<Option<ContentStateReadResponse>, String> {
    if let Some(checkpoint) = read(conn, content_id)? {
        return Ok(Some(ContentStateReadResponse::Checkpoint(checkpoint)));
    }
    Ok(
        super::content_intents::initial(conn, content_id)?.map(|value| {
            ContentStateReadResponse::Initial {
                initial: value.initial,
                intents: value.intents,
            }
        }),
    )
}

pub(super) fn read_current(
    conn: &Connection,
    payload: &ReadContentStatePayload,
) -> Result<Option<ContentStateReadResponse>, String> {
    let context = ContentStateContext {
        generation: Some(&payload.expected_generation),
        content_id: payload.content_id,
        source_id: Some(&payload.expected_source_id),
        document_id: Some(&payload.expected_document_id),
        revision: Some(&payload.expected_revision),
    };
    if head(conn, &context)? != payload.expected_revision {
        return Err(fail("正文修订已变化"));
    }
    read_response(conn, payload.content_id)
}

/// Yjs 完整候选由共用 TypeScript 层校验；原生端口负责预算、来源及原子安装前提。
pub(super) fn prepare(
    tx: &Transaction<'_>,
    context: &ContentStateContext<'_>,
    content: &Value,
    contracts: Option<&Value>,
    value: &ContentDocumentStateWrite,
) -> Result<PreparedContentState, String> {
    if value.state.len() > MAX_STATE_BYTES.div_ceil(3) * 4 {
        return Err(fail("正文检查点超过容量限制"));
    }
    let bytes = STANDARD
        .decode(&value.state)
        .map_err(|_| fail("正文检查点编码无效"))?;
    if bytes.is_empty()
        || bytes.len() > MAX_STATE_BYTES
        || format!("{:x}", Sha256::digest(&bytes)) != value.hash
    {
        return Err(fail("正文检查点摘要或容量不一致"));
    }
    let revision = head(tx, context)?;
    let mut current = read(tx, context.content_id)?;
    let observed_hash = current.as_ref().map(|row| row.hash.clone());
    let initial = if current.is_none() {
        super::content_intents::initial(tx, context.content_id)?
    } else {
        None
    };
    if let Some(root) = &initial {
        let seed = value
            .initial_state
            .as_ref()
            .ok_or_else(|| fail("首次状态缺少原初始化锚"))?;
        if seed.id != root.initial.id || seed.state.len() > MAX_STATE_BYTES.div_ceil(3) * 4 {
            return Err(fail("首次状态的初始化锚或容量不一致"));
        }
        let original = STANDARD
            .decode(&seed.state)
            .map_err(|_| fail("首次状态编码无效"))?;
        if original.is_empty()
            || original.len() > MAX_STATE_BYTES
            || format!("{:x}", Sha256::digest(&original)) != seed.hash
        {
            return Err(fail("首次状态摘要或容量不一致"));
        }
        let projection: Value =
            serde_json::from_str(&root.initial.payload).map_err(|_| fail("初始化锚无效"))?;
        current = Some(ContentDocumentStateResponse {
            state: seed.state.clone(),
            hash: seed.hash.clone(),
            projection_revision: projection["revision"]
                .as_str()
                .ok_or_else(|| fail("初始化锚缺少修订"))?
                .to_owned(),
            intents: root.intents.clone(),
        });
    }
    let intents = current
        .as_ref()
        .map(|row| row.intents.as_slice())
        .unwrap_or(&[]);
    let (body, ids, format_version): (String, String, i64) = tx.query_row(
        "SELECT c.content,d.contract_ids,d.format_version FROM content_snapshots c JOIN content_documents d ON d.content_id=c.id WHERE c.id=?1",
        [context.content_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).map_err(|e| fail(&e.to_string()))?;
    let previous: Value = serde_json::from_str(&body).map_err(|_| fail("原正文损坏"))?;
    let dictionary = super::contract_storage::read(tx, &ids)?;
    let content_unchanged = super::content_projection::equal(&previous, content);
    let projection_unchanged = content_unchanged && contracts == Some(&dictionary);
    if value.title.encode_utf16().count() > 500 {
        return Err(fail("正文标题超过容量限制"));
    }
    let title_projection_unchanged: bool = tx.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM articles WHERE content_id=?1 AND title<>?2 UNION ALL SELECT 1 FROM project_item WHERE content_id=?1 AND title<>?2)",
        params![context.content_id, value.title], |row| row.get(0),
    ).map_err(|e| fail(&e.to_string()))?;
    let already_committed = observed_hash.is_some()
        && projection_unchanged
        && title_projection_unchanged
        && intents.is_empty()
        && current
            .as_ref()
            .is_some_and(|row| row.hash == value.hash && row.projection_revision == revision);
    if !already_committed
        && (intents
            .last()
            .map(|intent| intent.id.as_str())
            .or(initial.as_ref().map(|row| row.initial.id.as_str()))
            != value.intent_watermark.as_deref()
            || intents.iter().any(|intent| {
                !["title", "snapshot"].contains(&intent.kind.as_str())
                    || Some(intent.base_hash.as_str())
                        != initial
                            .as_ref()
                            .map(|row| row.initial.base_hash.as_str())
                            .or(value.expected_hash.as_deref())
            }))
    {
        return Err(fail("正文待处理改名的水位或基线已变化，原输入已保留"));
    }
    if !already_committed
        && (context.revision != Some(revision.as_str())
            || observed_hash.as_deref() != value.expected_hash.as_deref())
    {
        return Err(fail("正文或协同状态已变化，原输入已保留"));
    }
    if !already_committed
        && super::query::find_content_title(tx, context.content_id)? != value.expected_title
    {
        return Err(fail("正文标题已变化，原输入已保留"));
    }
    if initial.is_some() && value.intent_history.is_none() {
        return Err(fail("首次状态缺少逐次意图历史"));
    }
    let history = if already_committed {
        None
    } else {
        super::content_intent_history::prepare(
            tx,
            context.content_id,
            current.as_ref(),
            value.intent_history.as_deref(),
        )?
    };
    if let Some(receipt) = &value.cache_receipt {
        let expected = match (context.source_id, context.document_id, context.generation) {
            (Some(source), Some(document), Some(generation)) => {
                format!("local:{source}:{document}:{generation}")
            }
            _ => return Err(fail("缓存前缀缺少正文上下文")),
        };
        let parts = receipt.cache_revision.split(':').collect::<Vec<_>>();
        if receipt.cache_id != expected
            || parts.len() != 3
            || parts[..2].iter().any(|part| {
                part.len() != 64
                    || !part
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            })
            || parts[2]
                .parse::<i64>()
                .ok()
                .is_none_or(|sequence| sequence < 0)
        {
            return Err(fail("缓存前缀身份或修订无效"));
        }
    }
    Ok(PreparedContentState {
        bytes,
        hash: value.hash.clone(),
        projection_unchanged,
        already_committed,
        content_unchanged,
        format_version,
        title: value.title.clone(),
        history,
        cache_receipt: value.cache_receipt.clone(),
    })
}

pub(super) fn commit(
    tx: &Transaction<'_>,
    content_id: i64,
    value: PreparedContentState,
) -> Result<(), String> {
    if value.already_committed {
        record_cache_receipt(tx, content_id, &value.hash, value.cache_receipt.as_ref())?;
        return Ok(());
    }
    if let Some(history) = value.history {
        super::content_intent_history::commit(tx, content_id, history)?;
    }
    let now = super::common::now_millis();
    for (table, entity) in [("articles", "article"), ("project_item", "project-item")] {
        let mut statement = tx
            .prepare(&format!(
                "SELECT id FROM {table} WHERE content_id=?1 AND title<>?2"
            ))
            .map_err(|e| fail(&e.to_string()))?;
        let ids = statement
            .query_map(params![content_id, value.title], |row| row.get::<_, i64>(0))
            .map_err(|e| fail(&e.to_string()))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| fail(&e.to_string()))?;
        for id in ids {
            tx.execute(
                &format!("UPDATE {table} SET title=?1,update_time=?2 WHERE id=?3"),
                params![value.title, now, id],
            )
            .map_err(|e| fail(&e.to_string()))?;
            super::common::write_operation(tx, entity, "update", id, now)?;
        }
    }
    // 本事务已验证原水位；这里只确认自身标题投影触发的意图。
    tx.execute(
        "DELETE FROM content_document_intents WHERE content_id=?1",
        [content_id],
    )
    .map_err(|e| fail(&e.to_string()))?;
    let revision: String = tx
        .query_row(
            "SELECT revision FROM content_documents WHERE content_id=?1",
            [content_id],
            |row| row.get(0),
        )
        .map_err(|e| fail(&e.to_string()))?;
    tx.execute("INSERT INTO content_document_states(content_id,projection_revision,state_hash,state) VALUES(?1,?2,?3,?4) ON CONFLICT(content_id) DO UPDATE SET projection_revision=excluded.projection_revision,state_hash=excluded.state_hash,state=excluded.state", params![content_id, revision, value.hash, value.bytes]).map_err(|e| fail(&e.to_string()))?;
    record_cache_receipt(tx, content_id, &value.hash, value.cache_receipt.as_ref())?;
    Ok(())
}

fn record_cache_receipt(
    tx: &Transaction<'_>,
    content_id: i64,
    hash: &str,
    receipt: Option<&ContentCacheReceipt>,
) -> Result<(), String> {
    if let Some(receipt) = receipt {
        tx.execute("INSERT INTO content_document_cache_receipts(content_id,cache_id,cache_revision,state_hash) VALUES(?1,?2,?3,?4) ON CONFLICT(content_id,cache_id) DO UPDATE SET cache_revision=excluded.cache_revision,state_hash=excluded.state_hash WHERE cache_revision<>excluded.cache_revision OR state_hash<>excluded.state_hash",params![content_id,receipt.cache_id,receipt.cache_revision,hash]).map_err(|e|fail(&e.to_string()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        db.execute_batch("INSERT INTO library_identity VALUES(1,'source','library-base',NULL,1);
            INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(7,1,2,'[]',0,1);
            INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(7,'document',4,'[]','initial');").unwrap();
        db
    }

    fn payload(
        db: &Connection,
        bytes: &[u8],
        previous: Option<&str>,
    ) -> super::super::UpdateContentPayload {
        serde_json::from_value(json!({
            "contentId":7,"content":[],"count":0,"contracts":{},
            "expectedDatabaseName":"library","expectedGeneration":super::super::schema::database_generation(db).unwrap(),
            "expectedSourceId":"source","expectedDocumentId":"document","expectedRevision":"initial",
            "documentState":{"title":"","state":STANDARD.encode(bytes),"hash":format!("{:x}",Sha256::digest(bytes)),"expectedHash":previous}
        })).unwrap()
    }

    fn edit(payload: &mut super::super::UpdateContentPayload) {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/fixtures/content-storage-roundtrip-v1.json"
        ))
        .unwrap();
        let mut node = fixture["desktopInitial"][0].clone();
        node["children"] = json!([{"type":"formatted","text":"实际原生写入"}]);
        payload.content = json!([node]);
        payload.contracts = Some(fixture["contracts"].clone());
        payload.count = 6;
    }

    fn write(
        db: &mut Connection,
        value: &super::super::UpdateContentPayload,
    ) -> Result<(), String> {
        super::super::update_content_snapshot(db, value, "library")
    }

    fn with_receipt(
        db: &Connection,
        value: &mut super::super::UpdateContentPayload,
        sequence: i64,
    ) {
        value.document_state.as_mut().unwrap().cache_receipt = Some(ContentCacheReceipt {
            cache_id: format!(
                "local:source:document:{}",
                super::super::schema::database_generation(db).unwrap()
            ),
            cache_revision: format!("{}:{}:{sequence}", "a".repeat(64), "b".repeat(64)),
        });
    }

    fn confirmation(db: &Connection) -> super::super::ContentCacheConfirmation {
        let detail = super::super::query::query_content_detail(db, 7).unwrap();
        let receipt: (String,String) = db.query_row("SELECT cache_id,cache_revision FROM content_document_cache_receipts WHERE content_id=7", [], |row|Ok((row.get(0)?,row.get(1)?))).unwrap();
        super::super::ContentCacheConfirmation {
            expected_database_name: "library".into(),
            expected_generation: super::super::schema::database_generation(db).unwrap(),
            content_id: 7,
            expected_created_at: 1,
            expected_source_id: "source".into(),
            expected_document_id: "document".into(),
            expected_revision: detail.revision.unwrap(),
            expected_state_hash: detail.state_hash.unwrap(),
            cache_id: receipt.0,
            cache_revision: receipt.1,
        }
    }

    #[test]
    fn cache_prefix_receipt_commits_with_state_and_idempotent_retry_has_no_extra_activity() {
        let mut db = database();
        let mut request = payload(&db, b"checkpoint-with-cache", None);
        with_receipt(&db, &mut request, 1);
        write(&mut db, &request).unwrap();
        let proof = confirmation(&db);
        assert!(super::super::content_preparation::receipt_matches(&db, &proof).unwrap());
        let operations: i64 = db
            .query_row("SELECT COUNT(*) FROM operation", [], |row| row.get(0))
            .unwrap();
        with_receipt(&db, &mut request, 2);
        write(&mut db, &request).unwrap();
        assert!(!super::super::content_preparation::receipt_matches(&db, &proof).unwrap());
        let mut proof = confirmation(&db);
        assert!(super::super::content_preparation::receipt_matches(&db, &proof).unwrap());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            operations
        );
        proof.expected_created_at = 2;
        assert!(!super::super::content_preparation::receipt_matches(&db, &proof).unwrap());
        proof.expected_created_at = 1;
        db.execute(
            "UPDATE content_document_states SET state=X'FF' WHERE content_id=7",
            [],
        )
        .unwrap();
        assert!(
            super::super::content_preparation::receipt_matches(&db, &proof)
                .unwrap_err()
                .contains("摘要")
        );
    }

    #[test]
    fn invalid_cache_prefix_never_installs_checkpoint_or_receipt() {
        for invalid in ["scope", "revision"] {
            let mut db = database();
            let mut request = payload(&db, b"rejected", None);
            with_receipt(&db, &mut request, 1);
            let receipt = request
                .document_state
                .as_mut()
                .unwrap()
                .cache_receipt
                .as_mut()
                .unwrap();
            if invalid == "scope" {
                receipt.cache_id = "local:other:document:old".into();
            } else {
                receipt.cache_revision = format!("{}:{}:-1", "a".repeat(64), "b".repeat(64));
            }
            assert!(write(&mut db, &request).unwrap_err().contains("缓存前缀"));
            assert!(read(&db, 7).unwrap().is_none());
            assert_eq!(
                db.query_row(
                    "SELECT COUNT(*) FROM content_document_cache_receipts",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
        }
    }

    #[test]
    fn failed_cache_receipt_rolls_back_projection_and_checkpoint() {
        let mut db = database();
        let seed = payload(&db, b"original-checkpoint", None);
        write(&mut db, &seed).unwrap();
        let original = super::super::query::query_content_detail(&db, 7).unwrap();
        db.execute_batch("CREATE TRIGGER reject_cache_receipt BEFORE INSERT ON content_document_cache_receipts BEGIN SELECT RAISE(ABORT,'cache-receipt-failure'); END;").unwrap();
        let mut request = payload(&db, b"new-checkpoint", original.state_hash.as_deref());
        with_receipt(&db, &mut request, 1);
        edit(&mut request);
        assert!(write(&mut db, &request)
            .unwrap_err()
            .contains("cache-receipt-failure"));
        let after = super::super::query::query_content_detail(&db, 7).unwrap();
        assert_eq!(after.content, original.content);
        assert_eq!(after.revision, original.revision);
        assert_eq!(after.state_hash, original.state_hash);
        for table in [
            "content_document_intents",
            "content_history_versions",
            "content_document_cache_receipts",
            "operation",
        ] {
            assert_eq!(
                db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
        db.execute_batch("DROP TRIGGER reject_cache_receipt")
            .unwrap();
        write(&mut db, &request).unwrap();
        assert!(
            super::super::content_preparation::receipt_matches(&db, &confirmation(&db)).unwrap()
        );
    }

    #[test]
    #[ignore = "原生双库确认协议压力使用隔离文件；Yjs 候选由前端专项另行验证"]
    fn cache_prefix_persistent_failure_stress() {
        use crate::collaboration::{cache_revision, local_preparation::confirm_cache};
        let parent = std::path::PathBuf::from(
            std::env::var("TAU_CACHE_PREFIX_STRESS_DIR").expect("需要隔离输出目录"),
        );
        let directory = parent.join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&directory).unwrap();
        let main_path = directory.join("main.db");
        let cache_path = directory.join("cache.db");
        assert!(!main_path.exists() && !cache_path.exists());
        database()
            .execute("VACUUM INTO ?1", [main_path.to_str().unwrap()])
            .unwrap();
        let open_main = || {
            let db = Connection::open(&main_path).unwrap();
            db.pragma_update(None, "journal_mode", "WAL").unwrap();
            db.pragma_update(None, "synchronous", "FULL").unwrap();
            db.pragma_update(None, "foreign_keys", true).unwrap();
            db
        };
        let open_cache = || {
            let db = Connection::open(&cache_path).unwrap();
            db.pragma_update(None, "journal_mode", "WAL").unwrap();
            db.pragma_update(None, "synchronous", "FULL").unwrap();
            db.execute_batch(include_str!(
                "../../../../../packages/db-schema/schema/collaboration.sql"
            ))
            .unwrap();
            db
        };
        let mut main = open_main();
        let mut cache = open_cache();
        let generation = super::super::schema::database_generation(&main).unwrap();
        let id = format!("local:source:document:{generation}");
        let metadata = json!({"id":id,"mode":"local","pending":true,"baselineId":"base","epoch":0,
            "resourcePaths":{"asset":"retained"},"source":{"databaseName":"library","librarySourceId":"source",
                "contentDocumentId":"document","contentId":7,"contentCreatedAt":1,"generation":generation}});
        cache
            .execute(
                "INSERT INTO sessions VALUES(?1,?2,?3,?4)",
                params![
                    id,
                    metadata.to_string(),
                    b"snapshot",
                    format!("{:x}", Sha256::digest(b"snapshot"))
                ],
            )
            .unwrap();
        cache
            .execute(
                "INSERT INTO resources VALUES('asset',?1,'retained','mime','retained',0)",
                [&id],
            )
            .unwrap();
        let mut failed = 0;
        let mut late = 0;
        let mut restarts = 0;
        let mut candidate = b"snapshot".to_vec();
        for sequence in 1..=320 {
            let update = format!("update-{sequence:04}");
            candidate.extend_from_slice(update.as_bytes());
            cache.execute("UPDATE sessions SET metadata=json_set(metadata,'$.pending',json('true')) WHERE id=?1",[&id]).unwrap();
            cache
                .execute(
                    "INSERT INTO updates(document_id,state,hash) VALUES(?1,?2,?3)",
                    params![
                        id,
                        update.as_bytes(),
                        format!("{:x}", Sha256::digest(update.as_bytes()))
                    ],
                )
                .unwrap();
            let old_hash = read(&main, 7).unwrap().map(|state| state.hash);
            let mut request = payload(&main, &candidate, old_hash.as_deref());
            request.document_state.as_mut().unwrap().cache_receipt = Some(ContentCacheReceipt {
                cache_id: id.clone(),
                cache_revision: cache_revision(&cache, &id).unwrap(),
            });
            if sequence % 17 == 0 {
                main.execute_batch("CREATE TRIGGER fail_prefix_stress BEFORE INSERT ON content_document_cache_receipts BEGIN SELECT RAISE(ABORT,'prefix-stress-fault'); END;").unwrap();
                assert!(write(&mut main, &request)
                    .unwrap_err()
                    .contains("prefix-stress-fault"));
                assert_eq!(read(&main, 7).unwrap().map(|state| state.hash), old_hash);
                main.execute_batch("DROP TRIGGER fail_prefix_stress")
                    .unwrap();
                failed += 1;
            }
            write(&mut main, &request).unwrap();
            let proof = confirmation(&main);
            if sequence % 11 == 0 {
                let bytes = format!("late-{sequence}");
                candidate.extend_from_slice(bytes.as_bytes());
                cache
                    .execute(
                        "INSERT INTO updates(document_id,state,hash) VALUES(?1,?2,?3)",
                        params![
                            id,
                            bytes.as_bytes(),
                            format!("{:x}", Sha256::digest(bytes.as_bytes()))
                        ],
                    )
                    .unwrap();
                assert!(!confirm_cache(&mut cache, &proof).unwrap());
                late += 1;
            } else {
                // 主库提交后退出，缓存确认只能依据重开后的持久凭据。
                drop(main);
                drop(cache);
                main = open_main();
                cache = open_cache();
                restarts += 1;
                assert!(super::super::content_preparation::receipt_matches(&main, &proof).unwrap());
                assert!(confirm_cache(&mut cache, &proof).unwrap());
            }
            let current = read(&main, 7).unwrap().unwrap();
            assert_eq!(
                STANDARD.decode(current.state).unwrap(),
                STANDARD
                    .decode(&request.document_state.as_ref().unwrap().state)
                    .unwrap()
            );
            assert_eq!(
                cache
                    .query_row("SELECT path FROM resources", [], |row| row
                        .get::<_, String>(0))
                    .unwrap(),
                "retained"
            );
            assert_eq!(
                cache
                    .query_row("SELECT state FROM sessions", [], |row| row
                        .get::<_, Vec<u8>>(0))
                    .unwrap(),
                b"snapshot"
            );
        }
        assert_eq!(
            cache
                .query_row("SELECT COUNT(*) FROM updates", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            320 + late
        );
        assert_eq!(
            main.pragma_query_value(None, "integrity_check", |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert_eq!(
            cache
                .pragma_query_value(None, "integrity_check", |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        let summary = json!({"rounds":320,"precommitFailures":failed,"lateUpdates":late,"reopenedPairs":restarts,
            "snapshotAndResourcesPreserved":true,"scope":"real SQLite checkpoint/receipt/cache protocol; opaque native state, no Yjs or phone acceptance","fullObjectiveComplete":false});
        std::fs::write(
            directory.join("summary.json"),
            serde_json::to_vec_pretty(&summary).unwrap(),
        )
        .unwrap();
        println!("CACHE_PREFIX_STRESS_OK {} {}", directory.display(), summary);
    }

    #[test]
    fn consecutive_raw_snapshots_keep_each_before_and_after_until_conversion() {
        let mut db = database();
        let seed = payload(&db, b"original-checkpoint", None);
        write(&mut db, &seed).unwrap();
        let hash = read(&db, 7).unwrap().unwrap().hash;
        let mut raw = payload(&db, b"unused", Some(&hash));
        raw.document_state = None;
        edit(&mut raw);
        write(&mut db, &raw).unwrap();
        let first = super::super::query::query_content_detail(&db, 7).unwrap();
        raw.expected_revision = first.revision.clone();
        raw.content[0]["children"][0]["text"] = json!("第二次后台写入");
        write(&mut db, &raw).unwrap();
        let pending = read(&db, 7).unwrap().unwrap();
        assert_eq!(pending.hash, hash);
        assert_eq!(pending.intents.len(), 2);
        assert!(pending
            .intents
            .iter()
            .all(|intent| intent.kind == "snapshot" && intent.base_hash == hash));
        let first_intent: Value = serde_json::from_str(&pending.intents[0].payload).unwrap();
        let second_intent: Value = serde_json::from_str(&pending.intents[1].payload).unwrap();
        assert_eq!(first_intent["before"]["content"], json!([]));
        assert_eq!(first_intent["after"]["content"], first.content);
        assert_eq!(second_intent["before"]["content"], first.content);
        assert_eq!(second_intent["after"]["content"], raw.content);
        assert_eq!(
            second_intent["before"]["revision"],
            first_intent["after"]["revision"]
        );

        let detail = super::super::query::query_content_detail(&db, 7).unwrap();
        let mut converted = payload(&db, b"converted", Some(&hash));
        converted.content = raw.content.clone();
        converted.contracts = raw.contracts.clone();
        converted.expected_revision = detail.revision;
        let state = converted.document_state.as_mut().unwrap();
        state.intent_watermark = pending.intents.last().map(|intent| intent.id.clone());
        assert!(write(&mut db, &converted).unwrap_err().contains("逐次历史"));
        assert_eq!(read(&db, 7).unwrap().unwrap().intents.len(), 2);
        converted.document_state.as_mut().unwrap().intent_history = Some(
            pending
                .intents
                .iter()
                .enumerate()
                .map(|(index, intent)| {
                    let bytes = format!("history-version-{index}").into_bytes();
                    serde_json::from_value(json!({"id":intent.id,"checkpoint":true,
                    "state":STANDARD.encode(&bytes),"hash":format!("{:x}",Sha256::digest(&bytes))}))
                    .unwrap()
                })
                .collect(),
        );
        db.execute_batch(
            "CREATE TRIGGER reject_second_intent_history BEFORE INSERT ON content_history_versions
          WHEN NEW.sequence=2 BEGIN SELECT RAISE(ABORT,'intent-history-failure'); END;",
        )
        .unwrap();
        assert!(write(&mut db, &converted)
            .unwrap_err()
            .contains("intent-history-failure"));
        assert_eq!(read(&db, 7).unwrap().unwrap().hash, hash);
        assert_eq!(read(&db, 7).unwrap().unwrap().intents.len(), 2);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_history_versions", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER reject_second_intent_history")
            .unwrap();
        with_receipt(&db, &mut converted, 1);
        db.execute_batch("CREATE TRIGGER reject_intent_cache_receipt BEFORE INSERT ON content_document_cache_receipts BEGIN SELECT RAISE(ABORT,'intent-cache-receipt-failure'); END;").unwrap();
        assert!(write(&mut db, &converted)
            .unwrap_err()
            .contains("intent-cache-receipt-failure"));
        assert_eq!(read(&db, 7).unwrap().unwrap().hash, hash);
        assert_eq!(read(&db, 7).unwrap().unwrap().intents.len(), 2);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_history_versions", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT COUNT(*) FROM content_document_cache_receipts",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER reject_intent_cache_receipt")
            .unwrap();
        write(&mut db, &converted).unwrap();
        write(&mut db, &converted).unwrap();
        assert!(read(&db, 7).unwrap().unwrap().intents.is_empty());
        let mut statement = db.prepare("SELECT state FROM content_history_versions WHERE json_extract(metadata,'$.kind')='edit' ORDER BY sequence").unwrap();
        let versions = statement
            .query_map([], |row| row.get::<_, Vec<u8>>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            versions,
            vec![b"history-version-0".to_vec(), b"history-version-1".to_vec()]
        );
    }

    #[test]
    fn lost_cold_write_receipt_retries_without_new_time_activity_intent_or_capture_batch() {
        let mut db = database();
        let seed = payload(&db, b"original-checkpoint", None);
        write(&mut db, &seed).unwrap();
        let hash = read(&db, 7).unwrap().unwrap().hash;
        let mut raw = payload(&db, b"unused", Some(&hash));
        raw.document_state = None;
        edit(&mut raw);
        let configuration = super::super::capture::CaptureConfiguration {
            source_id: "source".into(),
            generation: super::super::schema::database_generation(&db).unwrap(),
            epoch: "epoch".into(),
            actor: "native".into(),
            profile_hash: "a".repeat(64),
            tables: vec!["contents".into()],
        };
        super::super::capture::configure(&mut db, &configuration).unwrap();
        write(&mut db, &raw).unwrap();
        let observed = super::super::query::query_content_detail(&db, 7).unwrap();
        let counts=db.query_row("SELECT (SELECT count(*) FROM operation),(SELECT count(*) FROM content_document_intents),(SELECT count(*) FROM replica_capture_batches)",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?))).unwrap();
        write(&mut db, &raw).unwrap();
        let after = super::super::query::query_content_detail(&db, 7).unwrap();
        assert_eq!(observed.update_time, after.update_time);
        assert_eq!(observed.revision, after.revision);
        assert_eq!(db.query_row("SELECT (SELECT count(*) FROM operation),(SELECT count(*) FROM content_document_intents),(SELECT count(*) FROM replica_capture_batches)",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?))).unwrap(),counts);
    }

    #[test]
    fn unattended_first_writes_keep_one_original_anchor_and_atomic_history() {
        let mut db = database();
        let mut raw = payload(&db, b"unused", None);
        raw.document_state = None;
        edit(&mut raw);
        write(&mut db, &raw).unwrap();
        let first = super::super::query::query_content_detail(&db, 7).unwrap();
        raw.expected_revision = first.revision;
        raw.content[0]["children"][0]["text"] = json!("第二笔尚未初始化的正文");
        write(&mut db, &raw).unwrap();
        db.execute_batch("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'首个持有者',1,1,7);
            UPDATE articles SET title='随后改名',update_time=9 WHERE id=1;").unwrap();
        assert!(read(&db, 7).unwrap().is_none());
        let root = super::super::content_intents::initial(&db, 7)
            .unwrap()
            .unwrap();
        let projection: Value = serde_json::from_str(&root.initial.payload).unwrap();
        assert_eq!(projection["content"], json!([]));
        assert_eq!(projection["revision"], "initial");
        assert!(projection["title"].is_null());
        assert_eq!(
            root.intents
                .iter()
                .map(|intent| intent.kind.as_str())
                .collect::<Vec<_>>(),
            vec!["snapshot", "snapshot", "title", "title"]
        );
        let original = root.initial.payload.clone();
        let detail = super::super::query::query_content_detail(&db, 7).unwrap();
        let mut converted = payload(&db, b"converted", None);
        converted.content = raw.content.clone();
        converted.contracts = raw.contracts.clone();
        converted.expected_revision = detail.revision;
        let state = converted.document_state.as_mut().unwrap();
        state.title = "随后改名".into();
        state.expected_title = Some("随后改名".into());
        state.intent_watermark = root.intents.last().map(|intent| intent.id.clone());
        assert!(write(&mut db, &converted).is_err());
        let state = converted.document_state.as_mut().unwrap();
        state.initial_state = Some(ContentInitialStateWrite {
            id: root.initial.id.clone(),
            state: STANDARD.encode(b"initial-validated"),
            hash: format!("{:x}", Sha256::digest(b"initial-validated")),
        });
        state.intent_history=Some(root.intents.iter().enumerate().map(|(index,intent)|{
            let bytes=format!("converted-step-{index}").into_bytes();
            serde_json::from_value(json!({"id":intent.id,"hash":format!("{:x}",Sha256::digest(&bytes)),"checkpoint":true,"state":STANDARD.encode(bytes)})).unwrap()
        }).collect());
        db.execute_batch("CREATE TRIGGER fail_initial_install BEFORE INSERT ON content_document_states BEGIN SELECT RAISE(ABORT,'initial-install-failure'); END;").unwrap();
        assert!(write(&mut db, &converted)
            .unwrap_err()
            .contains("initial-install-failure"));
        assert_eq!(
            super::super::content_intents::initial(&db, 7)
                .unwrap()
                .unwrap()
                .initial
                .payload,
            original
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_history_versions", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER fail_initial_install")
            .unwrap();
        write(&mut db, &converted).unwrap();
        write(&mut db, &converted).unwrap();
        assert!(read(&db, 7).unwrap().unwrap().intents.is_empty());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_history_versions", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            5
        );
    }

    #[test]
    fn scalar_rename_preserves_intent_and_refuses_stale_checkpoint() {
        let mut db = database();
        let first = payload(&db, b"first", None);
        write(&mut db, &first).unwrap();
        db.execute_batch(
            "INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7);
            BEGIN; UPDATE articles SET title='回滚改名'; ROLLBACK;",
        )
        .unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_document_intents", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        db.execute_batch("UPDATE articles SET title='原生改名';")
            .unwrap();
        let intent: (String, String, String) = db
            .query_row(
                "SELECT intent_id,base_hash,payload FROM content_document_intents",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(intent.0.len(), 32);
        assert_eq!(intent.1, first.document_state.as_ref().unwrap().hash);
        assert_eq!(
            serde_json::from_str::<Value>(&intent.2).unwrap(),
            json!({"before":"","after":"原生改名","time":1})
        );
        assert!(write(&mut db, &first).unwrap_err().contains("待处理改名"));
        assert_eq!(read(&db, 7).unwrap().unwrap().hash, intent.1);
        let detail = super::super::query::query_content_detail(&db, 7).unwrap();
        assert_eq!(detail.document_title.as_deref(), Some("原生改名"));
        assert_eq!(detail.state_intent.as_deref(), Some(intent.0.as_str()));
        let mut resolved = payload(&db, b"resolved", Some(&intent.1));
        let value = resolved.document_state.as_mut().unwrap();
        value.title = "原生改名".into();
        value.expected_title = Some("原生改名".into());
        value.intent_watermark = Some(intent.0);
        write(&mut db, &resolved).unwrap();
        write(&mut db, &resolved).unwrap();
        assert!(read(&db, 7).unwrap().unwrap().intents.is_empty());
        assert!(super::super::query::query_content_detail(&db, 7)
            .unwrap()
            .state_intent
            .is_none());
    }

    #[test]
    fn appended_title_intent_invalidates_candidate_and_missing_checkpoint_preserves_queue() {
        let mut db = database();
        let first = payload(&db, b"first", None);
        write(&mut db, &first).unwrap();
        db.execute_batch("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'',1,1,7); UPDATE articles SET title='先改名';").unwrap();
        let before = read(&db, 7).unwrap().unwrap();
        let mut resolved = payload(&db, b"resolved", Some(&before.hash));
        let value = resolved.document_state.as_mut().unwrap();
        value.title = "后改名".into();
        value.expected_title = Some("后改名".into());
        value.intent_watermark = Some(before.intents.last().unwrap().id.clone());
        db.execute_batch("UPDATE articles SET title='后改名'")
            .unwrap();
        assert!(write(&mut db, &resolved)
            .unwrap_err()
            .contains("水位或基线"));
        assert_eq!(read(&db, 7).unwrap().unwrap().hash, before.hash);
        db.execute_batch("DELETE FROM content_document_states WHERE content_id=7")
            .unwrap();
        assert!(read(&db, 7).unwrap_err().contains("原检查点缺失"));
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_document_intents", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            2
        );
    }

    #[test]
    fn state_and_all_title_projections_are_atomic_and_retryable() {
        let mut db = database();
        db.execute_batch("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'旧标题',1,1,7);
            INSERT INTO project_item(id,title,content_id,create_time,update_time) VALUES(2,'旧标题',7,1,1);").unwrap();
        let mut first = payload(&db, b"first", None);
        let state = first.document_state.as_mut().unwrap();
        state.title = "旧标题".into();
        state.expected_title = Some("旧标题".into());
        write(&mut db, &first).unwrap();
        let hash = read(&db, 7).unwrap().unwrap().hash;
        let mut next = payload(&db, b"renamed", Some(&hash));
        let state = next.document_state.as_mut().unwrap();
        state.title = "新标题".into();
        state.expected_title = Some("旧标题".into());
        db.execute_batch("CREATE TRIGGER reject_title_checkpoint BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'title-checkpoint-failure'); END;").unwrap();
        assert!(write(&mut db, &next)
            .unwrap_err()
            .contains("title-checkpoint-failure"));
        for table in ["articles", "project_item"] {
            assert_eq!(
                db.query_row(&format!("SELECT title FROM {table}"), [], |row| row
                    .get::<_, String>(0))
                    .unwrap(),
                "旧标题"
            );
        }
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_document_intents", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER reject_title_checkpoint;")
            .unwrap();
        write(&mut db, &next).unwrap();
        for table in ["articles", "project_item"] {
            assert_eq!(
                db.query_row(&format!("SELECT title FROM {table}"), [], |row| row
                    .get::<_, String>(0))
                    .unwrap(),
                "新标题"
            );
        }
        let operations = db
            .query_row("SELECT COUNT(*) FROM operation", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap();
        assert_eq!(operations, 2);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_document_intents", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        write(&mut db, &next).unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            operations
        );
        assert_eq!(
            super::super::query::query_content_detail(&db, 7)
                .unwrap()
                .document_title
                .as_deref(),
            Some("新标题")
        );
    }

    #[test]
    fn unobserved_persisted_title_prevents_first_checkpoint_installation() {
        let mut db = database();
        db.execute_batch("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'已有标题',1,1,7)").unwrap();
        let first = payload(&db, b"first", None);
        assert!(write(&mut db, &first).unwrap_err().contains("标题已变化"));
        assert!(read(&db, 7).unwrap().is_none());
        assert_eq!(
            super::super::query::find_content_title(&db, 7)
                .unwrap()
                .as_deref(),
            Some("已有标题")
        );
    }

    #[test]
    fn state_only_commit_preserves_projection_time_and_activity() {
        let mut db = database();
        let value = payload(&db, b"opaque-candidate-from-validator", None);
        write(&mut db, &value).unwrap();
        let state = read(&db, 7).unwrap().unwrap();
        assert_eq!(state.hash, value.document_state.as_ref().unwrap().hash);
        assert_eq!(state.projection_revision, "initial");
        assert_eq!(
            db.query_row("SELECT update_time FROM contents WHERE id=7", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        let detail = super::super::query::query_content_detail(&db, 7).unwrap();
        assert_eq!(detail.state_hash.as_deref(), Some(state.hash.as_str()));
    }

    #[test]
    fn adding_contracts_preserves_block_layout_time_and_activity() {
        let mut db = database();
        db.execute_batch(
            "UPDATE contents SET content=NULL WHERE id=7;
            UPDATE content_documents SET format_version=5 WHERE content_id=7;
            INSERT INTO content_document_block_counts VALUES(7,'existing-rules');",
        )
        .unwrap();
        let first = payload(&db, b"before-contracts", None);
        write(&mut db, &first).unwrap();
        let hash = read(&db, 7).unwrap().unwrap().hash;
        let mut next = payload(&db, b"after-contracts", Some(&hash));
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/db-schema/fixtures/content-storage-roundtrip-v1.json"
        ))
        .unwrap();
        next.contracts = Some(fixture["contracts"].clone());
        db.execute_batch("CREATE TRIGGER reject_contract_state BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'contract-state-failure'); END;").unwrap();
        assert!(write(&mut db, &next)
            .unwrap_err()
            .contains("contract-state-failure"));
        assert_eq!(read(&db, 7).unwrap().unwrap().hash, hash);
        assert_eq!(
            db.query_row(
                "SELECT COUNT(*) FROM content_contract_definitions",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER reject_contract_state")
            .unwrap();
        write(&mut db, &next).unwrap();
        let row: (Option<String>, i64, i64) = db.query_row("SELECT c.content,c.update_time,d.format_version FROM contents c JOIN content_documents d ON d.content_id=c.id WHERE c.id=7", [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
        assert_eq!(row, (None, 2, 5));
        assert_eq!(
            db.query_row(
                "SELECT rules FROM content_document_block_counts WHERE content_id=7",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "existing-rules"
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn body_and_state_commit_together_and_lost_receipt_retry_is_idempotent() {
        let mut db = database();
        let mut value = payload(&db, b"next-validated-candidate", None);
        edit(&mut value);
        write(&mut db, &value).unwrap();
        let detail = super::super::query::query_content_detail(&db, 7).unwrap();
        let operations: i64 = db
            .query_row("SELECT COUNT(*) FROM operation", [], |row| row.get(0))
            .unwrap();
        assert_eq!(detail.content, value.content);
        let state = read(&db, 7).unwrap().unwrap();
        assert_eq!(
            Some(state.projection_revision.as_str()),
            detail.revision.as_deref()
        );
        write(&mut db, &value).unwrap();
        assert_eq!(
            serde_json::to_value(super::super::query::query_content_detail(&db, 7).unwrap())
                .unwrap(),
            serde_json::to_value(detail).unwrap()
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            operations
        );
    }

    #[test]
    fn unchanged_visible_revision_does_not_allow_overwriting_newer_state() {
        let mut db = database();
        let first = payload(&db, b"first", None);
        write(&mut db, &first).unwrap();
        let hash = read(&db, 7).unwrap().unwrap().hash;
        let next = payload(&db, b"newer-hidden-or-title-update", Some(&hash));
        let late = payload(&db, b"late-candidate", Some(&hash));
        write(&mut db, &next).unwrap();
        assert!(write(&mut db, &late)
            .unwrap_err()
            .contains("CONTENT_STATE_CONFLICT"));
        assert_eq!(
            read(&db, 7).unwrap().unwrap().hash,
            next.document_state.unwrap().hash
        );
    }

    #[test]
    fn missing_established_checkpoint_cannot_be_reseeded_without_pending_intents() {
        let mut db = database();
        let first = payload(&db, b"established-state", None);
        write(&mut db, &first).unwrap();
        db.execute_batch("INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'原标题',1,1,7)").unwrap();
        db.execute_batch("DELETE FROM content_document_states")
            .unwrap();
        assert!(read(&db, 7).is_err());
        assert!(db
            .execute("UPDATE articles SET title='不能覆盖原标题' WHERE id=1", [])
            .is_err());
        assert_eq!(
            db.query_row("SELECT title FROM articles WHERE id=1", [], |row| row
                .get::<_, String>(0))
                .unwrap(),
            "原标题"
        );
        let replacement = payload(&db, b"unrelated-new-baseline", None);
        assert!(write(&mut db, &replacement).is_err());
        let mut raw = payload(&db, b"unused", None);
        raw.document_state = None;
        edit(&mut raw);
        assert!(write(&mut db, &raw).is_err());
        db.execute_batch("DROP TRIGGER content_initial_intent; UPDATE content_documents SET state_established=0 WHERE content_id=7;
            INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload)
              VALUES('00000000000000000000000000000001',7,'missing-old-state','title','{\"before\":\"原标题\",\"after\":\"旧修改\"}');").unwrap();
        assert!(read(&db, 7).is_err());
        assert!(write(&mut db, &raw).is_err());
        assert!(db
            .execute("UPDATE articles SET title='不能抹去旧修改' WHERE id=1", [])
            .is_err());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM content_document_states", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn failed_first_state_witness_rolls_back_state_and_business_write() {
        let mut db = database();
        let mut first = payload(&db, b"validated-initial", None);
        edit(&mut first);
        db.execute_batch("CREATE TRIGGER reject_first_state BEFORE UPDATE OF state_established ON content_documents
            BEGIN SELECT RAISE(ABORT,'first-state-failure'); END;").unwrap();
        assert!(write(&mut db, &first)
            .unwrap_err()
            .contains("first-state-failure"));
        assert!(read(&db, 7).unwrap().is_none());
        assert!(!db
            .query_row(
                "SELECT state_established FROM content_documents WHERE content_id=7",
                [],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
        assert_eq!(
            db.query_row(
                "SELECT content FROM content_snapshots WHERE id=7",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "[]"
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER reject_first_state").unwrap();
        write(&mut db, &first).unwrap();
        assert!(db
            .query_row(
                "SELECT state_established FROM content_documents WHERE content_id=7",
                [],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
    }

    #[test]
    fn state_write_failure_rolls_back_body_contracts_and_activity() {
        let mut db = database();
        let first = payload(&db, b"first", None);
        write(&mut db, &first).unwrap();
        let hash = read(&db, 7).unwrap().unwrap().hash;
        let before =
            serde_json::to_value(super::super::query::query_content_detail(&db, 7).unwrap())
                .unwrap();
        let mut next = payload(&db, b"next", Some(&hash));
        edit(&mut next);
        db.execute_batch("CREATE TRIGGER reject_state BEFORE UPDATE ON content_document_states BEGIN SELECT RAISE(ABORT,'state-write-failure'); END;").unwrap();
        assert!(write(&mut db, &next)
            .unwrap_err()
            .contains("state-write-failure"));
        assert_eq!(
            serde_json::to_value(super::super::query::query_content_detail(&db, 7).unwrap())
                .unwrap(),
            before
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT COUNT(*) FROM content_contract_definitions",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }

    #[test]
    fn changed_generation_source_or_document_rejects_without_installing_state() {
        let mut db = database();
        for field in [
            "expectedGeneration",
            "expectedSourceId",
            "expectedDocumentId",
        ] {
            let original = payload(&db, b"candidate", None);
            let mut value = json!({
                "contentId":7,"content":original.content,"count":0,"contracts":{},
                "expectedDatabaseName":"library","expectedGeneration":original.expected_generation,
                "expectedSourceId":"source","expectedDocumentId":"document","expectedRevision":"initial",
                "documentState":{"title":"","state":STANDARD.encode(b"candidate"),"hash":format!("{:x}",Sha256::digest(b"candidate"))}
            });
            value[field] = json!("other");
            let value = serde_json::from_value(value).unwrap();
            assert!(write(&mut db, &value).is_err());
            assert!(read(&db, 7).unwrap().is_none());
        }
    }

    #[test]
    fn corrupted_or_over_budget_state_is_not_installed() {
        let mut db = database();
        let mut corrupt = payload(&db, b"candidate", None);
        corrupt.document_state.as_mut().unwrap().state = STANDARD.encode(b"different");
        assert!(write(&mut db, &corrupt)
            .unwrap_err()
            .starts_with("CONTENT_STATE_CONFLICT:"));
        let mut large = payload(&db, b"candidate", None);
        let bytes = vec![0; MAX_STATE_BYTES + 1];
        let state = large.document_state.as_mut().unwrap();
        state.state = STANDARD.encode(&bytes);
        state.hash = format!("{:x}", Sha256::digest(&bytes));
        assert!(write(&mut db, &large)
            .unwrap_err()
            .starts_with("CONTENT_STATE_CONFLICT:"));
        assert!(read(&db, 7).unwrap().is_none());
    }

    #[test]
    fn state_read_checks_generation_source_identity_and_revision() {
        let mut db = database();
        let value = payload(&db, b"validated-state", None);
        write(&mut db, &value).unwrap();
        let mut request = ReadContentStatePayload {
            content_id: 7,
            expected_database_name: "library".into(),
            expected_generation: super::super::schema::database_generation(&db).unwrap(),
            expected_source_id: "source".into(),
            expected_document_id: "document".into(),
            expected_revision: "initial".into(),
        };
        assert!(read_current(&db, &request).unwrap().is_some());
        let generation = request.expected_generation.clone();
        request.expected_generation = "other".into();
        assert!(read_current(&db, &request)
            .unwrap_err()
            .contains("DATABASE_REPLACED"));
        request.expected_generation = generation;
        request.expected_source_id = "other".into();
        assert!(read_current(&db, &request).is_err());
        request.expected_source_id = "source".into();
        request.expected_revision = "stale".into();
        assert!(read_current(&db, &request).is_err());
        assert_eq!(
            read(&db, 7).unwrap().unwrap().hash,
            value.document_state.unwrap().hash
        );
    }

    #[test]
    #[ignore = "由桌面交换测试提供实际 Yjs 保存候选与隔离数据库"]
    fn desktop_prepared_snapshot_roundtrip() {
        let mut db = super::super::content_contracts::open_roundtrip_database();
        let database =
            std::path::PathBuf::from(std::env::var("TAU_CONTENT_STORAGE_ROUNDTRIP_DB").unwrap());
        let input = std::fs::read(database.with_file_name("prepared-state.json")).unwrap();
        let input: Value = serde_json::from_slice(&input).unwrap();
        let batch = input.is_array();
        let mut values: Vec<super::super::UpdateContentPayload> = if batch {
            serde_json::from_value(input).unwrap()
        } else {
            vec![serde_json::from_value(input).unwrap()]
        };
        for value in &mut values {
            if batch {
                assert!(value.document_state.is_none());
                value.expected_revision =
                    super::super::query::query_content_detail(&db, value.content_id)
                        .unwrap()
                        .revision;
            }
            super::super::update_content_snapshot(&mut db, value, "roundtrip").unwrap();
        }
        let value = values.last().unwrap();
        let before = super::super::query::query_content_detail(&db, value.content_id).unwrap();
        let operations: i64 = db
            .query_row("SELECT COUNT(*) FROM operation", [], |row| row.get(0))
            .unwrap();
        if value.document_state.is_some() {
            super::super::update_content_snapshot(&mut db, &value, "roundtrip").unwrap();
        }
        let detail = super::super::query::query_content_detail(&db, value.content_id).unwrap();
        assert_eq!(
            serde_json::to_value(&detail).unwrap(),
            serde_json::to_value(before).unwrap()
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            operations
        );
        if value.document_state.is_some() {
            let checkpoint = read(&db, value.content_id).unwrap().unwrap();
            assert_eq!(
                Some(checkpoint.projection_revision.as_str()),
                detail.revision.as_deref()
            );
        }
        let checkpoint = read_response(&db, value.content_id).unwrap().unwrap();
        std::fs::write(
            database.with_file_name("state-receipt.json"),
            serde_json::to_vec(
                &json!({"document":detail,"checkpoint":checkpoint,"operations":operations}),
            )
            .unwrap(),
        )
        .unwrap();
    }
}
