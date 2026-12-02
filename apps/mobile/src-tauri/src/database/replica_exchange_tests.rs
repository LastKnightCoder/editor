use super::super::capture::{self, CaptureConfiguration};
use super::*;
use rusqlite::session::Session;

fn fixture() -> (Connection, CaptureScope) {
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!(
        "../../../../../packages/db-schema/schema/main.sql"
    ))
    .unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;INSERT INTO library_identity VALUES(1,'source','baseline',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1);CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL);CREATE TABLE fact_effects(id INTEGER PRIMARY KEY,label TEXT);INSERT INTO facts VALUES(1,'original')").unwrap();
    let configuration = CaptureConfiguration {
        source_id: "source".into(),
        generation: "generation".into(),
        epoch: "epoch".into(),
        actor: "native".into(),
        profile_hash: "a".repeat(64),
        tables: vec!["fact_effects".into(), "facts".into()],
    };
    capture::configure(&mut db, &configuration).unwrap();
    db.execute("INSERT INTO replica_state VALUES('main','source','epoch',?1,'native',0,0,0,x'CAFE',x'BEEF')",[configuration.profile_hash.clone()]).unwrap();
    (
        db,
        CaptureScope {
            database: "library".into(),
            configuration,
        },
    )
}
fn delta() -> Vec<u8> {
    let (db, _) = fixture();
    let mut session = Session::new(&db).unwrap();
    session.attach(Some("facts")).unwrap();
    session.attach(Some("replica_inbox")).unwrap();
    db.execute_batch("UPDATE facts SET label='remote accepted';INSERT INTO replica_inbox VALUES('remote',x'CAFE',NULL,'received',NULL)").unwrap();
    let mut bytes = Vec::new();
    session.changeset_strm(&mut bytes).unwrap();
    bytes
}
fn install(db: &Connection, scope: &CaptureScope, stamp: &str) -> Result<ReplicaReply, String> {
    execute(
        db,
        &ReplicaRequest {
            scope: scope.clone(),
            request: ReplicaCommand::Commit {
                expected: stamp.into(),
                bytes: STANDARD.encode(delta()),
                sequences: BTreeMap::new(),
            },
        },
    )
}

#[test]
fn native_receiver_commits_fact_inbox_and_notification_only_after_success_without_echo_capture() {
    let (db, scope) = fixture();
    let original = replica_commit::token(&db).unwrap();
    db.execute_batch("CREATE TEMP TRIGGER refuse_receive BEFORE INSERT ON main.replica_inbox BEGIN SELECT RAISE(ABORT,'receive transaction fault');END").unwrap();
    assert!(install(&db, &scope, &original)
        .unwrap_err()
        .contains("Native apply refused"));
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "original"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_inbox", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER refuse_receive").unwrap();
    let stamp = replica_commit::token(&db).unwrap();
    let reply = install(&db, &scope, &stamp).unwrap();
    assert_eq!(reply.value["applied"], true);
    assert_eq!(reply.tables, vec!["facts".to_string()]);
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "remote accepted"
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_inbox", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
    let stale = install(&db, &scope, &stamp).unwrap();
    assert_eq!(stale.value["applied"], false);
    assert!(stale.tables.is_empty());
}

#[test]
fn pending_local_capture_and_changed_identity_prevent_receive_overwrite() {
    let (db, scope) = fixture();
    let stamp = replica_commit::token(&db).unwrap();
    let tx = capture::transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='new local input'", [])
        .unwrap();
    tx.commit().unwrap();
    assert!(install(&db, &scope, &stamp)
        .unwrap_err()
        .contains("CAPTURE_PENDING"));
    assert!(execute(
        &db,
        &ReplicaRequest {
            scope: scope.clone(),
            request: ReplicaCommand::Snapshot
        }
    )
    .unwrap_err()
    .contains("CAPTURE_PENDING"));
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "new local input"
    );
    db.execute("DELETE FROM replica_capture_batches", [])
        .unwrap();
    db.execute("UPDATE replica_state SET actor_id='other-device'", [])
        .unwrap();
    assert!(install(&db, &scope, &replica_commit::token(&db).unwrap())
        .unwrap_err()
        .contains("IDENTITY_CHANGED"));
}

#[test]
fn receive_rejects_unplanned_configured_effects_and_never_admits_capture_or_foreign_tables() {
    let (db, scope) = fixture();
    db.execute_batch("CREATE TEMP TRIGGER unexpected_receive AFTER INSERT ON main.replica_inbox BEGIN INSERT INTO fact_effects VALUES(1,'unplanned');END").unwrap();
    assert!(install(&db, &scope, &replica_commit::token(&db).unwrap())
        .unwrap_err()
        .contains("Unexpected native side effects"));
    assert_eq!(
        db.query_row("SELECT count(*) FROM fact_effects", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER unexpected_receive").unwrap();
    let mut session = Session::new(&db).unwrap();
    session.attach(Some("schema_meta")).unwrap();
    db.execute("INSERT INTO schema_meta VALUES('foreign','material',1)", [])
        .unwrap();
    let mut bytes = Vec::new();
    session.changeset_strm(&mut bytes).unwrap();
    drop(session);
    assert!(execute(
        &db,
        &ReplicaRequest {
            scope,
            request: ReplicaCommand::Commit {
                expected: replica_commit::token(&db).unwrap(),
                bytes: STANDARD.encode(bytes),
                sequences: BTreeMap::new()
            }
        }
    )
    .unwrap_err()
    .contains("超出已核验"));
}

#[test]
fn bounded_receiver_queries_preserve_native_types_and_reject_writes_without_changing_watermark() {
    let (db, scope) = fixture();
    let before = replica_commit::token(&db).unwrap();
    let request = |sql: &str| ReplicaRequest {
        scope: scope.clone(),
        request: ReplicaCommand::Query { sql: sql.into() },
    };
    let reply = execute(
        &db,
        &request(
            "SELECT 9007199254740993 AS wide,x'00FF' AS bytes,'nul'||char(0)||'中文' AS label",
        ),
    )
    .unwrap();
    assert_eq!(reply.value["rows"][0]["wide"]["value"], "9007199254740993");
    assert_eq!(reply.value["rows"][0]["bytes"]["value"], "00ff");
    assert_eq!(reply.value["rows"][0]["label"]["value"], "nul\0中文");
    assert!(
        execute(&db, &request("UPDATE facts SET label='must not write'"))
            .unwrap_err()
            .contains("不能修改")
    );
    assert!(execute(&db,&request("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1001) SELECT i FROM n")).unwrap_err().contains("查询行"));
    assert!(execute(
        &db,
        &request(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT sum(i) FROM n"
        )
    )
    .unwrap_err()
    .contains("interrupted"));
    for sql in [
        "PRAGMA foreign_keys=OFF",
        "PRAGMA query_only=ON",
        "COMMIT",
        "SELECT load_extension('untrusted')",
    ] {
        assert!(
            execute(&db, &request(sql)).is_err(),
            "allowed restricted query: {sql}"
        );
    }
    assert!(execute(&db, &request("PRAGMA schema_version")).is_ok());
    assert_eq!(replica_commit::token(&db).unwrap(), before);
    db.execute("UPDATE facts SET label='callbacks restored'", [])
        .unwrap();
}
