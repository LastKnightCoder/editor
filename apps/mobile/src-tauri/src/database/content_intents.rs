use super::content_state::ContentDocumentIntent;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};

pub(super) struct SnapshotIntent {
    base_hash: String,
    before: Value,
    initial: Option<Value>,
}

pub(super) struct InitialContentState {
    pub initial: ContentDocumentIntent,
    pub intents: Vec<ContentDocumentIntent>,
}

pub(super) fn read_all(
    conn: &Connection,
    content: i64,
) -> Result<Vec<ContentDocumentIntent>, String> {
    let mut query = conn.prepare("SELECT intent_id,base_hash,kind,payload FROM content_document_intents WHERE content_id=?1 ORDER BY sequence").map_err(|e|e.to_string())?;
    let rows = query
        .query_map([content], |row| {
            Ok(ContentDocumentIntent {
                id: row.get(0)?,
                base_hash: row.get(1)?,
                kind: row.get(2)?,
                payload: row.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub(super) fn initial(
    conn: &Connection,
    content: i64,
) -> Result<Option<InitialContentState>, String> {
    let mut records = read_all(conn, content)?;
    if records.is_empty() {
        return Ok(None);
    }
    let fail =
        || "CONTENT_STATE_CONFLICT: 正文初始化锚不完整或来源不一致，原输入已保留".to_string();
    let row: (String,String,bool) = conn.query_row("SELECT l.source_id,d.document_id,d.state_established FROM content_documents d JOIN library_identity l ON l.id=1 WHERE d.content_id=?1",[content],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).map_err(|_|fail())?;
    if row.2
        || records[0].kind != "initial"
        || records.iter().filter(|item| item.kind == "initial").count() != 1
    {
        return Err(fail());
    }
    let first = records.remove(0);
    let key: Value =
        serde_json::from_str(first.base_hash.strip_prefix("initial:").ok_or_else(fail)?)
            .map_err(|_| fail())?;
    let projection: Value = serde_json::from_str(&first.payload).map_err(|_| fail())?;
    if key != json!([row.0, row.1])
        || projection["sourceId"] != row.0
        || projection["documentId"] != row.1
        || projection["revision"]
            .as_str()
            .is_none_or(|revision| revision.is_empty() || revision.len() > 256)
        || !(projection["title"].is_null()
            || projection["title"]
                .as_str()
                .is_some_and(|title| title.encode_utf16().count() <= 500))
        || !projection["content"].is_array()
        || !projection["contracts"].is_object()
        || records.iter().any(|item| {
            item.base_hash != first.base_hash
                || !["title", "snapshot"].contains(&item.kind.as_str())
        })
    {
        return Err(fail());
    }
    super::content_contracts::dictionary(&projection["contracts"])?;
    Ok(Some(InitialContentState {
        initial: first,
        intents: records,
    }))
}

pub(super) fn capture(
    tx: &Transaction<'_>,
    content: i64,
    canonical: bool,
) -> Result<Option<SnapshotIntent>, String> {
    if canonical {
        return Ok(None);
    }
    let shared: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM collaboration_bindings WHERE content_id=?1)",
            [content],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if shared {
        return Ok(None);
    }
    let hash: Option<String> = tx.query_row(
        "SELECT s.state_hash FROM content_document_states s WHERE s.content_id=?1 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings WHERE content_id=?1)",
        [content], |row| row.get(0),
    ).optional().map_err(|e| e.to_string())?;
    if hash.is_none() {
        let established: Option<bool> = tx
            .query_row(
                "SELECT d.state_established FROM content_documents d WHERE d.content_id=?1",
                [content],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if established == Some(true) {
            return Err("CONTENT_STATE_CONFLICT: 正文原检查点缺失，原数据已保留".into());
        }
    }
    let row: Option<(String,String,String,String,String)> = tx.query_row(
        "SELECT d.revision,c.content,d.contract_ids,d.document_id,l.source_id FROM content_documents d JOIN content_snapshots c ON c.id=d.content_id JOIN library_identity l ON l.id=1 WHERE d.content_id=?1",
        [content], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?,row.get(3)?,row.get(4)?)),
    ).optional().map_err(|e| e.to_string())?;
    let Some((revision, body, ids, document, source)) = row else {
        return Ok(None);
    };
    let body: Value =
        serde_json::from_str(&body).map_err(|_| "CONTENT_STATE_CONFLICT: 原正文快照损坏")?;
    let contracts = super::contract_storage::read(tx, &ids)?;
    let before = json!({"revision":revision,"content":body,"contracts":contracts});
    let root = if hash.is_none() {
        initial(tx, content)?
    } else {
        None
    };
    let initial = if hash.is_none() && root.is_none() {
        Some(
            json!({"sourceId":source,"documentId":document,"revision":revision,"content":body,"contracts":contracts,
            "title":super::query::find_content_title(tx,content)?}),
        )
    } else {
        None
    };
    let base_hash = hash.unwrap_or_else(|| format!("initial:{}", json!([source, document])));
    Ok(Some(SnapshotIntent {
        base_hash,
        before,
        initial,
    }))
}

pub(super) fn record(
    tx: &Transaction<'_>,
    content_id: i64,
    intent: Option<SnapshotIntent>,
    revision: &str,
    content: &Value,
    contracts: &Value,
    now: i64,
) -> Result<(), String> {
    let Some(intent) = intent else {
        return Ok(());
    };
    if intent.before["revision"] == revision {
        return Ok(());
    }
    let current: Option<String> = tx
        .query_row(
            "SELECT state_hash FROM content_document_states WHERE content_id=?1",
            [content_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if current.as_deref().unwrap_or(intent.base_hash.as_str()) != intent.base_hash {
        return Err("CONTENT_STATE_CONFLICT: 冷写期间原检查点已变化".into());
    }
    let mut payload = json!({"before":intent.before,"after":{"revision":revision,"content":content,"contracts":contracts},
        "time":now,"actor":{"actorId":"local","actorName":"本机","source":"原生正文写入"}});
    if let Some(initial) = intent.initial {
        payload["initial"] = initial;
    }
    tx.execute("INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload) VALUES(?1,?2,?3,'snapshot',?4)",
        params![uuid::Uuid::new_v4().simple().to_string(),content_id,intent.base_hash,payload.to_string()]).map_err(|e| e.to_string())?;
    Ok(())
}
