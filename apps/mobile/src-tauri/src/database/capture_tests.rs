use super::*;

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!(
        "../../../../../packages/db-schema/schema/main.sql"
    ))
    .unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;INSERT INTO library_identity VALUES(1,'source','baseline',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1);
      CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL,bytes BLOB,wide INTEGER);
      CREATE TABLE related(id INTEGER PRIMARY KEY AUTOINCREMENT,fact_id INTEGER NOT NULL REFERENCES facts(id) DEFERRABLE INITIALLY DEFERRED,tag TEXT NOT NULL);
      INSERT INTO facts VALUES(1,'original',x'CAFE',9223372036854775806);").unwrap();
    db
}
fn configuration() -> CaptureConfiguration {
    CaptureConfiguration {
        source_id: "source".into(),
        generation: "generation".into(),
        epoch: "epoch".into(),
        actor: "native".into(),
        profile_hash: "a".repeat(64),
        tables: vec!["facts".into(), "related".into()],
    }
}
fn batch(db: &Connection, id: i64) -> Vec<u8> {
    let parts = db
        .prepare("SELECT bytes,sha256 FROM replica_capture_parts WHERE batch_id=?1 ORDER BY part")
        .unwrap()
        .query_map([id], |row| {
            Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, String>(1)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    let mut bytes = Vec::new();
    for (part, digest) in parts {
        assert_eq!(format!("{:x}", Sha256::digest(&part)), digest);
        bytes.extend(part);
    }
    let (length, parts, digest): (usize, usize, String) = db
        .query_row(
            "SELECT byte_length,part_count,payload_hash FROM replica_capture_batches WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(length, bytes.len());
    assert_eq!(parts, length.div_ceil(PART_BYTES));
    assert_eq!(digest, format!("{:x}", Sha256::digest(&bytes)));
    bytes
}
fn count(db: &Connection) -> i64 {
    db.query_row("SELECT count(*) FROM replica_capture_batches", [], |r| {
        r.get(0)
    })
    .unwrap()
}

#[test]
fn transaction_and_fragment_journal_commit_atomically_and_replay_original_types() {
    let mut source = database();
    let target = database();
    configure(&mut source, &configuration()).unwrap();
    let tx = transaction(&source).unwrap();
    tx.execute(
        "UPDATE facts SET label='new',bytes=?1 WHERE id=1",
        [vec![7; PART_BYTES * 3 + 13]],
    )
    .unwrap();
    tx.execute("INSERT INTO related VALUES(71,1,'linked')", [])
        .unwrap();
    let original_insert = tx.last_insert_rowid();
    tx.commit().unwrap();
    assert_eq!(source.last_insert_rowid(), original_insert);
    assert_eq!(count(&source), 1);
    let bytes = batch(&source, 1);
    target.execute_batch("BEGIN IMMEDIATE").unwrap();
    let applied = super::super::replica_native::apply(&target, &bytes).unwrap();
    target.execute_batch("COMMIT").unwrap();
    assert_eq!(applied.status, rusqlite::ffi::SQLITE_OK);
    let read = |db: &Connection| {
        db.query_row("SELECT label,bytes,wide FROM facts WHERE id=1", [], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Vec<u8>>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .unwrap()
    };
    assert_eq!(read(&source), read(&target));
    assert_eq!(read(&target).2, 9223372036854775806);
    let tx = transaction(&source).unwrap();
    tx.execute("UPDATE facts SET label='rolled back' WHERE id=1", [])
        .unwrap();
    tx.rollback().unwrap();
    assert_eq!(count(&source), 1);
    let tx = transaction(&source).unwrap();
    tx.execute("UPDATE facts SET label='new' WHERE id=1", [])
        .unwrap();
    tx.commit().unwrap();
    assert_eq!(count(&source), 1);
}
#[test]
fn capture_write_or_final_commit_failure_rolls_back_business_and_retains_previous_batches() {
    let mut db = database();
    configure(&mut db, &configuration()).unwrap();
    db.execute_batch("CREATE TEMP TRIGGER fail_capture BEFORE INSERT ON main.replica_capture_parts BEGIN SELECT RAISE(ABORT,'capture part fault');END").unwrap();
    let tx = transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='failed'", []).unwrap();
    assert!(tx
        .commit()
        .unwrap_err()
        .to_string()
        .contains("capture part fault"));
    assert_eq!(count(&db), 0);
    assert_eq!(
        db.query_row("SELECT label FROM facts", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "original"
    );
    db.execute_batch("DROP TRIGGER fail_capture").unwrap();
    let tx = transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='accepted'", []).unwrap();
    tx.commit().unwrap();
    let original = batch(&db, 1);
    let tx = transaction(&db).unwrap();
    tx.execute("INSERT INTO related VALUES(1,999,'missing parent')", [])
        .unwrap();
    assert!(tx.commit().is_err());
    assert_eq!(count(&db), 1);
    assert_eq!(batch(&db, 1), original);
    assert!(!db
        .prepare("SELECT 1 FROM related")
        .unwrap()
        .exists([])
        .unwrap());
}
#[test]
fn savepoint_rollback_keeps_only_committed_net_changes() {
    let mut db = database();
    configure(&mut db, &configuration()).unwrap();
    let tx = transaction(&db).unwrap();
    tx.execute_batch(
        "SAVEPOINT nested;UPDATE facts SET label='not accepted';ROLLBACK TO nested;RELEASE nested",
    )
    .unwrap();
    tx.execute("INSERT INTO related VALUES(2,1,'accepted')", [])
        .unwrap();
    tx.commit().unwrap();
    let bytes = batch(&db, 1);
    let changes = super::super::replica_native::inspect(&bytes).unwrap();
    let raw = serde_json::to_value(changes).unwrap();
    assert_eq!(raw.as_array().unwrap().len(), 1);
    assert_eq!(raw[0]["table"], "related");
    let tx = transaction(&db).unwrap();
    tx.execute("INSERT INTO facts(id,label)VALUES(2,'ephemeral')", [])
        .unwrap();
    tx.execute("DELETE FROM facts WHERE id=2", []).unwrap();
    tx.commit().unwrap();
    assert_eq!(count(&db), 1);
}

#[test]
fn separate_persistent_connections_share_one_durable_capture_order_after_busy_retry() {
    let path = std::env::temp_dir().join(format!("tau-native-capture-{}.db", uuid::Uuid::new_v4()));
    let mut first = Connection::open(&path).unwrap();
    first
        .execute_batch(include_str!(
            "../../../../../packages/db-schema/schema/main.sql"
        ))
        .unwrap();
    first.execute_batch("PRAGMA foreign_keys=ON;INSERT INTO library_identity VALUES(1,'source','baseline',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1);CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL);CREATE TABLE related(id INTEGER PRIMARY KEY AUTOINCREMENT,fact_id INTEGER NOT NULL REFERENCES facts(id),tag TEXT NOT NULL);INSERT INTO facts VALUES(1,'initial')").unwrap();
    configure(&mut first, &configuration()).unwrap();
    let second = Connection::open(&path).unwrap();
    let a = transaction(&first).unwrap();
    a.execute("UPDATE facts SET label='first'", []).unwrap();
    let b = transaction(&second).unwrap();
    assert!(b
        .execute("UPDATE facts SET label='stale writer'", [])
        .is_err());
    drop(b);
    a.commit().unwrap();
    let b = transaction(&second).unwrap();
    b.execute("UPDATE facts SET label='second'", []).unwrap();
    b.commit().unwrap();
    assert_eq!(count(&first), 2);
    assert_eq!(
        first
            .query_row("SELECT label FROM facts", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "second"
    );
    let one = batch(&first, 1);
    let two = batch(&second, 2);
    assert_ne!(one, two);
    drop(second);
    drop(first);
    let reopened = Connection::open(&path).unwrap();
    assert_eq!(batch(&reopened, 1), one);
    assert_eq!(batch(&reopened, 2), two);
    reopened
        .execute_batch("PRAGMA foreign_keys=ON;DELETE FROM replica_capture_batches WHERE id=2")
        .unwrap();
    drop(reopened);
    let reopened = Connection::open(&path).unwrap();
    let tx = transaction(&reopened).unwrap();
    tx.execute("UPDATE facts SET label='third after reopen'", [])
        .unwrap();
    tx.commit().unwrap();
    assert!(
        reopened
            .query_row("SELECT max(id) FROM replica_capture_batches", [], |row| row
                .get::<_, i64>(0))
            .unwrap()
            > 2
    );
    assert_eq!(batch(&reopened, 1), one);
    drop(reopened);
    assert!(path.starts_with(std::env::temp_dir()));
    std::fs::remove_file(path).unwrap();
}
#[test]
fn stale_generation_schema_and_pending_capture_configuration_cannot_silently_change_scope() {
    let mut db = database();
    let config = configuration();
    configure(&mut db, &config).unwrap();
    let changes = db.total_changes();
    configure(&mut db, &config).unwrap();
    assert_eq!(changes, db.total_changes());
    let tx = transaction(&db).unwrap();
    tx.execute("UPDATE facts SET label='captured'", []).unwrap();
    tx.commit().unwrap();
    let mut changed = config.clone();
    changed.actor = "another-actor".into();
    assert!(configure(&mut db, &changed)
        .unwrap_err()
        .to_string()
        .contains("REPLICA_CAPTURE_PENDING"));
    db.execute(
        "UPDATE schema_meta SET value='new-generation' WHERE key='local_generation'",
        [],
    )
    .unwrap();
    assert!(transaction(&db)
        .err()
        .unwrap()
        .to_string()
        .contains("DATABASE_REPLACED"));
    db.execute(
        "UPDATE schema_meta SET value='generation' WHERE key='local_generation'",
        [],
    )
    .unwrap();
    db.execute_batch("ALTER TABLE facts ADD COLUMN extra TEXT")
        .unwrap();
    assert!(transaction(&db)
        .err()
        .unwrap()
        .to_string()
        .contains("MIGRATION_REQUIRED"));
    assert_eq!(count(&db), 1);
}

#[test]
#[ignore = "requires isolated persistent database and serialized native capture requests"]
fn native_capture_ports() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::json;
    use std::io::BufRead;
    let path = std::path::PathBuf::from(std::env::var("TAU_NATIVE_CAPTURE_DB").unwrap());
    let mut db = super::super::main_connection::MainConnection::open(&path).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    for line in std::io::stdin().lock().lines() {
        let input: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
        if input["action"] == "stop" {
            break;
        }
        let result: Result<serde_json::Value, String> = (|| match input["action"]
            .as_str()
            .ok_or("action missing")?
        {
            "observe" => {
                let scope: super::super::capture_exchange::CaptureScope =
                    serde_json::from_value(input["scope"].clone()).map_err(|e| e.to_string())?;
                verify_configuration(&db, &scope.configuration)?;
                let pending: bool = db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM replica_capture_batches)",
                        [],
                        |row| row.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                super::super::replica_commit::token(&db)
                    .map(|value| json!({"stamp":value,"pending":pending}))
            }
            "snapshot" => {
                let (stamp, image) = super::super::replica_commit::snapshot(&db)?;
                Ok(json!({"stamp":stamp,"image":STANDARD.encode(image)}))
            }
            "endpoint" => {
                let request =
                    serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?;
                let reply = super::super::replica_exchange::execute(&db, &request)?;
                if input["crashAfter"] == true && reply.value["applied"] == true {
                    std::process::exit(95);
                }
                Ok(reply.value)
            }
            "tail" => {
                let request =
                    serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?;
                let tx = db.transaction().map_err(|e| e.to_string())?;
                serde_json::to_value(super::super::capture_exchange::tail(&tx, &request)?)
                    .map_err(|e| e.to_string())
            }
            "inverse" => {
                let scope: super::super::capture_exchange::CaptureScope =
                    serde_json::from_value(input["scope"].clone()).map_err(|e| e.to_string())?;
                let receipt =
                    serde_json::from_value(input["receipt"].clone()).map_err(|e| e.to_string())?;
                Ok(json!(STANDARD.encode(
                    super::super::capture_exchange::inverse(&db, &receipt, &scope)?
                )))
            }
            "convert" => {
                let scope =
                    serde_json::from_value(input["scope"].clone()).map_err(|e| e.to_string())?;
                let receipts: Vec<super::super::capture_exchange::CaptureReceipt> =
                    serde_json::from_value(input["receipts"].clone()).map_err(|e| e.to_string())?;
                let bytes = STANDARD
                    .decode(input["bytes"].as_str().ok_or("metadata bytes missing")?)
                    .map_err(|e| e.to_string())?;
                let result = super::super::capture_exchange::commit(
                    &db,
                    &scope,
                    input["expected"].as_str().ok_or("stamp missing")?,
                    &bytes,
                    &receipts,
                )?;
                if input["crashAfter"] == true && result.is_some() {
                    std::process::exit(94);
                }
                Ok(json!(result))
            }
            "failConversion" => {
                db.execute_batch("CREATE TEMP TRIGGER fail_conversion BEFORE DELETE ON main.replica_capture_batches BEGIN SELECT RAISE(ABORT,'native conversion fault');END").map_err(|e|e.to_string())?;
                Ok(json!(true))
            }
            "resumeConversion" => {
                db.execute_batch("DROP TRIGGER fail_conversion")
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "crashConversion" => {
                db.create_scalar_function(
                    "tau_conversion_abort",
                    0,
                    rusqlite::functions::FunctionFlags::SQLITE_UTF8,
                    |_| -> rusqlite::Result<i64> { std::process::exit(94) },
                )
                .map_err(|e| e.to_string())?;
                db.execute_batch("CREATE TEMP TRIGGER crash_conversion BEFORE DELETE ON main.replica_capture_batches BEGIN SELECT tau_conversion_abort();END").map_err(|e|e.to_string())?;
                Ok(json!(true))
            }
            "write" => {
                let tx = transaction(&db).map_err(|e| e.to_string())?;
                tx.execute_batch(input["sql"].as_str().ok_or("fixture SQL missing")?)
                    .map_err(|e| e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "unmanaged" => {
                db.execute_batch(input["sql"].as_str().ok_or("fixture SQL missing")?)
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "business" => {
                let zone = super::super::calendar_time::CalendarTimeZone(chrono_tz::UTC);
                let result = match input["kind"].as_str().ok_or("business kind missing")? {
                    "directory" => super::super::plugin_directories::write(
                        &mut db,
                        "capture-business",
                        &input["request"],
                    ),
                    "todo" => super::super::plugin_tasks::write_todo(
                        &mut db,
                        "capture-business",
                        &input["request"],
                        zone,
                        &std::collections::HashMap::new(),
                    ),
                    "calendar" => super::super::plugin_tasks::write_calendar(
                        &mut db,
                        "capture-business",
                        &input["request"],
                        zone,
                    ),
                    "readTodo" => super::super::plugin_schedule_data::get(
                        &db,
                        "todo",
                        input["id"].as_str().ok_or("todo id missing")?,
                        zone,
                        &std::collections::HashMap::new(),
                    ),
                    "readEvent" => super::super::plugin_schedule_data::get(
                        &db,
                        "event",
                        input["id"].as_str().ok_or("event id missing")?,
                        zone,
                        &std::collections::HashMap::new(),
                    ),
                    "plugin" => super::super::write_plugin_data_in(
                        &mut db,
                        "capture-fixture",
                        "capture-business",
                        &input["request"],
                    ),
                    "pluginKv" => {
                        let request = &input["request"];
                        super::super::plugin_kv::write_value(
                            &db,
                            request["pluginId"].as_str().ok_or("plugin absent")?,
                            request["key"].as_str().ok_or("key absent")?,
                            request.get("value").cloned(),
                            request["remove"] == true,
                        )?;
                        Ok(json!(true))
                    }
                    "pluginOwn" => {
                        let plugin = input["pluginId"].as_str().unwrap_or("capture-business");
                        let request = &input["request"];
                        let tx = db.transaction().map_err(|e| e.to_string())?;
                        let value = if request["method"]
                            .as_str()
                            .is_some_and(|method| method.starts_with("record."))
                        {
                            super::super::plugin_records::write(&tx, plugin, request)?
                        } else {
                            super::super::plugin_entities::write(&tx, plugin, request)?
                        };
                        tx.commit().map_err(|e| e.to_string())?;
                        Ok(value)
                    }
                    "readPluginRecord" => super::super::plugin_records::read(
                        &db,
                        input["pluginId"].as_str().unwrap_or("capture-business"),
                        &input["request"],
                        "capture-fixture",
                    ),
                    "flashcard" => super::super::flashcard::plugin_call(
                        &mut db,
                        input["method"].as_str().ok_or("flashcard method missing")?,
                        input["request"].clone(),
                    ),
                    "flashcardReview" => {
                        serde_json::to_value(super::super::flashcard::submit_review(
                            &mut db,
                            serde_json::from_value(input["request"].clone())
                                .map_err(|e| e.to_string())?,
                        )?)
                        .map_err(|e| e.to_string())
                    }
                    "diary" => serde_json::to_value(super::super::diary::upsert_entry(
                        &mut db,
                        serde_json::from_value(input["request"].clone())
                            .map_err(|e| e.to_string())?,
                    )?)
                    .map_err(|e| e.to_string()),
                    "deleteDiary" => super::super::diary::delete_entry(
                        &mut db,
                        input["request"]["id"].as_i64().ok_or("diary id missing")?,
                    )
                    .map(|id| json!(id)),
                    "diaryTag" => serde_json::to_value(super::super::diary::upsert_tag_setting(
                        &mut db,
                        input["request"]["name"]
                            .as_str()
                            .ok_or("tag name missing")?,
                        input["request"]["color"]
                            .as_str()
                            .ok_or("tag color missing")?,
                    )?)
                    .map_err(|e| e.to_string()),
                    "statement" => db
                        .execute(input["sql"].as_str().ok_or("statement missing")?, [])
                        .map(|changed| json!(changed))
                        .map_err(|e| e.to_string()),
                    "transaction" => {
                        let tx = db.transaction().map_err(|e| e.to_string())?;
                        tx.execute_batch(input["sql"].as_str().ok_or("transaction input missing")?)
                            .map_err(|e| e.to_string())?;
                        tx.commit().map_err(|e| e.to_string())?;
                        Ok(json!(true))
                    }
                    _ => Err("unknown business kind".into()),
                };
                if result.is_ok() && input["crashAfter"] == true {
                    std::process::exit(93);
                }
                result
            }
            "importResource" => {
                let scope: crate::library_resources::ResourceScope =
                    serde_json::from_value(input["scope"].clone()).map_err(|e| e.to_string())?;
                let root = path
                    .parent()
                    .ok_or("fixture root missing")?
                    .join("resource-cache");
                let source = crate::library_resources::scope(&db, &scope)?;
                let manifest = crate::replica_resource_files::import(
                    &root,
                    std::path::Path::new(input["path"].as_str().ok_or("resource path missing")?),
                    &|| Ok(()),
                )?;
                crate::library_resources::remember(
                    &mut db,
                    &scope,
                    &source,
                    &manifest,
                    &crate::replica_resource_files::file_path(&root, &manifest),
                    true,
                )?;
                if input["crashAfter"] == true {
                    std::process::exit(93);
                }
                Ok(json!(format!("tau-resource:{}", manifest.root_hash)))
            }
            "libraryResource" => {
                use crate::library_resources::{self, ResourceAction, ResourceRequest};
                let request: ResourceRequest =
                    serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?;
                if request.scope.expected_database_name != "library" {
                    return Err("DATABASE_REPLACED: resource fixture scope changed".into());
                }
                let source = library_resources::scope(&db, &request.scope)?;
                let root = path
                    .parent()
                    .ok_or("fixture root missing")?
                    .join("resource-cache");
                let manifest = library_resources::read_manifest(&db, &request.reference)?
                    .ok_or("RESOURCE_PENDING: fixture manifest absent")?;
                let check = || Ok(());
                match request.action {
                    ResourceAction::Resolve => {
                        if !crate::replica_resource_files::assemble(&root, &manifest, &check)? {
                            db.execute(
                                "DELETE FROM resource_local_files WHERE blob_id=?1",
                                [&manifest.root_hash],
                            )
                            .map_err(|e| e.to_string())?;
                            return Ok(serde_json::Value::Null);
                        }
                        let file = crate::replica_resource_files::file_path(&root, &manifest);
                        library_resources::remember(
                            &mut db,
                            &request.scope,
                            &source,
                            &manifest,
                            &file,
                            false,
                        )?;
                        if input["crashAfter"] == true {
                            std::process::exit(96);
                        }
                        Ok(json!(file.to_string_lossy()))
                    }
                    ResourceAction::ReadChunk => Ok(crate::replica_resource_files::recover_chunk(
                        &root,
                        &manifest,
                        request.chunk.ok_or("chunk absent")?,
                        &check,
                    )?
                    .map(|bytes| json!(STANDARD.encode(bytes)))
                    .unwrap_or(serde_json::Value::Null)),
                    ResourceAction::InstallChunk => {
                        let part = manifest
                            .chunks
                            .get(request.chunk.ok_or("chunk absent")?)
                            .ok_or("chunk out of bounds")?;
                        let raw = request.bytes.ok_or("chunk bytes absent")?;
                        if raw.len() > (crate::chunked_sync::protocol().chunk_bytes / 3 + 1) * 4 {
                            return Err("chunk budget exceeded".into());
                        }
                        let bytes = STANDARD.decode(raw).map_err(|e| e.to_string())?;
                        crate::replica_resource_files::install_chunk(&root, part, &bytes, &check)?;
                        if input["crashAfter"] == true {
                            std::process::exit(96);
                        }
                        Ok(json!(true))
                    }
                    ResourceAction::Prepare => {
                        Err("fixture imports use managed resource preparation".into())
                    }
                }
            }
            "configure" => {
                configure(
                    &mut db,
                    &serde_json::from_value(input["configuration"].clone())
                        .map_err(|e| e.to_string())?,
                )
                .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "readContent" => super::super::resource_input_read(
                &db,
                input["id"].as_i64().ok_or("content id missing")?,
            ),
            "preparationPage" => {
                let payload: super::super::content_preparation::ContentPreparationPagePayload =
                    serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?;
                if payload.expected_database_name != "library" {
                    return Err("DATABASE_REPLACED: preparation fixture scope changed".into());
                }
                serde_json::to_value(super::super::content_preparation::read_page(&db, &payload)?)
                    .map_err(|e| e.to_string())
            }
            "prepareHistory" | "readHistoryCache" | "writeHistoryCache" => {
                let cache = path
                    .parent()
                    .ok_or("fixture root missing")?
                    .join("history-cache.db");
                let mut connection = Connection::open(&cache).map_err(|e| e.to_string())?;
                connection
                    .execute_batch(include_str!(
                        "../../../../../packages/db-schema/schema/collaboration.sql"
                    ))
                    .map_err(|e| e.to_string())?;
                crate::content_history::prepare(&connection).map_err(|e| e.to_string())?;
                if input["action"] == "readHistoryCache" {
                    return crate::collaboration::read_cache(
                        &mut connection,
                        input["id"].as_str().ok_or("cache id missing")?,
                    );
                }
                if input["action"] == "writeHistoryCache" {
                    let payload = serde_json::from_value(input["payload"].clone())
                        .map_err(|e| e.to_string())?;
                    let revision = if input["snapshot"] == true {
                        crate::collaboration::write_cache_snapshot(&mut connection, payload)?
                    } else {
                        crate::collaboration::write_cache_update(&mut connection, payload)?
                    };
                    return Ok(json!(revision));
                }
                drop(connection);
                let payload =
                    serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?;
                serde_json::to_value(crate::history_preparation::prepare(
                    &mut db, &cache, &payload,
                )?)
                .map_err(|e| e.to_string())
            }
            "readHistoryResources" => {
                let scope =
                    serde_json::from_value(input["scope"].clone()).map_err(|e| e.to_string())?;
                serde_json::to_value(crate::history_resources::read_candidate(&mut db, &scope)?)
                    .map_err(|e| e.to_string())
            }
            "commitHistoryResources" => {
                let request =
                    serde_json::from_value(input["request"].clone()).map_err(|e| e.to_string())?;
                crate::history_resources::commit(&mut db, &request)?;
                Ok(json!(true))
            }
            "armCrash" => {
                db.create_scalar_function(
                    "tau_capture_abort",
                    0,
                    rusqlite::functions::FunctionFlags::SQLITE_UTF8,
                    |_| -> rusqlite::Result<i64> { std::process::exit(93) },
                )
                .map_err(|e| e.to_string())?;
                db.execute_batch("CREATE TEMP TRIGGER crash_capture BEFORE UPDATE ON main.replica_capture_batches BEGIN SELECT tau_capture_abort();END").map_err(|e|e.to_string())?;
                Ok(json!(true))
            }
            "updateContent" => {
                super::super::update_content_snapshot(
                    &mut db,
                    &serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?,
                    "library",
                )?;
                if input["crashAfter"] == true {
                    std::process::exit(93);
                }
                Ok(json!(true))
            }
            "reopen" => {
                db = super::super::main_connection::MainConnection::open(&path)
                    .map_err(|e| e.to_string())?;
                db.execute_batch("PRAGMA foreign_keys=ON")
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "fail" => {
                db.execute_batch("CREATE TEMP TRIGGER fail_capture BEFORE INSERT ON main.replica_capture_parts BEGIN SELECT RAISE(ABORT,'native capture fault');END").map_err(|e|e.to_string())?;
                Ok(json!(true))
            }
            "resume" => {
                db.execute_batch("DROP TRIGGER fail_capture")
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "batch" => Ok(json!(
                STANDARD.encode(batch(&db, input["id"].as_i64().ok_or("batch id missing")?))
            )),
            _ => Err("unknown native capture action".into()),
        })();
        println!(
            "TAU_NATIVE_CAPTURE_REPLY:{}",
            match result {
                Ok(value) => json!({"ok":value}),
                Err(error) => json!({"error":error}),
            }
        );
        std::io::stdout().flush().unwrap();
    }
}
