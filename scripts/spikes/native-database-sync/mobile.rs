#[path = "../../../apps/mobile/src-tauri/src/database/replica_native.rs"]
mod native;

use rusqlite::{functions::FunctionFlags, params, Connection};
use serde_json::{json, Value};
use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicI32, Ordering},
    Arc,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const SQL: &str = include_str!("fixture.sql");
const TABLES: &[&str] = &[
    "parent",
    "child",
    "fact_event",
    "composite",
    "typed",
    "swapping",
    "cycle",
];

struct Replica {
    db: Connection,
    mode: Arc<AtomicI32>,
}

impl Replica {
    fn open(path: Option<&Path>, initialize: bool) -> Result<Self> {
        let db = if let Some(path) = path {
            Connection::open(path)?
        } else {
            Connection::open_in_memory()?
        };
        let mode = Arc::new(AtomicI32::new(0));
        let function_mode = mode.clone();
        db.create_scalar_function(
            "tau_replica_mode",
            0,
            FunctionFlags::SQLITE_UTF8,
            move |_| Ok(function_mode.load(Ordering::Relaxed)),
        )?;
        db.execute_batch("PRAGMA foreign_keys=ON")?;
        if initialize {
            db.execute_batch(SQL)?;
        }
        db.execute_batch("CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,payload BLOB NOT NULL); CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,payload BLOB NOT NULL); CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY)")?;
        Ok(Self { db, mode })
    }

    fn receive(&mut self, id: &str, bytes: &[u8]) -> Result<native::ApplyResult> {
        self.db.execute(
            "INSERT OR IGNORE INTO inbox VALUES(?1,?2)",
            params![id, bytes],
        )?;
        self.mode.store(1, Ordering::Relaxed);
        let outcome = (|| -> Result<_> {
            let tx = self.db.transaction()?;
            let result = native::apply(&tx, bytes)?;
            if result.status == 0 {
                tx.execute("INSERT INTO receipts VALUES(?1)", [id])?;
                tx.commit()?;
            }
            Ok(result)
        })();
        self.mode.store(0, Ordering::Relaxed);
        outcome
    }

    fn count(&self, table: &str) -> i64 {
        self.db
            .query_row(&format!("SELECT count(*) FROM \"{table}\""), [], |row| {
                row.get(0)
            })
            .unwrap()
    }
}

fn write(replica: &mut Replica, id: &str, sql: &str) -> Result<Vec<u8>> {
    let (_, bytes) = native::capture_transaction(
        &mut replica.db,
        TABLES,
        |tx| tx.execute_batch(sql),
        |tx, bytes| {
            tx.execute("INSERT INTO pending VALUES(?1,?2)", params![id, bytes])?;
            Ok(())
        },
    )?;
    Ok(bytes)
}

fn observation(name: &str, detail: Value) -> Value {
    json!({"name":name,"outcome":"verified","detail":detail})
}

