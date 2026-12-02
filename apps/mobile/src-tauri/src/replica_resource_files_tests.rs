use super::*;
use crate::library_resources::{self, ResourceScope};
use rusqlite::Connection;
use serde_json::json;
use std::cell::Cell;

struct Directory(PathBuf);
impl Directory {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("tau-native-resource-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(path.join("resources")).unwrap();
        Self(path)
    }
}
impl Drop for Directory {
    fn drop(&mut self) {
        assert!(self.0.starts_with(std::env::temp_dir()));
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn check() -> Result<(), String> {
    Ok(())
}
fn db() -> (Connection, ResourceScope) {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!(
        "../../../../packages/db-schema/schema/main.sql"
    ))
    .unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;INSERT INTO library_identity VALUES(1,'library','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1)").unwrap();
    (
        db,
        ResourceScope {
            expected_database_name: "library".into(),
            expected_generation: "generation".into(),
            expected_source_id: Some("library".into()),
        },
    )
}

#[test]
fn immutable_import_survives_same_path_overwrite_and_corrupt_files_recover_from_chunks() {
    let dir = Directory::new();
    let root = dir.0.join("cache");
    let source = dir.0.join("resources/photo");
    let mut bytes = vec![5; protocol().chunk_bytes + 29];
    bytes[protocol().chunk_bytes] = 9;
    fs::write(&source, &bytes).unwrap();
    let first = import(&root, &source, &check).unwrap();
    assert!(verify(&root, &first, &check).unwrap());
    assert_eq!(fs::read(file_path(&root, &first)).unwrap(), bytes);
    bytes[0] = 7;
    fs::write(&source, &bytes).unwrap();
    let second = import(&root, &source, &check).unwrap();
    assert_ne!(first.root_hash, second.root_hash);
    assert_eq!(fs::read(file_path(&root, &first)).unwrap()[0], 5);
    fs::write(file_path(&root, &second), vec![0; bytes.len()]).unwrap();
    assert!(!verify(&root, &second, &check).unwrap());
    assert!(assemble(&root, &second, &check).unwrap());
    assert_eq!(fs::read(file_path(&root, &second)).unwrap(), bytes);
    fs::remove_file(chunk_path(&root, &second.chunks[0].sha256)).unwrap();
    assert!(recover_chunk(&root, &second, 0, &check).unwrap().is_some());
    assert!(read_chunk(&root, &second.chunks[0], &check)
        .unwrap()
        .is_some());
}

#[test]
fn cancellation_missing_parts_and_bad_bytes_keep_verified_parts_for_retry() {
    let dir = Directory::new();
    let root = dir.0.join("cache");
    let source = dir.0.join("resources/media");
    fs::write(&source, vec![3; protocol().chunk_bytes + 3]).unwrap();
    let calls = Cell::new(0);
    assert!(import(&root, &source, &|| {
        let n = calls.get() + 1;
        calls.set(n);
        if n > 15 {
            Err("cancelled".into())
        } else {
            Ok(())
        }
    })
    .unwrap_err()
    .contains("cancelled"));
    assert_eq!(fs::read_dir(root.join("blobs")).unwrap().count(), 0);
    let manifest = import(&root, &source, &check).unwrap();
    let raw = serde_json::to_value(&manifest).unwrap().to_string();
    assert_eq!(
        super::manifest(&raw, &manifest.root_hash)
            .unwrap()
            .root_hash,
        manifest.root_hash
    );
    fs::remove_file(file_path(&root, &manifest)).unwrap();
    let chunk = &manifest.chunks[1];
    let part = read_chunk(&root, chunk, &check).unwrap().unwrap();
    fs::remove_file(chunk_path(&root, &chunk.sha256)).unwrap();
    assert!(!assemble(&root, &manifest, &check).unwrap());
    assert!(install_chunk(&root, chunk, b"bad", &check)
        .unwrap_err()
        .contains("校验失败"));
    assert!(read_chunk(&root, &manifest.chunks[0], &check)
        .unwrap()
        .is_some());
    install_chunk(&root, chunk, &part, &check).unwrap();
    assert!(assemble(&root, &manifest, &check).unwrap());
    assert_eq!(
        fs::read_dir(&root)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|p| p.path().extension().is_some_and(|v| v == "transfer"))
            .count(),
        0
    );
    fs::write(&source, []).unwrap();
    let empty = import(&root, &source, &check).unwrap();
    assert!(empty.chunks.is_empty());
    assert_eq!(empty.size, 0);
    assert!(verify(&root, &empty, &check).unwrap());
}

#[test]
fn manifest_and_receipt_commit_together_and_stale_context_cannot_claim_cached_bytes() {
    let dir = Directory::new();
    let root = dir.0.join("cache");
    let source = dir.0.join("resources/file");
    fs::write(&source, b"real resource bytes").unwrap();
    let manifest = import(&root, &source, &check).unwrap();
    let (mut db, scope) = db();
    db.execute_batch("CREATE TRIGGER failure BEFORE INSERT ON resource_local_files BEGIN SELECT RAISE(ABORT,'receipt fault');END").unwrap();
    assert!(library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true
    )
    .unwrap_err()
    .contains("receipt fault"));
    assert!(!db
        .prepare("SELECT 1 FROM resource_blobs")
        .unwrap()
        .exists([])
        .unwrap());
    assert!(verify(&root, &manifest, &check).unwrap());
    db.execute_batch("DROP TRIGGER failure").unwrap();
    library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true,
    )
    .unwrap();
    let changes = db.total_changes();
    library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true,
    )
    .unwrap();
    assert_eq!(changes, db.total_changes());
    db.execute(
        "UPDATE schema_meta SET value='new-generation' WHERE key='local_generation'",
        [],
    )
    .unwrap();
    assert!(library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true
    )
    .unwrap_err()
    .contains("DATABASE_REPLACED"));
    assert!(library_resources::managed_source(&dir.0, "~/.editor/resources/file").is_ok());
    fs::write(dir.0.join("private.db"), b"private bytes").unwrap();
    assert!(
        library_resources::managed_source(&dir.0, &dir.0.join("private.db").to_string_lossy())
            .is_err()
    );
    db.execute_batch("UPDATE schema_meta SET value='generation' WHERE key='local_generation';INSERT INTO replica_state VALUES('main','source','epoch','old-profile','actor',1,1,1,x'CAFE',x'BEEF')").unwrap();
    assert!(library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true
    )
    .unwrap_err()
    .contains("MIGRATION_REQUIRED"));
}

