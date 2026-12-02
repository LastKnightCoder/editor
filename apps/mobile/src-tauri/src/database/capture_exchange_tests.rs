use super::super::capture;
use super::*;
use rusqlite::session::Session;

fn fixture() -> (Connection, CaptureScope, CaptureReceipt) {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!(
        "../../../../../packages/db-schema/schema/main.sql"
    ))
    .unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;INSERT INTO library_identity VALUES(1,'source','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1);CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL);INSERT INTO facts VALUES(1,'before')").unwrap();
    let configuration = CaptureConfiguration {
        source_id: "source".into(),
        generation: "generation".into(),
        epoch: "epoch".into(),
        actor: "native".into(),
        profile_hash: "a".repeat(64),
        tables: vec!["facts".into()],
    };
    capture::configure(&mut db, &configuration).unwrap();
    let tx = capture::transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='after'", []).unwrap();
    tx.commit().unwrap();
    let receipt = db
        .query_row(
            "SELECT id,transaction_id,payload_hash FROM replica_capture_batches",
            [],
            |row| {
                Ok(CaptureReceipt {
                    id: row.get::<_, i64>(0)?.to_string(),
                    transaction_id: row.get(1)?,
                    payload_hash: row.get(2)?,
                })
            },
        )
        .unwrap();
    (
        db,
        CaptureScope {
            database: "library".into(),
            configuration,
        },
        receipt,
    )
}
fn metadata() -> Vec<u8> {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!(
        "../../../../../packages/db-schema/schema/main.sql"
    ))
    .unwrap();
    let mut session = Session::new(&db).unwrap();
    session.attach(Some("replica_state")).unwrap();
    db.execute("INSERT INTO replica_state VALUES('main','source','epoch',?1,'native',1,1,1,x'CAFE',x'BEEF')",["a".repeat(64)]).unwrap();
    let mut bytes = Vec::new();
    session.changeset_strm(&mut bytes).unwrap();
    bytes
}
#[test]
fn metadata_confirmation_and_queue_removal_are_atomic_without_touching_newer_business() {
    let (db, scope, receipt) = fixture();
    let delta = metadata();
    let stamp = replica_commit::token(&db).unwrap();
    db.execute_batch("CREATE TEMP TRIGGER fail_conversion BEFORE DELETE ON main.replica_capture_batches BEGIN SELECT RAISE(ABORT,'conversion ack fault');END").unwrap();
    assert!(commit(&db, &scope, &stamp, &delta, &[receipt.clone()])
        .unwrap_err()
        .contains("conversion ack fault"));
    assert!(!db
        .prepare("SELECT 1 FROM replica_state")
        .unwrap()
        .exists([])
        .unwrap());
    assert!(read_batch(&db, &receipt, &scope.configuration).is_ok());
    db.execute_batch("DROP TRIGGER fail_conversion").unwrap();
    let stamp = replica_commit::token(&db).unwrap();
    assert!(commit(&db, &scope, &stamp, &delta, &[receipt.clone()])
        .unwrap()
        .is_some());
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "after"
    );
    assert!(!db
        .prepare("SELECT 1 FROM replica_capture_batches")
        .unwrap()
        .exists([])
        .unwrap());
    assert!(!db
        .prepare("SELECT 1 FROM replica_capture_parts")
        .unwrap()
        .exists([])
        .unwrap());
    assert!(commit(&db, &scope, &stamp, &delta, &[receipt])
        .unwrap()
        .is_none());
}
#[test]
fn stale_observation_wrong_head_and_business_delta_never_acknowledge_original_batch() {
    let (db, scope, receipt) = fixture();
    let stamp = replica_commit::token(&db).unwrap();
    db.execute("UPDATE facts SET label='late independent input'", [])
        .unwrap();
    assert!(commit(&db, &scope, &stamp, &metadata(), &[receipt.clone()])
        .unwrap()
        .is_none());
    let mut wrong = receipt.clone();
    wrong.transaction_id = "other".into();
    let stamp = replica_commit::token(&db).unwrap();
    assert!(commit(&db, &scope, &stamp, &metadata(), &[wrong])
        .unwrap_err()
        .contains("准确队首"));
    assert!(read_batch(&db, &receipt, &scope.configuration).is_ok());
    let raw = read_batch(&db, &receipt, &scope.configuration).unwrap();
    assert!(commit(&db, &scope, &stamp, &raw, &[receipt])
        .unwrap_err()
        .contains("不能覆盖业务事实"));
}
#[test]
fn inverted_batch_restores_original_observation_and_corrupt_parts_are_preserved() {
    let (db, scope, receipt) = fixture();
    let bytes = inverse(&db, &receipt, &scope).unwrap();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    assert_eq!(
        replica_native::apply(&db, &bytes).unwrap().status,
        rusqlite::ffi::SQLITE_OK
    );
    db.execute_batch("COMMIT").unwrap();
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "before"
    );
    db.execute("UPDATE replica_capture_parts SET bytes=x'FF'", [])
        .unwrap();
    assert!(inverse(&db, &receipt, &scope).unwrap_err().contains("分片"));
    assert!(db
        .prepare("SELECT 1 FROM replica_capture_batches")
        .unwrap()
        .exists([])
        .unwrap());
    assert_eq!(
        db.query_row("SELECT hex(bytes) FROM replica_capture_parts", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "FF"
    );
}

