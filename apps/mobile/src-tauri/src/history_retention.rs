use rusqlite::{named_params, Connection, OptionalExtension, TransactionBehavior};

const REQUIRED: &str =
    include_str!("../../../../packages/db-schema/src/history-archive/required.sql");
const RETIRE: &str = include_str!("../../../../packages/db-schema/src/history-archive/retire.sql");
const PRUNE: &str = include_str!("../../../../packages/db-schema/src/history-archive/prune.sql");
const HYDRATE: &str =
    include_str!("../../../../packages/db-schema/src/history-archive/hydrate.sql");
const REPLICA_RETIRE: &str =
    include_str!("../../../../packages/db-schema/src/history-archive/replica-retire.sql");
const NEXT: &str =
    include_str!("../../../../packages/db-schema/src/history-archive/retention-next.sql");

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
    if conn.query_row("SELECT EXISTS(SELECT 1 FROM replica_state)", [], |row| {
        row.get::<_, bool>(0)
    })? {
        if !crate::database::capture::replica_writes_allowed(conn, &["content_history_retirements"])
            .map_err(rusqlite::Error::InvalidParameterName)?
        {
            return Err(rusqlite::Error::InvalidParameterName(
                "CONTENT_HISTORY_MIGRATION_REQUIRED: 历史退役尚未接管旧复制日志".into(),
            ));
        }
        return Ok((
            conn.execute(
                REPLICA_RETIRE,
                named_params! {"@document":document,"@keep":keep()?},
            )?,
            0,
        ));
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
    let document = tx
        .query_row(NEXT, named_params! {"@keep":keep()?}, |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    if let Some(document) = document.as_ref() {
        retain_document(&tx, document)?;
    }
    tx.commit()?;
    Ok(document.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;

    #[test]
    fn replicated_retirement_is_captured_atomically_and_keeps_material_and_legacy_gate() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(include_str!(
            "../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
        db.execute_batch("INSERT INTO library_identity VALUES(1,'library','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1);INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(1,1,1,'[]',0,1);INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(1,'document',4,'[]','revision')").unwrap();
        for index in 0..=125 {
            let key = format!("v{index:04}");
            let previous = if index == 0 {
                None
            } else {
                Some(format!("v{:04}", index - 1))
            };
            db.execute("INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state)VALUES(json_array('document',?1),'document',?2,?1,CASE WHEN ?3 IS NOT NULL THEN json_array('document',?3) END,?4,?5,x'0102')",
                params![key,index,previous,index==0,serde_json::json!({"kind":if index==0{"baseline"}else{"edit"},"time":index,"sealed":true}).to_string()]).unwrap();
        }
        let material = |db: &Connection| {
            db.prepare(
                "SELECT id,metadata,hex(state),retired FROM content_history_versions ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap()
        };
        let before = material(&db);
        let configuration = crate::database::capture::CaptureConfiguration {
            source_id: "library".into(),
            generation: "generation".into(),
            epoch: "epoch".into(),
            actor: "native".into(),
            profile_hash: "a".repeat(64),
            tables: vec!["content_history_retirements".into()],
        };
        crate::database::capture::configure(&mut db, &configuration).unwrap();
        db.execute_batch("INSERT INTO replica_state VALUES('main','library','epoch','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','native',0,0,0,'{}','row-storage@1');CREATE TEMP TRIGGER fail_retirement BEFORE INSERT ON main.content_history_retirements WHEN NEW.version_key='v0005' BEGIN SELECT RAISE(ABORT,'retirement fault');END").unwrap();
        assert!(retain(&db)
            .unwrap_err()
            .to_string()
            .contains("retirement fault"));
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM content_history_retirements",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM replica_capture_batches", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(material(&db), before);
        db.execute_batch("DROP TRIGGER fail_retirement").unwrap();
        assert!(retain(&db).unwrap());
        assert!(!retain(&db).unwrap());
        assert_eq!(material(&db), before);
        assert_eq!(
            db.query_row("SELECT count(*) FROM replica_capture_batches", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        let first:String=db.query_row("SELECT min(v.version_key) FROM content_history_versions v WHERE v.retired=0 AND NOT EXISTS(SELECT 1 FROM content_history_retirements r WHERE r.version_id=v.id)",[],|r|r.get(0)).unwrap();
        assert_eq!(first, "v0026");
        db.execute("DELETE FROM replica_capture_state", []).unwrap();
        assert!(retain_document(&db, "document")
            .unwrap_err()
            .to_string()
            .contains("MIGRATION_REQUIRED"));
    }
}