#[test]
fn scoped_content_creation_checks_native_generation_and_declared_nested_resource_manifests() {
    let (mut db, scope) = db();
    assert!(
        library_resources::check_write_scope(&db, "other", Some(&scope))
            .unwrap_err()
            .contains("DATABASE_REPLACED")
    );
    let content = json!([{"tauContract":"image","children":[],"items":[{"src":format!("tau-resource:{}","a".repeat(64)),"preview":format!("tau-resource:{}","b".repeat(64))}],"ordinary":"tau-resource:ignored"}]);
    let contracts = json!({"image":{"resources":[{"path":"items[].src","preview":"preview"}]}});
    assert!(
        library_resources::check_content_references(&db, &content, &contracts)
            .unwrap_err()
            .contains("RESOURCE_PENDING")
    );
    let dir = Directory::new();
    let source = dir.0.join("resources/input");
    fs::write(&source, b"resource bytes").unwrap();
    let manifest = import(&dir.0.join("cache"), &source, &check).unwrap();
    library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&dir.0.join("cache"), &manifest),
        true,
    )
    .unwrap();
    let reference = format!("tau-resource:{}", manifest.root_hash);
    let mut valid = content;
    valid[0]["items"][0]["src"] = json!(reference);
    valid[0]["items"][0]["preview"] = json!(reference);
    library_resources::check_content_references(&db, &valid, &contracts).unwrap();
    db.execute("DELETE FROM resource_local_files", []).unwrap();
    library_resources::check_content_references(&db, &valid, &contracts).unwrap();
    db.execute("DELETE FROM library_identity", []).unwrap();
    let mut first = scope.clone();
    first.expected_source_id = None;
    library_resources::check_write_scope(&db, "library", Some(&first)).unwrap();
    crate::database::ensure_resource_source(&mut db).unwrap();
    let created = library_resources::scope(&db, &first).unwrap();
    crate::database::ensure_resource_source(&mut db).unwrap();
    assert_eq!(library_resources::scope(&db, &first).unwrap(), created);
}

