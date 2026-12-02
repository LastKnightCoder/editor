use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPreparationPagePayload {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub after: i64,
    pub limit: usize,
    pub pending_only: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentPreparationPage {
    pub content_ids: Vec<i64>,
    pub after: i64,
    pub has_more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentCacheConfirmation {
    pub expected_database_name: String,
    pub expected_generation: String,
    pub content_id: i64,
    pub expected_created_at: i64,
    pub expected_source_id: String,
    pub expected_document_id: String,
    pub expected_revision: String,
    pub expected_state_hash: String,
    pub cache_id: String,
    pub cache_revision: String,
}

pub(super) fn scope(conn: &Connection, generation: &str) -> Result<String, String> {
    if super::schema::database_generation(conn)? != generation {
        return Err("DATABASE_REPLACED: 正文准备上下文已失效".into());
    }
    conn.query_row(
        "SELECT source_id FROM library_identity WHERE id=1",
        [],
        |row| row.get(0),
    )
    .map_err(|e| format!("CONTENT_SOURCE_CONFLICT: {e}"))
}

pub(super) fn receipt_matches(
    conn: &Connection,
    payload: &ContentCacheConfirmation,
) -> Result<bool, String> {
    if scope(conn, &payload.expected_generation)? != payload.expected_source_id
        || payload.cache_id
            != format!(
                "local:{}:{}:{}",
                payload.expected_source_id,
                payload.expected_document_id,
                payload.expected_generation
            )
    {
        return Ok(false);
    }
    let found = conn
        .query_row(
            "SELECT 1 FROM content_document_cache_receipts r
         JOIN content_documents d ON d.content_id=r.content_id
         JOIN contents c ON c.id=d.content_id
         JOIN content_document_states s ON s.content_id=d.content_id
         WHERE r.content_id=?1 AND r.cache_id=?2 AND r.cache_revision=?3 AND r.state_hash=?4
         AND s.state_hash=r.state_hash AND s.projection_revision=?5 AND d.revision=?5
         AND c.create_time=?6 AND d.document_id=?7
         AND NOT EXISTS(SELECT 1 FROM content_document_intents i WHERE i.content_id=d.content_id)
         AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=d.content_id)",
            params![
                payload.content_id,
                payload.cache_id,
                payload.cache_revision,
                payload.expected_state_hash,
                payload.expected_revision,
                payload.expected_created_at,
                payload.expected_document_id
            ],
            |_| Ok(()),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .is_some();
    if !found {
        return Ok(false);
    }
    let state = super::content_state::read_current(
        conn,
        &super::content_state::ReadContentStatePayload {
            content_id: payload.content_id,
            expected_database_name: payload.expected_database_name.clone(),
            expected_generation: payload.expected_generation.clone(),
            expected_source_id: payload.expected_source_id.clone(),
            expected_document_id: payload.expected_document_id.clone(),
            expected_revision: payload.expected_revision.clone(),
        },
    )?;
    Ok(
        matches!(state, Some(super::content_state::ContentStateReadResponse::Checkpoint(state))
        if state.hash == payload.expected_state_hash && state.intents.is_empty()),
    )
}

pub(super) fn read_page(
    conn: &Connection,
    payload: &ContentPreparationPagePayload,
) -> Result<ContentPreparationPage, String> {
    if payload.after < 0 || payload.limit == 0 || payload.limit > 64 {
        return Err("CONTENT_PREPARATION_INVALID: 正文准备分页超过预算".into());
    }
    if super::schema::database_generation(conn)? != payload.expected_generation {
        return Err("DATABASE_REPLACED: 正文准备上下文已失效".into());
    }
    let sql = if payload.pending_only {
        "SELECT content_id FROM (SELECT DISTINCT i.content_id FROM content_document_intents i
         WHERE i.content_id>?1 AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=i.content_id)
         UNION SELECT d.content_id FROM content_documents d JOIN content_document_states s USING(content_id) LEFT JOIN content_document_history_receipts h USING(content_id)
         WHERE d.content_id>?1 AND s.projection_revision=d.revision AND h.state_hash IS NOT s.state_hash
         AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=d.content_id)
         UNION SELECT d.content_id FROM content_documents d JOIN content_history_versions v ON v.document_id=d.document_id LEFT JOIN content_history_resources r ON r.version_id=v.id
         WHERE d.content_id>?1 AND r.version_id IS NULL AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=d.content_id))
         ORDER BY content_id LIMIT ?2"
    } else {
        "SELECT c.id FROM contents c WHERE c.id>?1
         AND NOT EXISTS(SELECT 1 FROM collaboration_bindings b WHERE b.content_id=c.id)
         ORDER BY c.id LIMIT ?2"
    };
    let mut statement = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut ids = statement
        .query_map(params![payload.after, payload.limit + 1], |row| row.get(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<i64>>>()
        .map_err(|e| e.to_string())?;
    let has_more = ids.len() > payload.limit;
    ids.truncate(payload.limit);
    Ok(ContentPreparationPage {
        after: ids.last().copied().unwrap_or(payload.after),
        content_ids: ids,
        has_more,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        db.execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        db.execute(
            "INSERT INTO library_identity VALUES(1,'source','base',NULL,1)",
            [],
        )
        .unwrap();
        for id in [7, 11, 27] {
            db.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?1,1,1,'[]',0,1)", [id]).unwrap();
            db.execute("INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(?1,?2,4,'[]','original')", params![id,format!("doc-{id}")]).unwrap();
            for suffix in [1, 2] {
                db.execute("INSERT INTO content_document_intents(intent_id,content_id,base_hash,kind,payload) VALUES(?1,?2,?3,'title','{\"before\":\"\",\"after\":\"new\"}')", params![format!("{id:016x}{suffix:016x}"),id,format!("initial:[\"source\",\"doc-{id}\"]")]).unwrap();
            }
        }
        db
    }

    fn payload(db: &Connection) -> ContentPreparationPagePayload {
        ContentPreparationPagePayload {
            expected_database_name: "library".into(),
            expected_generation: super::super::schema::database_generation(db).unwrap(),
            after: 0,
            limit: 1,
            pending_only: true,
        }
    }

    #[test]
    fn pages_unique_documents_and_retry_sweep_retains_unfinished_intents() {
        let db = database();
        let mut request = payload(&db);
        let first = read_page(&db, &request).unwrap();
        assert_eq!(first.content_ids, [7]);
        assert!(first.has_more);
        request.after = first.after;
        db.execute("DELETE FROM contents WHERE id=11", []).unwrap();
        let last = read_page(&db, &request).unwrap();
        assert_eq!(last.content_ids, [27]);
        assert!(!last.has_more);
        request.after = last.after;
        assert!(read_page(&db, &request).unwrap().content_ids.is_empty());
        request.after = 0;
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [7]);
    }

    #[test]
    fn stale_generation_and_unbounded_requests_are_rejected() {
        let db = database();
        let mut request = payload(&db);
        request.expected_generation = "old".into();
        assert!(read_page(&db, &request)
            .unwrap_err()
            .contains("DATABASE_REPLACED"));
        for limit in [0, 65] {
            request.limit = limit;
            assert!(read_page(&db, &request)
                .unwrap_err()
                .contains("CONTENT_PREPARATION_INVALID"));
        }
    }

    #[test]
    fn full_scan_covers_uninitialized_content_but_excludes_shared_authority() {
        let db = database();
        db.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(42,1,1,'[]',0,1)", []).unwrap();
        db.execute("INSERT INTO collaboration_bindings(content_id,content_created_at,server_url,document_id) VALUES(11,1,'http://shared','room')", []).unwrap();
        let mut request = payload(&db);
        request.limit = 64;
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [7, 27]);
        request.pending_only = false;
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [7, 27, 42]);
    }

    #[test]
    fn saved_heads_waiting_for_history_remain_in_the_bounded_preparation_sweep() {
        let db = database();
        db.execute_batch("DELETE FROM content_document_intents;
          INSERT INTO content_document_states(content_id,projection_revision,state_hash,state) VALUES(7,'original','saved-7',x'01'),(11,'original','saved-11',x'01'),(27,'original','saved-27',x'01');
          INSERT INTO content_document_history_receipts VALUES(7,'older-7'),(11,'saved-11');").unwrap();
        let mut request = payload(&db);
        let first = read_page(&db, &request).unwrap();
        assert_eq!(first.content_ids, [7]);
        assert!(first.has_more);
        request.after = first.after;
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [27]);

        db.execute(
            "UPDATE content_document_history_receipts SET state_hash='saved-7' WHERE content_id=7",
            [],
        )
        .unwrap();
        request.after = 0;
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [27]);
        db.execute("INSERT INTO collaboration_bindings(content_id,content_created_at,server_url,document_id) VALUES(27,1,'http://shared','room')", []).unwrap();
        assert!(read_page(&db, &request).unwrap().content_ids.is_empty());
        db.execute(
            "UPDATE content_document_states SET state_hash='newer-11' WHERE content_id=11",
            [],
        )
        .unwrap();
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [11]);
    }

    #[test]
    fn archived_resource_gaps_remain_discoverable_after_body_intents_are_confirmed() {
        let db = database();
        db.execute_batch("DELETE FROM content_document_intents;
          INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,retired) VALUES('[\"doc-7\",\"base\"]','doc-7',0,'base',NULL,NULL,1,'{\"kind\":\"baseline\"}',x'01',0);").unwrap();
        let request = payload(&db);
        assert_eq!(read_page(&db, &request).unwrap().content_ids, [7]);
        db.execute(
            "INSERT INTO content_history_resources VALUES('[\"doc-7\",\"base\"]','{}')",
            [],
        )
        .unwrap();
        let changes = db.total_changes();
        assert!(read_page(&db, &request).unwrap().content_ids.is_empty());
        assert_eq!(db.total_changes(), changes);
    }
}