#[test]
fn snapshot_tokens_reject_reopened_connections_even_when_sqlite_counters_repeat() {
    let (db, scope, receipt) = fixture();
    let path =
        std::env::temp_dir().join(format!("tau-capture-exchange-{}.db", uuid::Uuid::new_v4()));
    db.execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    let mut before = Connection::open(&path).unwrap();
    let stamp = {
        let observation = before.transaction().unwrap();
        replica_commit::snapshot(&observation).unwrap().0
    };
    assert_eq!(replica_commit::token(&before).unwrap(), stamp);
    drop(before);
    let writer = Connection::open(&path).unwrap();
    writer
        .execute("UPDATE facts SET label='input after connection closed'", [])
        .unwrap();
    drop(writer);
    let reopened = Connection::open(&path).unwrap();
    assert_ne!(replica_commit::token(&reopened).unwrap(), stamp);
    assert!(
        commit(&reopened, &scope, &stamp, &metadata(), &[receipt.clone()])
            .unwrap()
            .is_none()
    );
    assert!(read_batch(&reopened, &receipt, &scope.configuration).is_ok());
    assert_eq!(
        reopened
            .query_row("SELECT label FROM facts", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "input after connection closed"
    );
    drop(reopened);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn continuation_proves_only_successful_capture_chain_and_rejects_rollback_or_unmanaged_gaps() {
    let (db, scope, first) = fixture();
    let expected = replica_commit::token(&db).unwrap();
    let tx = capture::transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='second'", []).unwrap();
    tx.execute("INSERT INTO facts VALUES(9007199254740993,'transient')", [])
        .unwrap();
    tx.execute("DELETE FROM facts WHERE id=9007199254740993", [])
        .unwrap();
    tx.commit().unwrap();
    let request = CaptureTailRequest {
        scope: scope.clone(),
        expected,
        after: first.id,
    };
    let (stamp, id) = match tail(&db, &request).unwrap() {
        CaptureTail::Ready {
            stamp,
            batches,
            sequences,
        } => {
            assert_eq!(
                sequences.get("facts").map(String::as_str),
                Some("9007199254740993")
            );
            assert_eq!(batches.len(), 1);
            let batch = &batches[0];
            assert_eq!(
                STANDARD.decode(&batch.bytes).unwrap(),
                read_batch(&db, &batch.receipt, &scope.configuration).unwrap()
            );
            (stamp, batch.receipt.id.clone())
        }
        _ => panic!("successful native capture chain lost"),
    };
    let tx = capture::transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='rolled back input'", [])
        .unwrap();
    tx.rollback().unwrap();
    let tx = capture::transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='after rollback'", [])
        .unwrap();
    tx.commit().unwrap();
    assert!(matches!(
        tail(
            &db,
            &CaptureTailRequest {
                scope: scope.clone(),
                expected: stamp,
                after: id
            }
        )
        .unwrap(),
        CaptureTail::SnapshotRequired
    ));
    let expected = replica_commit::token(&db).unwrap();
    let after = db
        .query_row("SELECT max(id) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap()
        .to_string();
    let tx = capture::transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='metadata transaction'", [])
        .unwrap();
    tx.execute(
        "INSERT INTO replica_inbox VALUES('unmanaged',x'CAFE',NULL,'invalid',NULL)",
        [],
    )
    .unwrap();
    tx.commit().unwrap();
    assert!(matches!(
        tail(
            &db,
            &CaptureTailRequest {
                scope,
                expected,
                after
            }
        )
        .unwrap(),
        CaptureTail::SnapshotRequired
    ));
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        4
    );
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "metadata transaction"
    );
}

#[test]
fn continuation_budget_expiry_and_oversized_raw_input_keep_original_batches_for_snapshot_recovery()
{
    let (db, scope, first) = fixture();
    let expected = replica_commit::token(&db).unwrap();
    for index in 0..257 {
        let tx = capture::transaction(&db).unwrap();
        tx.execute("UPDATE facts SET label=?1", [format!("input-{index}")])
            .unwrap();
        tx.commit().unwrap();
    }
    assert!(matches!(
        tail(
            &db,
            &CaptureTailRequest {
                scope: scope.clone(),
                expected,
                after: first.id
            }
        )
        .unwrap(),
        CaptureTail::SnapshotRequired
    ));
    let expected = replica_commit::token(&db).unwrap();
    let after = db
        .query_row("SELECT max(id) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap()
        .to_string();
    let tx = capture::transaction(&db).unwrap();
    tx.execute(
        "UPDATE facts SET label=?1",
        ["x".repeat(16 * 1024 * 1024 + 1)],
    )
    .unwrap();
    tx.commit().unwrap();
    assert!(matches!(
        tail(
            &db,
            &CaptureTailRequest {
                scope,
                expected,
                after
            }
        )
        .unwrap(),
        CaptureTail::SnapshotRequired
    ));
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        259
    );
    assert_eq!(
        db.query_row("SELECT length(label) FROM facts", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        16 * 1024 * 1024 + 1
    );
}