#[test]
fn configured_replica_resource_import_captures_manifest_atomically_and_retains_old_log_gate() {
    let (mut db, scope) = db();
    let directory = Directory::new();
    let root = directory.0.join("cache");
    let input = directory.0.join("resources/input");
    fs::write(&input, b"native resource captured fact").unwrap();
    let manifest = import(&root, &input, &check).unwrap();
    let configuration = crate::database::capture::CaptureConfiguration {
        source_id: "library".into(),
        generation: "generation".into(),
        epoch: "epoch".into(),
        actor: "native".into(),
        profile_hash: "a".repeat(64),
        tables: vec!["resource_blobs".into(), "resource_local_files".into()],
    };
    crate::database::capture::configure(&mut db, &configuration).unwrap();
    db.execute("INSERT INTO replica_state VALUES('main','library','epoch',?1,'native',0,0,0,x'CAFE',x'BEEF')",[configuration.profile_hash.clone()]).unwrap();
    db.execute_batch("CREATE TEMP TRIGGER fail_resource_capture BEFORE INSERT ON main.replica_capture_parts BEGIN SELECT RAISE(ABORT,'resource capture fault');END").unwrap();
    assert!(library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true
    )
    .unwrap_err()
    .contains("resource capture fault"));
    for table in [
        "resource_blobs",
        "resource_local_files",
        "replica_capture_batches",
        "replica_capture_parts",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    assert!(verify(&root, &manifest, &check).unwrap());
    db.execute_batch("DROP TRIGGER fail_resource_capture")
        .unwrap();
    library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true,
    )
    .unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
    library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true,
    )
    .unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
    db.execute("UPDATE replica_state SET profile_hash=?1", ["b".repeat(64)])
        .unwrap();
    assert!(library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true
    )
    .unwrap_err()
    .contains("MIGRATION_REQUIRED"));
    db.execute(
        "UPDATE replica_state SET profile_hash=?1",
        [configuration.profile_hash],
    )
    .unwrap();
    db.execute("UPDATE replica_capture_state SET configuration=json_set(configuration,'$.tables',json('[\"contents\"]'))",[]).unwrap();
    assert!(library_resources::remember(
        &mut db,
        &scope,
        "library",
        &manifest,
        &file_path(&root, &manifest),
        true
    )
    .unwrap_err()
    .contains("MIGRATION_REQUIRED"));
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
}

