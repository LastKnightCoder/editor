use super::*;

fn fixture() -> (Connection, HistoryResourceScope) {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(include_str!(
        "../../../../packages/db-schema/schema/main.sql"
    ))
    .unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;
      INSERT INTO schema_meta VALUES('local_generation','generation',1);
      INSERT INTO library_identity VALUES(1,'library','base',NULL,1);
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(7,1,1,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(7,'document',4,'[]','revision');
      INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,retired) VALUES('[\"document\",\"原始😀\"]','document',0,'原始😀',NULL,NULL,1,'{\"kind\":\"baseline\"}',x'0102',0);
      INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,target_id,checkpoint,metadata,state,retired) VALUES('[\"document\",\"edit\"]','document',1,'edit','[\"document\",\"原始😀\"]',NULL,0,'{\"kind\":\"edit\",\"sealed\":true}',x'0304',0);").unwrap();
    (
        db,
        HistoryResourceScope {
            expected_database_name: "library".into(),
            expected_generation: "generation".into(),
            content_id: 7,
            expected_created_at: 1,
            expected_source_id: "library".into(),
            expected_document_id: "document".into(),
        },
    )
}
fn request(db: &Connection, scope: &HistoryResourceScope, id: &str) -> HistoryResourceCommit {
    let chain = chain(db, id, &scope.expected_document_id).unwrap();
    HistoryResourceCommit {
        scope: scope.clone(),
        version_id: id.into(),
        value: HistoryResourceSet {
            payload_hash: chain.last().unwrap().payload_hash().unwrap(),
            state_hash: Some("a".repeat(64)),
            resources: vec![],
            unresolved: vec![],
        },
        chain: chain
            .iter()
            .map(|v| HistoryResourceProof {
                id: v.id.clone(),
                payload_hash: v.payload_hash().unwrap(),
            })
            .collect(),
    }
}
#[test]
fn compression_keeps_resource_proofs_and_logical_replay_budget_and_rejects_corruption() {
    let (mut db, scope) = fixture();
    let raw = vec![b'x'; 8192];
    db.execute(
        "UPDATE content_history_versions SET state=?1 WHERE sequence=0",
        [&raw],
    )
    .unwrap();
    let id = read_candidate(&mut db, &scope).unwrap().chain[0].id.clone();
    let original = request(&db, &scope, &id);
    let encoded = crate::history_payload::encode(&raw).unwrap().unwrap();
    db.execute(
        "UPDATE content_history_versions SET state=?1,payload_codec='gzip-v1' WHERE id=?2",
        params![encoded, id],
    )
    .unwrap();
    let decoded = read_candidate(&mut db, &scope).unwrap();
    assert_eq!(decoded.chain[0].state_length, raw.len());
    assert_eq!(
        decoded.chain[0].state.as_deref(),
        Some(STANDARD.encode(&raw).as_str())
    );
    assert_eq!(
        decoded.chain[0].payload_hash().unwrap(),
        original.value.payload_hash
    );
    commit(&mut db, &original).unwrap();
    commit(&mut db, &original).unwrap();
    let mut broken = encoded.clone();
    broken[4] ^= 0xff;
    db.execute(
        "UPDATE content_history_versions SET state=?1 WHERE id=?2",
        params![broken, id],
    )
    .unwrap();
    assert!(version_candidate(&db, &scope, &id)
        .unwrap_err()
        .contains("HISTORY_PAYLOAD_INVALID"));
    assert_eq!(
        db.query_row(
            "SELECT state FROM content_history_versions WHERE id=?1",
            [&id],
            |row| row.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        broken
    );
}
#[test]
fn retired_predecessor_is_readable_only_through_a_visible_selected_version() {
    let (db, _) = fixture();
    db.execute("INSERT INTO content_history_retirements SELECT id,document_id,version_key FROM content_history_versions WHERE sequence=0",[]).unwrap();
    let selected = crate::history_archive::read_versions(&db, "document", None, Some(1)).unwrap();
    assert_eq!(selected["previousSequence"], json!(0));
    assert!(crate::history_archive::read_versions(&db, "document", None, Some(0)).is_err());
    let previous = crate::history_archive::read_dependency(&db, "document", 0, 1).unwrap();
    assert_eq!(previous["updates"], json!([STANDARD.encode([1u8, 2])]));
    assert_eq!(previous["previousUpdates"], serde_json::Value::Null);
    assert!(crate::history_archive::read_dependency(&db, "document", 0, 0).is_err());
    db.execute("INSERT INTO content_history_retirements SELECT id,document_id,version_key FROM content_history_versions WHERE sequence=1",[]).unwrap();
    assert!(crate::history_archive::read_dependency(&db, "document", 0, 1).is_err());
    assert_eq!(
        db.query_row(
            "SELECT hex(state) FROM content_history_versions WHERE sequence=0",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "0102"
    );
}
#[test]
fn exact_chain_is_committed_once_and_ancestor_changes_cannot_confirm_old_computation() {
    let (mut db, scope) = fixture();
    let next = read_candidate(&mut db, &scope).unwrap();
    assert_eq!(next.chain.len(), 1);
    let id = next.chain.last().unwrap().id.clone();
    let first = request(&db, &scope, &id);
    commit(&mut db, &first).unwrap();
    let changes = db.total_changes();
    commit(&mut db, &first).unwrap();
    assert_eq!(changes, db.total_changes());
    let next = read_candidate(&mut db, &scope).unwrap();
    assert_eq!(next.chain.len(), 2);
    let id = next.chain.last().unwrap().id.clone();
    let stale = request(&db, &scope, &id);
    db.execute(
        "UPDATE content_history_versions SET state=x'0506' WHERE sequence=0",
        [],
    )
    .unwrap();
    assert!(commit(&mut db, &stale)
        .unwrap_err()
        .contains("计算期间已变化"));
    assert_eq!(
        db.query_row("SELECT count(*) FROM content_history_resources", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
}
#[test]
fn missing_manifest_rollback_retry_and_conflicting_ack_preserve_original_history() {
    let (mut db, scope) = fixture();
    let id = read_candidate(&mut db, &scope)
        .unwrap()
        .chain
        .last()
        .unwrap()
        .id
        .clone();
    let mut input = request(&db, &scope, &id);
    input.value.resources = vec!["b".repeat(64)];
    assert!(commit(&mut db, &input)
        .unwrap_err()
        .contains("资源清单缺失"));
    db.execute(
        "INSERT INTO resource_blobs VALUES(?1,?2)",
        params![
            "b".repeat(64),
            json!({"rootHash":"b".repeat(64)}).to_string()
        ],
    )
    .unwrap();
    db.execute_batch("CREATE TRIGGER failure BEFORE INSERT ON content_history_resources BEGIN SELECT RAISE(ABORT,'inventory fault');END").unwrap();
    assert!(commit(&mut db, &input)
        .unwrap_err()
        .contains("inventory fault"));
    assert!(!db
        .prepare("SELECT 1 FROM content_history_resources")
        .unwrap()
        .exists([])
        .unwrap());
    db.execute_batch("DROP TRIGGER failure").unwrap();
    commit(&mut db, &input).unwrap();
    input.value.state_hash = Some("c".repeat(64));
    assert!(commit(&mut db, &input).unwrap_err().contains("清单矛盾"));
    assert_eq!(
        db.query_row(
            "SELECT hex(state) FROM content_history_versions WHERE sequence=0",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "0102"
    );
    // 最后拥有者退出只级联历史及清单，原件资源事实保持。
    db.execute("DELETE FROM content_documents", []).unwrap();
    assert!(!db
        .prepare("SELECT 1 FROM content_history_resources")
        .unwrap()
        .exists([])
        .unwrap());
    assert!(db
        .prepare("SELECT 1 FROM resource_blobs")
        .unwrap()
        .exists([])
        .unwrap());
}
#[test]
fn stale_scope_unsealed_versions_and_existing_replica_logs_do_not_publish_inventory() {
    let (mut db, mut scope) = fixture();
    let id = read_candidate(&mut db, &scope)
        .unwrap()
        .chain
        .last()
        .unwrap()
        .id
        .clone();
    let input = request(&db, &scope, &id);
    scope.expected_generation = "stale".into();
    assert!(read_candidate(&mut db, &scope)
        .unwrap_err()
        .contains("DATABASE_REPLACED"));
    scope.expected_generation = "generation".into();
    db.execute_batch("UPDATE content_history_versions SET metadata='{\"kind\":\"edit\",\"sealed\":false}' WHERE sequence=1").unwrap();
    commit(&mut db, &input).unwrap();
    let blocked = read_candidate(&mut db, &scope).unwrap();
    assert!(!blocked.ready && blocked.chain.is_empty());
    scope.expected_created_at = 2;
    assert!(read_candidate(&mut db, &scope)
        .unwrap_err()
        .contains("CONTENT_SOURCE_CONFLICT"));
    scope.expected_created_at = 1;
    db.execute_batch("INSERT INTO replica_state VALUES('main','source','epoch','old-profile','actor',1,1,1,x'CAFE',x'BEEF')").unwrap();
    assert_eq!(
        read_candidate(&mut db, &scope).unwrap().phase,
        "migration-required"
    );
    assert!(commit(&mut db, &input)
        .unwrap_err()
        .contains("MIGRATION_REQUIRED"));
}

#[test]
#[ignore = "requires an isolated real history database and serialized native port requests"]
fn real_history_resource_native_ports() {
    use std::io::{BufRead, Write};
    let path = std::path::PathBuf::from(std::env::var("TAU_MOBILE_HISTORY_RESOURCE_DB").unwrap());
    let mut db = Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    for line in std::io::stdin().lock().lines() {
        let input: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
        if input["action"] == "stop" {
            break;
        }
        let result: Result<serde_json::Value, String> = (|| match input["action"].as_str().unwrap()
        {
            "version" => {
                let scope: HistoryResourceScope =
                    serde_json::from_value(input["scope"].clone()).unwrap();
                let sequence = input["sequence"].as_i64().unwrap();
                let tx = db.transaction().map_err(|e| e.to_string())?;
                let mut value = if let Some(selected) = input["dependencyOf"].as_i64() {
                    crate::history_archive::read_dependency(
                        &tx,
                        &scope.expected_document_id,
                        sequence,
                        selected,
                    )?
                } else {
                    crate::history_archive::read_versions(
                        &tx,
                        &scope.expected_document_id,
                        None,
                        Some(sequence),
                    )?
                };
                let id = json!([scope.expected_document_id, value["versionKey"]]).to_string();
                value["resourceCandidate"] =
                    serde_json::to_value(version_candidate(&tx, &scope, &id)?).unwrap();
                value["resourceScope"] = serde_json::to_value(scope).unwrap();
                let inventory: Option<String> = tx
                    .query_row(
                        "SELECT data FROM content_history_resources WHERE version_id=?1",
                        [id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                value["resourceInventory"] = inventory
                    .map(|s| serde_json::from_str::<serde_json::Value>(&s).unwrap())
                    .unwrap_or(serde_json::Value::Null);
                Ok(value)
            }
            "capture" => {
                crate::history_archive::capture(
                    &mut db,
                    &path.with_file_name("cache.db"),
                    input["document"].as_str(),
                    false,
                    None,
                )?;
                Ok(json!(true))
            }
            "failCache" => {
                Connection::open(path.with_file_name("cache.db")).map_err(|e|e.to_string())?.execute_batch("CREATE TRIGGER historical_failure BEFORE INSERT ON updates BEGIN SELECT RAISE(ABORT,'native historical write fault');END").map_err(|e|e.to_string())?;
                Ok(json!(true))
            }
            "resumeCache" => {
                Connection::open(path.with_file_name("cache.db"))
                    .map_err(|e| e.to_string())?
                    .execute_batch("DROP TRIGGER historical_failure")
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "verify" => {
                verify_basis(
                    &db,
                    &serde_json::from_value(input["payload"].clone()).unwrap(),
                )?;
                Ok(json!(true))
            }
            "historyWrite" => {
                let mut cache =
                    Connection::open(path.with_file_name("cache.db")).map_err(|e| e.to_string())?;
                crate::collaboration::write_cache_history_update(
                    &mut db,
                    &mut cache,
                    serde_json::from_value(input["payload"].clone()).unwrap(),
                )
                .map(|revision| json!(revision))
            }
            "read" => Ok(serde_json::to_value(read_candidate(
                &mut db,
                &serde_json::from_value(input["scope"].clone()).unwrap(),
            )?)
            .unwrap()),
            "commit" => {
                commit(
                    &mut db,
                    &serde_json::from_value(input["payload"].clone()).unwrap(),
                )?;
                Ok(json!(true))
            }
            "reopen" => {
                db = Connection::open(&path).map_err(|e| e.to_string())?;
                db.execute_batch("PRAGMA foreign_keys=ON")
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "fail" => {
                db.execute_batch("CREATE TEMP TRIGGER inventory_failure BEFORE INSERT ON main.content_history_resources BEGIN SELECT RAISE(ABORT,'native inventory fault');END").map_err(|e|e.to_string())?;
                Ok(json!(true))
            }
            "resume" => {
                db.execute_batch("DROP TRIGGER inventory_failure")
                    .map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            _ => Err("unknown native history fixture action".into()),
        })();
        println!(
            "TAU_HISTORY_RESOURCE_REPLY:{}",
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
fn history_action_basis_and_cache_commit_reject_races_and_rollback_without_adopting_an_update() {
    let (mut main, scope) = fixture();
    let mut cache = Connection::open_in_memory().unwrap();
    cache
        .execute_batch(include_str!(
            "../../../../packages/db-schema/schema/collaboration.sql"
        ))
        .unwrap();
    crate::content_history::prepare(&cache).unwrap();
    let metadata = json!({"id":"cache","mode":"local","baselineId":"baseline","epoch":0,"source":{"databaseName":"library","generation":"generation","librarySourceId":"library","contentDocumentId":"document","contentId":7,"contentCreatedAt":1}});
    cache
        .execute(
            "INSERT INTO sessions VALUES('cache',?1,x'01','original')",
            [metadata.to_string()],
        )
        .unwrap();
    crate::content_history::record(&cache, &metadata, &[1], true, None).unwrap();
    let target = r#"["document","edit"]"#;
    let proof = request(&main, &scope, target);
    cache
        .execute_batch("DROP TABLE local_history_action_receipts")
        .unwrap();
    let payload = |proofs: serde_json::Value| {
        serde_json::from_value::<crate::collaboration::SessionCacheWrite>(json!({"documentId":"cache","metadata":metadata,"resources":[],"references":[],"state":"Ag==","history":{"kind":"restore","operationId":"restore","targetVersion":"edit","targetOperationId":"edit","resourceProofs":proofs}})).unwrap()
    };
    let mut unresolved = proof.clone();
    unresolved.value.unresolved = vec!["b".repeat(64)];
    assert!(crate::collaboration::write_cache_history_update(
        &mut main,
        &mut cache,
        payload(json!([unresolved]))
    )
    .unwrap_err()
    .contains("HISTORY_RESOURCE_UNAVAILABLE"));
    main.execute(
        "UPDATE content_history_versions SET metadata=metadata||' ' WHERE sequence=0",
        [],
    )
    .unwrap();
    assert!(crate::collaboration::write_cache_history_update(
        &mut main,
        &mut cache,
        payload(json!([proof]))
    )
    .unwrap_err()
    .contains("依据已变化"));
    main.execute(
        "UPDATE content_history_versions SET metadata=rtrim(metadata) WHERE sequence=0",
        [],
    )
    .unwrap();
    cache.execute_batch("CREATE TRIGGER fail_history BEFORE INSERT ON updates BEGIN SELECT RAISE(ABORT,'history cache fault');END").unwrap();
    assert!(crate::collaboration::write_cache_history_update(
        &mut main,
        &mut cache,
        payload(json!([proof]))
    )
    .unwrap_err()
    .contains("history cache fault"));
    assert!(!cache
        .prepare("SELECT 1 FROM updates")
        .unwrap()
        .exists([])
        .unwrap());
    assert_eq!(
        cache
            .query_row("SELECT count(*) FROM local_content_history", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    cache.execute_batch("DROP TRIGGER fail_history").unwrap();
    crate::collaboration::write_cache_history_update(
        &mut main,
        &mut cache,
        payload(json!([proof])),
    )
    .unwrap();
    main.execute("INSERT INTO content_history_retirements SELECT id,document_id,version_key FROM content_history_versions WHERE sequence=1",[]).unwrap();
    let confirmed = crate::collaboration::write_cache_history_update(
        &mut main,
        &mut cache,
        payload(json!([proof])),
    )
    .unwrap();
    let late=serde_json::from_value(json!({"documentId":"cache","metadata":metadata,"resources":[],"references":[],"state":"Ag==","history":{"kind":"restore","operationId":"after-retirement","targetVersion":"edit","targetOperationId":"edit","resourceProofs":[proof]}})).unwrap();
    assert!(
        crate::collaboration::write_cache_history_update(&mut main, &mut cache, late)
            .unwrap_err()
            .contains("已退役")
    );
    let changed=serde_json::from_value(json!({"documentId":"cache","metadata":metadata,"resources":[],"references":[],"state":"Aw==","history":{"kind":"restore","operationId":"restore","targetVersion":"edit","targetOperationId":"edit","resourceProofs":[proof]}})).unwrap();
    assert!(
        crate::collaboration::write_cache_history_update(&mut main, &mut cache, changed)
            .unwrap_err()
            .contains("不同输入")
    );
    assert_eq!(
        crate::collaboration::write_cache_history_update(
            &mut main,
            &mut cache,
            payload(json!([proof]))
        )
        .unwrap(),
        confirmed
    );
    crate::collaboration::write_cache_history_update(
        &mut main,
        &mut cache,
        payload(json!([proof])),
    )
    .unwrap();
    assert_eq!(
        cache
            .query_row("SELECT count(*) FROM updates", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        cache
            .query_row(
                "SELECT count(*) FROM local_content_history WHERE operation_id='restore'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        1
    );
}

#[test]
fn configured_replica_inventory_and_capture_commit_together_without_mutating_original_versions() {
    let (mut db, scope) = fixture();
    let first = read_candidate(&mut db, &scope).unwrap();
    let input = request(&db, &scope, &first.chain.last().unwrap().id);
    let mut tables = crate::history_archive::CAPTURE_TABLES
        .iter()
        .map(|name| name.to_string())
        .collect::<Vec<_>>();
    tables.sort();
    let configuration = crate::database::capture::CaptureConfiguration {
        source_id: "library".into(),
        generation: "generation".into(),
        epoch: "epoch".into(),
        actor: "native".into(),
        profile_hash: "a".repeat(64),
        tables,
    };
    crate::database::capture::configure(&mut db, &configuration).unwrap();
    db.execute("INSERT INTO replica_state VALUES('main','library','epoch',?1,'native',0,0,0,x'CAFE',x'BEEF')",[configuration.profile_hash]).unwrap();
    let candidate = read_candidate(&mut db, &scope).unwrap();
    assert_eq!(candidate.chain.last().unwrap().id, input.version_id);
    let originals = db
        .prepare("SELECT id,metadata,state FROM content_history_versions ORDER BY id")
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    db.execute_batch("CREATE TEMP TRIGGER fail_inventory_capture BEFORE INSERT ON main.replica_capture_parts BEGIN SELECT RAISE(ABORT,'inventory capture fault');END").unwrap();
    assert!(commit(&mut db, &input)
        .unwrap_err()
        .contains("inventory capture fault"));
    for table in [
        "content_history_resources",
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
    db.execute_batch("DROP TRIGGER fail_inventory_capture")
        .unwrap();
    commit(&mut db, &input).unwrap();
    commit(&mut db, &input).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM replica_capture_batches", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
    for (id, metadata, state) in originals {
        assert_eq!(
            db.query_row(
                "SELECT metadata,state FROM content_history_versions WHERE id=?1",
                [id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            )
            .unwrap(),
            (metadata, state)
        );
    }
    db.execute("UPDATE replica_state SET actor_id='other-device'", [])
        .unwrap();
    assert_eq!(
        read_candidate(&mut db, &scope).unwrap().phase,
        "migration-required"
    );
    assert!(commit(&mut db, &input)
        .unwrap_err()
        .contains("MIGRATION_REQUIRED"));
}