fn crash(args: &[String]) -> Result<()> {
    let kind = &args[2];
    let stage = &args[4];
    let mut replica = Replica::open(Some(Path::new(&args[3])), false)?;
    if kind == "write" {
        native::capture_transaction(
            &mut replica.db,
            TABLES,
            |tx| {
                tx.execute("INSERT INTO parent VALUES(1,'crash',0)", [])?;
                if stage == "afterRows" {
                    std::process::exit(83);
                }
                Ok(())
            },
            |tx, bytes| {
                tx.execute("INSERT INTO pending VALUES('crash',?1)", [bytes])?;
                if stage == "beforeCommit" {
                    std::process::exit(83);
                }
                Ok(())
            },
        )?;
    } else {
        let bytes = fs::read(&args[5])?;
        replica
            .db
            .execute("INSERT INTO inbox VALUES('crash',?1)", [&bytes])?;
        replica.mode.store(1, Ordering::Relaxed);
        let tx = replica.db.transaction()?;
        assert_eq!(native::apply(&tx, &bytes)?.status, 0);
        if stage == "afterRows" {
            std::process::exit(84);
        }
        tx.execute("INSERT INTO receipts VALUES('crash')", [])?;
        if stage == "beforeCommit" {
            std::process::exit(84);
        }
        tx.commit()?;
    }
    Err("Crash point was not reached".into())
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--crash") {
        return crash(&args);
    }
    let output = PathBuf::from(args.get(1).ok_or("Missing output directory")?);
    let mut observations = Vec::new();
    let mut source = Replica::open(None, true)?;
    let mut target = Replica::open(None, true)?;
    let initial = write(&mut source, "initial", "INSERT INTO parent VALUES(1,'mobile parent',0); INSERT INTO child VALUES(10,1,'mobile child')")?;
    assert_eq!(source.count("pending"), 1);
    assert_eq!(target.receive("initial", &initial)?.status, 0);
    assert_eq!(target.count("fact_event"), 1);
    assert_eq!(
        target
            .db
            .query_row("SELECT count FROM totals", [], |row| row.get::<_, i64>(0))?,
        1
    );
    fs::write(output.join("mobile-initial.changeset"), &initial)?;
    observations.push(observation(
        "mobile-same-handle-and-trigger-roles",
        json!({"factRows":target.count("fact_event")}),
    ));

    let failure = native::capture_transaction(
        &mut source.db,
        TABLES,
        |tx| tx.execute_batch("INSERT INTO parent VALUES(2,'must roll back',0)"),
        |_, _| Err(rusqlite::Error::InvalidQuery),
    );
    assert!(failure.is_err());
    assert_eq!(source.count("parent"), 1);
    assert_eq!(source.count("pending"), 1);
    let nested = write(&mut source, "nested", "SAVEPOINT nested; INSERT INTO parent VALUES(2,'nested rollback',0); ROLLBACK TO nested; RELEASE nested; INSERT INTO composite VALUES('kept',1,NULL)")?;
    assert!(!native::inspect(&nested)?
        .iter()
        .any(|row| serde_json::to_value(row).unwrap()["table"] == "parent"));
    observations.push(observation(
        "mobile-pending-and-savepoint-rollback",
        json!({"parentRows":source.count("parent")}),
    ));

    let mut rejected = Replica::open(None, true)?;
    let bad_commit = write(&mut rejected, "orphan", "INSERT INTO cycle VALUES(1,999)");
    assert!(bad_commit.is_err());
    assert_eq!(rejected.count("cycle"), 0);
    assert_eq!(rejected.count("pending"), 0);
    observations.push(observation(
        "mobile-deferred-commit-rolls-back-pending",
        json!({}),
    ));

    let mut invalid_sender = Replica::open(None, true)?;
    invalid_sender
        .db
        .execute_batch("DROP TRIGGER parent_guard")?;
    let invalid = write(
        &mut invalid_sender,
        "invalid",
        "INSERT INTO parent VALUES(1,'forbidden',0)",
    )?;
    assert_ne!(rejected.receive("invalid", &invalid)?.status, 0);
    assert_eq!(rejected.count("parent"), 0);
    assert_eq!(rejected.count("receipts"), 0);
    assert_eq!(rejected.count("inbox"), 1);
    observations.push(observation(
        "mobile-receiver-keeps-guard-and-pending-input",
        json!({}),
    ));

    // Warm the cached statement before installing the scoped read observer.
    {
        let mut query = target
            .db
            .prepare_cached("SELECT count(*) FROM parent_children")?;
        assert_eq!(query.query_row([], |row| row.get::<_, i64>(0))?, 1);
    }
    let (rows, dependencies) = native::read_dependencies(
        &mut target.db,
        |_| rusqlite::hooks::Authorization::Allow,
        |connection| {
            connection
                .prepare_cached("SELECT count(*) FROM parent_children")?
                .query_row([], |row| row.get::<_, i64>(0))
        },
    )?;
    assert_eq!(rows, 1);
    assert!(dependencies.contains(&"main.parent".into()));
    assert!(dependencies.contains(&"main.child".into()));
    let denied = native::read_dependencies(
        &mut target.db,
        |context| match context.action {
            rusqlite::hooks::AuthAction::Read {
                table_name: "typed",
                ..
            } => rusqlite::hooks::Authorization::Deny,
            _ => rusqlite::hooks::Authorization::Allow,
        },
        |connection| {
            connection.query_row("SELECT count(*) FROM typed", [], |row| row.get::<_, i64>(0))
        },
    );
    assert!(denied.is_err());
    assert_eq!(target.count("typed"), 0);
    observations.push(observation(
        "mobile-cached-query-dependencies-preserve-policy",
        json!({"dependencies":dependencies}),
    ));

    let deletion = write(&mut source, "delete", "DELETE FROM parent WHERE id=1")?;
    assert_eq!(target.receive("delete", &deletion)?.status, 0);
    for table in ["parent", "child", "fact_event"] {
        assert_eq!(target.count(table), 0);
    }
    assert_eq!(
        target
            .db
            .query_row("PRAGMA foreign_keys", [], |row| row.get::<_, i64>(0))?,
        1
    );
    assert_eq!(
        target
            .db
            .prepare("PRAGMA foreign_key_check")?
            .query([])?
            .next()?
            .is_none(),
        true
    );
    fs::write(output.join("mobile-delete.changeset"), &deletion)?;
    observations.push(observation(
        "mobile-cascade-with-constraints-enabled",
        json!({}),
    ));

    for runtime in ["node", "electron"] {
        let typed = fs::read(output.join(format!("{runtime}-typed.changeset")))?;
        let rows = native::inspect(&typed)?;
        fs::write(
            output.join(format!("mobile-inspects-{runtime}.json")),
            serde_json::to_vec_pretty(&rows)?,
        )?;
        let mut imported = Replica::open(None, true)?;
        assert_eq!(imported.receive("typed", &typed)?.status, 0);
        assert_eq!(
            imported
                .db
                .query_row("SELECT integer_value FROM typed WHERE id=1", [], |row| row
                    .get::<_, i64>(
                    0
                ))?,
            9223372036854775806
        );
        assert_eq!(
            imported
                .db
                .query_row("SELECT text_value FROM typed WHERE id=1", [], |row| row
                    .get::<_, String>(
                    0
                ))?,
            "中文\0🙂e\u{301}"
        );
        assert_eq!(
            imported.db.query_row(
                "SELECT length(blob_value) FROM typed WHERE id=2",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            0
        );
        let update = write(
            &mut imported,
            "update",
            "UPDATE typed SET text_value=NULL WHERE id=1",
        )?;
        fs::write(
            output.join(format!("mobile-updates-{runtime}.changeset")),
            update,
        )?;

        let initial = fs::read(output.join(format!("{runtime}-initial.changeset")))?;
        let delete = fs::read(output.join(format!("{runtime}-delete.changeset")))?;
        let mut relation_target = Replica::open(None, true)?;
        assert_eq!(relation_target.receive("initial", &initial)?.status, 0);
        assert_eq!(relation_target.receive("delete", &delete)?.status, 0);
        assert_eq!(relation_target.count("parent"), 0);
        observations.push(observation(
            &format!("{runtime}-to-mobile-types-and-cascade"),
            json!({"reverseUpdate":format!("mobile-updates-{runtime}.changeset")}),
        ));
    }

    let base = write(
        &mut source,
        "unique-base",
        "INSERT INTO swapping VALUES(1,'a'),(2,'b')",
    )?;
    assert_eq!(target.receive("unique-base", &base)?.status, 0);
    let swap = write(&mut source, "unique-swap", "UPDATE swapping SET token='temporary' WHERE id=1; UPDATE swapping SET token='a' WHERE id=2; UPDATE swapping SET token='b' WHERE id=1")?;
    let result = target.receive("unique-swap", &swap)?;
    let swap_applied = result.status == 0;
    assert_eq!(
        target
            .db
            .query_row("SELECT token FROM swapping WHERE id=1", [], |row| row
                .get::<_, String>(0))?,
        if swap_applied { "b" } else { "a" }
    );
    assert_eq!(
        target
            .db
            .query_row("SELECT token FROM swapping WHERE id=2", [], |row| row
                .get::<_, String>(0))?,
        if swap_applied { "a" } else { "b" }
    );
    observations.push(json!({"name":"mobile-unique-value-swap","outcome":if swap_applied { "verified" } else { "admission-gap" },"detail":result}));

    unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite_vec::sqlite3_vec_init as *const (),
        )));
    }
    let compatibility = Replica::open(None, true)?;
    compatibility.db.execute_batch("CREATE VIRTUAL TABLE fts USING fts5(body); INSERT INTO fts VALUES('native mobile compatibility')")?;
    assert_eq!(
        compatibility.db.query_row(
            "SELECT count(*) FROM fts WHERE fts MATCH 'compatibility'",
            [],
            |row| row.get::<_, i64>(0)
        )?,
        1
    );
    assert_eq!(
        compatibility
            .db
            .query_row("SELECT vec_distance_L2('[3,4]','[0,0]')", [], |row| row
                .get::<_, f64>(0))?,
        5.0
    );
    let main_sql = fs::read_to_string(
        output
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("packages/db-schema/schema/main.sql"),
    )?;
    let schema = Connection::open_in_memory()?;
    schema.execute_batch(&main_sql)?;
    assert!(schema
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_none());
    let sqlite: String = compatibility
        .db
        .query_row("SELECT sqlite_version()", [], |row| row.get(0))?;
    let vec: String = compatibility
        .db
        .query_row("SELECT vec_version()", [], |row| row.get(0))?;
    observations.push(observation(
        "mobile-fts-vector-and-real-tau-schema",
        json!({"sqlite":sqlite,"vec":vec}),
    ));

    let crash_file = output.join("mobile-crash.changeset");
    fs::write(&crash_file, &initial)?;
    let mut exit_codes = Vec::new();
    for kind in ["write", "receive"] {
        for stage in ["afterRows", "beforeCommit"] {
            let filename = output.join(format!(
                "mobile-crash-{kind}-{stage}-{}.db",
                std::process::id()
            ));
            if filename.exists() {
                return Err(format!("Crash fixture already exists: {}", filename.display()).into());
            }
            drop(Replica::open(Some(&filename), true)?);
            let code = std::process::Command::new(std::env::current_exe()?)
                .args(["--crash", kind])
                .arg(&filename)
                .arg(stage)
                .arg(&crash_file)
                .status()?
                .code();
            assert_eq!(code, Some(if kind == "write" { 83 } else { 84 }));
            exit_codes.push(code);
            let mut recovered = Replica::open(Some(&filename), false)?;
            assert_eq!(recovered.count("parent"), 0);
            assert_eq!(recovered.count("pending"), 0);
            assert_eq!(recovered.count("receipts"), 0);
            if kind == "receive" {
                assert_eq!(recovered.count("inbox"), 1);
                assert_eq!(recovered.receive("crash", &initial)?.status, 0);
                assert_eq!(recovered.count("parent"), 1);
            }
            assert_eq!(
                recovered
                    .db
                    .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))?,
                "ok"
            );
        }
    }
    observations.push(observation(
        "mobile-real-process-crashes-and-retry",
        json!({"exitCodes":exit_codes}),
    ));
    let report = json!({"runtime":"rusqlite","runId":std::env::var("TAU_NATIVE_RUN_ID").ok(),"sqlite":sqlite,"vec":vec,"observations":observations,"admitted":observations.iter().all(|row|row["outcome"]=="verified"),"tauriFactoryIntegrated":false});
    fs::write(
        output.join("mobile-results.json"),
        serde_json::to_vec_pretty(&report)?,
    )?;
    println!(
        "{}",
        json!({"runtime":"rusqlite","sqlite":sqlite,"observations":observations.len()})
    );
    Ok(())
}