#[test]
#[ignore = "requires isolated resource/database fixtures and serialized native requests"]
fn native_resource_ports() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::BufRead;
    let app_root = PathBuf::from(std::env::var("TAU_NATIVE_RESOURCE_DIRECTORY").unwrap());
    let db_path = app_root.join("main.db");
    let mut db = Connection::open(&db_path).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    let scope = ResourceScope {
        expected_database_name: "library".into(),
        expected_generation: "generation".into(),
        expected_source_id: Some("library".into()),
    };
    let root = library_resources::directory(&app_root, "library");
    let mut plugin_guard = std::env::var("TAU_NATIVE_PLUGIN_TOKEN")
        .ok()
        .map(|token| crate::plugin_transport::test_host(&token));
    for line in std::io::stdin().lock().lines() {
        let input: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
        if input["action"] == "stop" {
            break;
        }
        let result: Result<serde_json::Value, String> = (|| {
            if input["action"] == "revokePlugin" {
                crate::plugin_transport::invalidate();
                return Ok(json!(true));
            }
            if input["action"] == "renewPlugin" {
                drop(plugin_guard.take());
                plugin_guard = Some(crate::plugin_transport::test_host(
                    input["token"].as_str().ok_or("token missing")?,
                ));
                return Ok(json!(true));
            }
            if input["action"] == "pluginImport" {
                let token = input["token"].as_str().ok_or("token missing")?;
                let database = input["database"].as_str().ok_or("database missing")?;
                let check = || {
                    library_resources::guard_plugin(Some(token), database, || {
                        library_resources::scope(&db, &scope)?;
                        Ok(())
                    })
                };
                check()?;
                let reference = input["reference"].as_str().ok_or("resource missing")?;
                if reference.starts_with("tau-resource:") {
                    if library_resources::read_manifest(&db, reference)?.is_none() {
                        return Err("RESOURCE_PENDING: 资源清单尚未接收".into());
                    }
                    return Ok(json!(reference));
                }
                let path = library_resources::managed_source(
                    &app_root,
                    input["reference"].as_str().ok_or("resource missing")?,
                )?;
                let manifest = import(&root, &path, &check)?;
                library_resources::guard_plugin(Some(token), database, || {
                    library_resources::remember(
                        &mut db,
                        &scope,
                        "library",
                        &manifest,
                        &file_path(&root, &manifest),
                        true,
                    )
                })?;
                return Ok(json!(format!("tau-resource:{}", manifest.root_hash)));
            }
            if input["action"] == "pluginWrite" {
                return library_resources::guard_plugin(
                    Some(input["token"].as_str().ok_or("token missing")?),
                    input["database"].as_str().ok_or("database missing")?,
                    || {
                        crate::database::write_plugin_data_in(
                            &mut db,
                            input["token"].as_str().ok_or("token missing")?,
                            input["pluginId"].as_str().ok_or("plugin missing")?,
                            &input["request"],
                        )
                    },
                );
            }
            if input["action"] == "pluginRead" {
                return library_resources::guard_plugin(
                    Some(input["token"].as_str().ok_or("token missing")?),
                    input["database"].as_str().ok_or("database missing")?,
                    || {
                        crate::database::resource_plugin_read(
                            &db,
                            input["ref"].as_str().ok_or("ref missing")?,
                            input["pluginId"].as_str().ok_or("plugin missing")?,
                        )
                    },
                );
            }
            if input["action"] == "createContent" {
                return crate::database::create_content_in(
                    &mut db,
                    serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?,
                    "library",
                )
                .map(|id| json!(id));
            }
            if input["action"] == "readContent" {
                return crate::database::resource_input_read(
                    &db,
                    input["id"].as_i64().ok_or("content id missing")?,
                );
            }
            if input["action"] == "updateContent" {
                crate::database::update_content_snapshot(
                    &mut db,
                    &serde_json::from_value(input["payload"].clone()).map_err(|e| e.to_string())?,
                    "library",
                )?;
                return Ok(json!(true));
            }
            if input["action"] == "failContent" {
                db.execute_batch("CREATE TEMP TRIGGER input_failure BEFORE INSERT ON content_document_intents BEGIN SELECT RAISE(ABORT,'native content fault');END").map_err(|e|e.to_string())?;
                return Ok(json!(true));
            }
            if input["action"] == "resumeContent" {
                db.execute_batch("DROP TRIGGER input_failure")
                    .map_err(|e| e.to_string())?;
                return Ok(json!(true));
            }
            if input["action"] == "reopen" {
                db = Connection::open(&db_path).map_err(|e| e.to_string())?;
                db.execute_batch("PRAGMA foreign_keys=ON")
                    .map_err(|e| e.to_string())?;
                return Ok(json!(true));
            }
            if input["action"] == "fail" {
                db.execute_batch("CREATE TEMP TRIGGER resource_failure BEFORE INSERT ON resource_local_files BEGIN SELECT RAISE(ABORT,'native resource receipt fault');END").map_err(|e|e.to_string())?;
                return Ok(json!(true));
            }
            if input["action"] == "resume" {
                db.execute_batch("DROP TRIGGER resource_failure")
                    .map_err(|e| e.to_string())?;
                return Ok(json!(true));
            }
            library_resources::scope(&db, &scope)?;
            let reference = input["reference"]
                .as_str()
                .ok_or("fixture reference missing")?;
            if input["action"] == "import" {
                let path = library_resources::managed_source(&app_root, reference)?;
                let manifest = import(&root, &path, &check)?;
                library_resources::remember(
                    &mut db,
                    &scope,
                    "library",
                    &manifest,
                    &file_path(&root, &manifest),
                    true,
                )?;
                return Ok(
                    json!({"reference":format!("tau-resource:{}",manifest.root_hash),"manifest":manifest}),
                );
            }
            let Some(manifest) = library_resources::read_manifest(&db, reference)? else {
                return Ok(serde_json::Value::Null);
            };
            match input["action"].as_str().unwrap() {
                "resolve" => {
                    if !assemble(&root, &manifest, &check)? {
                        return Ok(serde_json::Value::Null);
                    }
                    let path = file_path(&root, &manifest);
                    library_resources::remember(
                        &mut db, &scope, "library", &manifest, &path, false,
                    )?;
                    Ok(json!(path.to_string_lossy()))
                }
                "read" => Ok(recover_chunk(
                    &root,
                    &manifest,
                    input["index"].as_u64().unwrap() as usize,
                    &check,
                )?
                .map(|b| json!(STANDARD.encode(b)))
                .unwrap_or(serde_json::Value::Null)),
                "install" => {
                    let bytes = STANDARD
                        .decode(input["bytes"].as_str().unwrap())
                        .map_err(|e| e.to_string())?;
                    let chunk = manifest
                        .chunks
                        .get(input["index"].as_u64().unwrap() as usize)
                        .ok_or("chunk missing")?;
                    install_chunk(&root, chunk, &bytes, &check)?;
                    Ok(json!(true))
                }
                _ => Err("unknown resource fixture action".into()),
            }
        })();
        println!(
            "TAU_NATIVE_RESOURCE_REPLY:{}",
            match result {
                Ok(value) => json!({"ok":value}),
                Err(error) => json!({"error":error}),
            }
        );
        std::io::stdout().flush().unwrap();
    }
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(!db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .exists([])
        .unwrap());
}

