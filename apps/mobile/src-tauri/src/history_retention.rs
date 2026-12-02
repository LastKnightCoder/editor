use rusqlite::{named_params, Connection, OptionalExtension, TransactionBehavior};

const REQUIRED: &str =
    include_str!("../../../../packages/db-schema/src/history-archive/required.sql");
const RETIRE: &str = include_str!("../../../../packages/db-schema/src/history-archive/retire.sql");
const PRUNE: &str = include_str!("../../../../packages/db-schema/src/history-archive/prune.sql");
const HYDRATE: &str =
    include_str!("../../../../packages/db-schema/src/history-archive/hydrate.sql");

fn keep() -> rusqlite::Result<i64> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Policy {
        retained_records: i64,
    }
    serde_json::from_str::<Policy>(include_str!(
        "../../../../packages/db-schema/document-history-policy.json"
    ))
    .map(|p| p.retained_records)
    .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))
}

pub(crate) fn hydrate(conn: &Connection, document: &str) -> rusqlite::Result<()> {
    conn.execute(
        &format!("{REQUIRED}{HYDRATE}"),
        named_params! {"@document":document},
    )?;
    Ok(())
}

pub(crate) fn retain_document(
    conn: &Connection,
    document: &str,
) -> rusqlite::Result<(usize, usize)> {
    // 复制历史的不可变资源依据尚不支持退役改写，先保全原件与发布材料。
    if conn.query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
        row.get::<_, bool>(0)
    })? {
        return Ok((0, 0));
    }
    let retired = conn.execute(RETIRE, named_params! {"@document":document,"@keep":keep()?})?;
    let missing = conn.query_row(&format!("{REQUIRED}SELECT EXISTS(SELECT 1 FROM content_history_versions WHERE document_id=@document AND state IS NULL AND version_key IN (SELECT version_key FROM needed))"),named_params!{"@document":document},|r|r.get::<_,bool>(0))?;
    if missing {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
            Some("HISTORY_DEPENDENCY_MISSING: 历史版本缺少必要依赖，已停止清理".into()),
        ));
    }
    let pruned = conn.execute(
        &format!("{REQUIRED}{PRUNE}"),
        named_params! {"@document":document},
    )?;
    Ok((retired, pruned))
}

// One document per independent transaction; callers yield between documents.
pub(crate) fn retain(conn: &Connection) -> rusqlite::Result<bool> {
    let tx =
        crate::database::capture::transaction_with_behavior(conn, TransactionBehavior::Immediate)?;
    if tx.query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
        row.get::<_, bool>(0)
    })? {
        return Ok(false);
    }
    let document = tx.query_row("SELECT document_id FROM content_history_versions WHERE retired=0 AND json_extract(metadata,'$.kind')!='baseline' GROUP BY document_id HAVING count(*)>?1 LIMIT 1",[keep()?],|r|r.get::<_,String>(0)).optional()?;
    if let Some(document) = document.as_ref() {
        retain_document(&tx, document)?;
    }
    tx.commit()?;
    Ok(document.is_some())
}