#[test]
fn plugin_resource_import_rechecks_workspace_during_io_and_final_fact_commit() {
    let owner = crate::plugin_transport::test_host("resource-plugin");
    let dir = Directory::new();
    let root = dir.0.join("cache");
    let path = dir.0.join("resources/resource");
    fs::write(
        &path,
        vec![4; crate::chunked_sync::protocol().chunk_bytes + 17],
    )
    .unwrap();
    let (mut db, scope) = db();
    assert!(
        library_resources::guard_plugin(Some("resource-plugin"), "other.db", || import(
            &root, &path, &check
        ))
        .is_err()
    );
    let revoked = Cell::new(false);
    let prepare = || {
        if root
            .join("chunks")
            .read_dir()
            .is_ok_and(|mut values| values.next().is_some())
            && !revoked.get()
        {
            revoked.set(true);
            crate::plugin_transport::invalidate();
        }
        library_resources::guard_plugin(Some("resource-plugin"), "fixture.db", || Ok(()))
    };
    assert!(import(&root, &path, &prepare)
        .unwrap_err()
        .contains("宿主会话已结束"));
    assert!(!db
        .prepare("SELECT 1 FROM resource_blobs")
        .unwrap()
        .exists([])
        .unwrap());
    let manifest = import(&root, &path, &check).unwrap();
    assert!(
        library_resources::guard_plugin(Some("resource-plugin"), "fixture.db", || {
            library_resources::remember(
                &mut db,
                &scope,
                "library",
                &manifest,
                &file_path(&root, &manifest),
                true,
            )
        })
        .is_err()
    );
    drop(owner);
    let _next = crate::plugin_transport::test_host("next-resource-plugin");
    library_resources::guard_plugin(Some("next-resource-plugin"), "fixture.db", || {
        library_resources::remember(
            &mut db,
            &scope,
            "library",
            &manifest,
            &file_path(&root, &manifest),
            true,
        )
    })
    .unwrap();
    assert!(verify(&root, &manifest, &check).unwrap());
}
