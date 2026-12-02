use super::*;

#[test]
fn audio_identity_upgrade_preserves_queue_and_retires_only_source_deletions() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(&MAIN_SCHEMA_SQL.replace("\r\n", "\n").replace(
        "AFTER DELETE ON audio_note_sources\nWHEN COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0\nBEGIN",
        "AFTER DELETE ON audio_note_sources\nBEGIN"
    )).unwrap();
    db.execute_batch("INSERT INTO audio_note_sources(id,create_time,update_time,meta_info)VALUES(991,10,10,'original'),(992,20,20,'local');INSERT INTO entity_identities VALUES('audio-note','received',991,10,NULL),('audio-note','source',992,20,NULL);INSERT INTO replica_inbox VALUES('queued',x'00FF',NULL,'received',NULL);INSERT INTO schema_meta VALUES('main_schema_version','36',1);CREATE TRIGGER reject_audio_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'audio-upgrade-failure');END").unwrap();
    assert!(ensure_main_schema(&db)
        .unwrap_err()
        .contains("audio-upgrade-failure"));
    assert_eq!(
        db.query_row(
            "SELECT meta_info FROM audio_note_sources WHERE id=991",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "original"
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM entity_identities WHERE retired_at IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER reject_audio_upgrade")
        .unwrap();
    ensure_main_schema(&db).unwrap();
    db.execute_batch("BEGIN;UPDATE replica_install_context SET active=1;DELETE FROM audio_note_sources WHERE id=991;UPDATE replica_install_context SET active=0;COMMIT").unwrap();
    assert!(db
        .query_row(
            "SELECT retired_at FROM entity_identities WHERE entity_id='received'",
            [],
            |r| r.get::<_, Option<i64>>(0)
        )
        .unwrap()
        .is_none());
    db.execute("DELETE FROM audio_note_sources WHERE id=992", [])
        .unwrap();
    assert!(db
        .query_row(
            "SELECT retired_at FROM entity_identities WHERE entity_id='source'",
            [],
            |r| r.get::<_, Option<i64>>(0)
        )
        .unwrap()
        .is_some());
    assert_eq!(
        db.query_row(
            "SELECT hex(payload) FROM replica_inbox WHERE encoding_id='queued'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "00FF"
    );
    assert!(!needs_main_initialization(&db).unwrap());
}

#[test]
fn flashcard_schedule_upgrade_preserves_legacy_state_and_rollback_without_seeding_history() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    db.execute_batch("ALTER TABLE flashcard_reviews DROP COLUMN schedule_version;ALTER TABLE flashcards DROP COLUMN suspended;ALTER TABLE flashcards DROP COLUMN schedule_seed;INSERT INTO flashcard_decks(id,name,create_time,update_time)VALUES(3,'old deck',1,2);INSERT INTO flashcards(id,deck_id,type,prompt,data,due_time,last_review_time,review_count,memory_stability,memory_difficulty,status,create_time,update_time)VALUES(7,3,'qa','[]','{}',1700100000000,1700000000000,9,5.25,4.5,'suspended',3,4);INSERT INTO flashcard_reviews(id,card_id,deck_id,rating,review_time,interval)VALUES(8,7,3,'easy',1600000000000,123);INSERT INTO schema_meta VALUES('main_schema_version','34',1);CREATE TRIGGER reject_flashcard_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'flashcard-upgrade-failure');END").unwrap();
    assert!(ensure_main_schema(&db)
        .unwrap_err()
        .contains("flashcard-upgrade-failure"));
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM pragma_table_info('flashcards') WHERE name='schedule_seed'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER reject_flashcard_upgrade")
        .unwrap();
    ensure_main_schema(&db).unwrap();
    assert_eq!(db.query_row("SELECT review_count,due_time,memory_stability,status,schedule_seed,suspended FROM flashcards WHERE id=7",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,f64>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,i64>(5)?))).unwrap(),(9,1700100000000,5.25,"suspended".into(),None,0));
    assert_eq!(
        db.query_row(
            "SELECT interval,schedule_version FROM flashcard_reviews WHERE id=8",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))
        )
        .unwrap(),
        (123, None)
    );
}

#[test]
fn document_task_origin_columns_upgrade_atomically_without_guessing_old_promotions() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(&MAIN_SCHEMA_SQL.replace(", document_task_origin TEXT", ""))
        .unwrap();
    db.execute_batch("INSERT INTO schema_meta VALUES('main_schema_version','33',1);INSERT INTO todo_group(id,title,create_time,update_time)VALUES(7,'original',1,2);INSERT INTO todo_item(id,group_id,title,create_time,update_time,tags)VALUES(41,7,'retained',3,4,'[\"original\"]');INSERT INTO todo_note_link(id,todo_id,content_id,title,create_time,update_time)VALUES(42,41,999,'retained note',5,6);INSERT INTO replica_inbox VALUES('queued',x'00FF',NULL,'received',NULL)").unwrap();
    let exists = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM pragma_table_info('{table}') WHERE name='document_task_origin'"),[],|r|r.get::<_,i64>(0)).unwrap()
    };
    assert_eq!((exists("todo_item"), exists("todo_note_link")), (0, 0));
    db.execute_batch("CREATE TRIGGER reject_task_origin BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'task-origin-upgrade-failure');END").unwrap();
    assert!(ensure_main_schema(&db)
        .unwrap_err()
        .contains("task-origin-upgrade-failure"));
    assert_eq!((exists("todo_item"), exists("todo_note_link")), (0, 0));
    assert_eq!(
        db.query_row(
            "SELECT value FROM schema_meta WHERE key='main_schema_version'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "33"
    );
    db.execute_batch("DROP TRIGGER reject_task_origin").unwrap();
    ensure_main_schema(&db).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT id,group_id,title,tags,document_task_origin FROM todo_item",
            [],
            |r| Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?
            ))
        )
        .unwrap(),
        (41, 7, "retained".into(), "[\"original\"]".into(), None)
    );
    assert_eq!(
        db.query_row(
            "SELECT id,todo_id,content_id,title,document_task_origin FROM todo_note_link",
            [],
            |r| Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?
            ))
        )
        .unwrap(),
        (42, 41, 999, "retained note".into(), None)
    );
    assert_eq!(
        db.query_row(
            "SELECT payload FROM replica_inbox WHERE encoding_id='queued'",
            [],
            |r| r.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        vec![0, 255]
    );
    let changes = db.total_changes();
    ensure_main_schema(&db).unwrap();
    assert_eq!(db.total_changes(), changes);
}

#[test]
fn content_block_cleanup_upgrade_rolls_back_old_storage_and_keeps_source_cleanup_outside_installation(
) {
    let db = Connection::open_in_memory().unwrap();
    let old=MAIN_SCHEMA_SQL.replace("\r\n","\n").replace("AND (SELECT active FROM replica_install_context WHERE id='main')=0\nBEGIN\n  DELETE FROM content_document_blocks","BEGIN\n  DELETE FROM content_document_blocks");
    db.execute_batch(&old).unwrap();
    db.execute_batch("INSERT INTO contents VALUES(991,1,1,NULL,0,1);INSERT INTO content_document_blocks VALUES(991,'block',0,'{}',0);INSERT INTO content_document_block_counts VALUES(991,'old-rules');CREATE TRIGGER reject_block_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'block-upgrade-failure');END").unwrap();
    let trigger = || {
        db.query_row(
            "SELECT sql FROM sqlite_schema WHERE name='content_document_blocks_reset'",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap()
    };
    let original = trigger();
    assert!(!original.contains("replica_install_context"));
    assert!(ensure_main_schema(&db)
        .unwrap_err()
        .contains("block-upgrade-failure"));
    assert_eq!(trigger(), original);
    assert_eq!(
        db.query_row(
            "SELECT content FROM content_document_blocks WHERE content_id=991",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "{}"
    );
    db.execute_batch("DROP TRIGGER reject_block_upgrade")
        .unwrap();
    ensure_main_schema(&db).unwrap();
    db.execute_batch("BEGIN;UPDATE replica_install_context SET active=1;UPDATE contents SET content='[]' WHERE id=991;UPDATE replica_install_context SET active=0;COMMIT").unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM content_document_blocks WHERE content_id=991",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    db.execute("UPDATE contents SET content='[]' WHERE id=991", [])
        .unwrap();
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM content_document_blocks WHERE content_id=991",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM content_document_block_counts WHERE content_id=991",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn native_capture_tables_upgrade_atomically_and_preserve_pending_replication_bytes() {
    let db = Connection::open_in_memory().unwrap();
    ensure_main_schema(&db).unwrap();
    db.execute_batch("DROP TABLE replica_capture_parts;DROP TABLE replica_capture_batches;DROP TABLE replica_capture_state;DELETE FROM schema_meta WHERE key='main_schema_hash';
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(991,1,2,'original body',3,1);
      INSERT INTO replica_state VALUES('main','source','epoch','old-profile','actor',1,1,1,x'CAFE',x'BEEF');
      INSERT INTO replica_events(id,actor,sequence,lamport,payload)VALUES('actor#1','actor',1,1,x'00FF');INSERT INTO replica_outbox VALUES('actor#1');
      INSERT INTO replica_inbox VALUES('pending-encoding',x'FEED',NULL,'received',NULL);
      CREATE TRIGGER reject_capture_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'capture upgrade fault');END").unwrap();
    assert!(ensure_main_schema(&db)
        .unwrap_err()
        .contains("capture upgrade fault"));
    assert!(!db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='replica_capture_parts')",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    assert_eq!(
        db.query_row("SELECT content FROM contents WHERE id=991", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "original body"
    );
    db.execute_batch("DROP TRIGGER reject_capture_upgrade")
        .unwrap();
    ensure_main_schema(&db).unwrap();
    let changes = db.total_changes();
    ensure_main_schema(&db).unwrap();
    assert_eq!(db.total_changes(), changes);
    assert_eq!(db.query_row("SELECT hex(payload) FROM replica_events WHERE id='actor#1' AND EXISTS(SELECT 1 FROM replica_outbox WHERE event_id='actor#1')",[],|r|r.get::<_,String>(0)).unwrap(),"00FF");
    assert_eq!(db.query_row("SELECT hex(payload) FROM replica_inbox WHERE encoding_id='pending-encoding' AND status='received'",[],|r|r.get::<_,String>(0)).unwrap(),"FEED");
    assert_eq!(
        db.query_row(
            "SELECT hex(checkpoint)||':'||hex(materialized) FROM replica_state",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "CAFE:BEEF"
    );
    db.execute("INSERT INTO replica_capture_batches(transaction_id,configuration,byte_length,part_count,payload_hash)VALUES('one','{}',0,0,?1)",["a".repeat(64)]).unwrap();
    let first = db.last_insert_rowid();
    db.execute("DELETE FROM replica_capture_batches", [])
        .unwrap();
    db.execute("INSERT INTO replica_capture_batches(transaction_id,configuration,byte_length,part_count,payload_hash)VALUES('two','{}',0,0,?1)",["b".repeat(64)]).unwrap();
    assert!(db.last_insert_rowid() > first);
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}

#[test]
fn historical_resource_upgrade_rolls_back_without_changing_archive_or_pending_events() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute_batch("DROP TABLE content_history_resources;
      DELETE FROM schema_meta WHERE key='main_schema_hash';
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(998,1,2,'historical owner',3,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(998,'history-resource',4,'[]','original');
      INSERT INTO content_history_versions(id,document_id,sequence,version_key,checkpoint,metadata,state)VALUES(json_array('history-resource','base:original'),'history-resource',7,'base:original',1,'{\"kind\":\"baseline\",\"operationId\":\"original\"}',x'0102FF');
      INSERT INTO replica_state VALUES('main','source','epoch','old-profile','actor',1,1,1,x'CAFE',x'BEEF');
      INSERT INTO replica_events(id,actor,sequence,lamport,payload)VALUES('actor#1','actor',1,1,x'00FF');
      INSERT INTO replica_outbox VALUES('actor#1');
      CREATE TRIGGER fail_history_resource_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'history-resource-upgrade-interrupted');END;").unwrap();
    let archive = || {
        conn.query_row(
            "SELECT id,sequence,metadata,hex(state) FROM content_history_versions",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .unwrap()
    };
    let original = archive();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("history-resource-upgrade-interrupted"));
    assert!(conn
        .prepare("SELECT * FROM content_history_resources")
        .is_err());
    assert_eq!(archive(), original);
    conn.execute_batch("DROP TRIGGER fail_history_resource_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(archive(), original);
    assert_eq!(conn.query_row("SELECT hex(payload) FROM replica_events WHERE id='actor#1' AND EXISTS(SELECT 1 FROM replica_outbox WHERE event_id='actor#1')",[],|row|row.get::<_,String>(0)).unwrap(),"00FF");
    conn.execute("INSERT INTO content_history_resources VALUES(json_array('history-resource','base:original'),'{}')",[]).unwrap();
    conn.execute("DELETE FROM contents WHERE id=998", [])
        .unwrap();
    assert!(!conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM content_history_resources)",
            [],
            |row| row.get::<_, bool>(0)
        )
        .unwrap());
    assert_eq!(
        conn.pragma_query_value(None, "integrity_check", |row| row.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}

#[test]
fn resource_catalog_upgrade_preserves_original_rows_and_pending_replica_bytes() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute_batch("DROP TABLE resource_local_files;DROP TABLE resource_blobs;
      DELETE FROM schema_meta WHERE key='main_schema_hash';
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(998,1,2,'original resource owner',3,1);
      INSERT INTO replica_state VALUES('main','source','epoch','old-profile','actor',1,1,1,x'CAFE',x'BEEF');
      INSERT INTO replica_events(id,actor,sequence,lamport,payload)VALUES('actor#1','actor',1,1,x'00FF');
      INSERT INTO replica_outbox VALUES('actor#1');
      CREATE TRIGGER fail_resource_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'resource-upgrade-interrupted');END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("resource-upgrade-interrupted"));
    assert!(conn.prepare("SELECT * FROM resource_blobs").is_err());
    conn.execute_batch("DROP TRIGGER fail_resource_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT content FROM contents WHERE id=998", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        "original resource owner"
    );
    assert_eq!(
        conn.query_row(
            "SELECT hex(payload) FROM replica_events WHERE id='actor#1'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "00FF"
    );
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM replica_outbox WHERE event_id='actor#1'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM resource_blobs", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM resource_local_files", [], |row| row
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
}

#[test]
fn title_install_scope_upgrade_preserves_source_intents_and_does_not_echo_received_titles() {
    let conn = Connection::open_in_memory().unwrap();
    let old = MAIN_SCHEMA_SQL.replace(
        " AND COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0",
        "",
    );
    conn.execute_batch(&old).unwrap();
    conn.execute_batch("INSERT INTO library_identity VALUES(1,'library','baseline',NULL,1);
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(1,1,1,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(1,'document',4,'[]','original');
      INSERT INTO articles(id,title,create_time,update_time,content_id)VALUES(1,'旧标题',1,1,1);
      CREATE TRIGGER fail_title_install_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'title-install-upgrade-failure');END").unwrap();
    let before: String = conn
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE name='content_article_title_intent'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("title-install-upgrade-failure"));
    let after: String = conn
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE name='content_article_title_intent'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(before, after);
    conn.execute_batch("DROP TRIGGER fail_title_install_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute_batch("BEGIN IMMEDIATE;UPDATE replica_install_context SET active=1;UPDATE articles SET title='接收标题';UPDATE replica_install_context SET active=0;COMMIT").unwrap();
    assert_eq!(
        conn.query_row("SELECT count(*) FROM content_document_intents", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
    conn.execute_batch("UPDATE articles SET title='来源标题'")
        .unwrap();
    assert_eq!(conn.query_row("SELECT json_extract(payload,'$.after') FROM content_document_intents WHERE kind='title'",[],|row|row.get::<_,String>(0)).unwrap(),"来源标题");
}

#[test]
fn entity_alias_upgrade_preserves_old_names_and_rolls_back_unique_index_on_failure() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP INDEX idx_entity_identities_active;
      CREATE UNIQUE INDEX idx_entity_identities_active ON entity_identities(entity_kind,local_id) WHERE retired_at IS NULL;
      INSERT INTO entity_identities VALUES('card','original',7,123,NULL);
      CREATE TRIGGER reject_entity_alias_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'entity-alias-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("entity-alias-upgrade-failure"));
    assert!(conn
        .execute_batch("INSERT INTO entity_identities VALUES('card','alias',7,123,NULL)")
        .is_err());
    conn.execute_batch("DROP TRIGGER reject_entity_alias_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let original: (String, i64, i64, Option<i64>) = conn
        .query_row(
            "SELECT entity_id,local_id,created_at,retired_at FROM entity_identities",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(original, ("original".into(), 7, 123, None));
    conn.execute_batch("INSERT INTO entity_identities VALUES('card','alias',7,123,NULL)")
        .unwrap();
    let changes = conn.total_changes();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(conn.total_changes(), changes);
}

#[test]
fn excerpt_display_upgrade_retries_without_changing_original_excerpt_bytes() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP VIEW excerpt_display;
      INSERT INTO excerpt(source_type,source_key,source_title,external_id,quote,note,create_time,update_time)
        VALUES('web','https://example.com','来源快照','entry',CAST(x'61FF' AS TEXT),'原想法',1,2);
      INSERT INTO web_page(url,host,page_title,custom_title,create_time,update_time)
        VALUES('https://example.com','example.com','网站标题','用户名称',1,3);
      CREATE TEMP TABLE original_excerpts AS SELECT * FROM excerpt;
      CREATE TRIGGER reject_excerpt_view_upgrade BEFORE INSERT ON schema_meta
        WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'excerpt-view-upgrade-failure'); END;")
        .unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("excerpt-view-upgrade-failure"));
    assert!(conn.prepare("SELECT * FROM excerpt_display").is_err());
    conn.execute_batch("DROP TRIGGER reject_excerpt_view_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let display: (String, i64) = conn
        .query_row(
            "SELECT source_title,update_time FROM excerpt_display",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(display, ("用户名称".into(), 3));
    let changes = conn.total_changes();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(conn.total_changes(), changes);
    let changed: bool = conn.query_row("SELECT EXISTS(SELECT * FROM excerpt EXCEPT SELECT * FROM original_excerpts) OR EXISTS(SELECT * FROM original_excerpts EXCEPT SELECT * FROM excerpt)", [], |row| row.get(0)).unwrap();
    assert!(!changed);
}

#[test]
fn activity_recovery_storage_upgrade_rolls_back_without_changing_original_activity() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TABLE operation_recovery;INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,CAST(x'61FF' AS TEXT),'update');CREATE TRIGGER reject_activity_recovery_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'activity-recovery-upgrade-failure');END").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("activity-recovery-upgrade-failure"));
    assert!(conn.prepare("SELECT * FROM operation_recovery").is_err());
    conn.execute_batch("DROP TRIGGER reject_activity_recovery_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT hex(operation_content_type) FROM operation",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "61FF"
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM operation_recovery", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn operation_subject_upgrade_preserves_original_bytes_and_rolls_back_all_structure() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TRIGGER trg_operation_subject;DROP INDEX idx_operation_subject_pending;DROP TRIGGER trg_operation_daily_update;ALTER TABLE operation DROP COLUMN subject;INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(9,100,9223372036854775800,CAST(x'61FF0062' AS TEXT),CAST(x'00FF' AS TEXT));CREATE TRIGGER reject_subject_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'subject-upgrade-failure'); END").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("subject-upgrade-failure"));
    assert!(conn.prepare("SELECT subject FROM operation").is_err());
    assert_eq!(conn.query_row("SELECT count(*) FROM sqlite_schema WHERE name IN ('trg_operation_subject','idx_operation_subject_pending')",[],|row|row.get::<_,i64>(0)).unwrap(),0);
    conn.execute_batch("DROP TRIGGER reject_subject_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(conn.query_row("SELECT operation_id,hex(operation_content_type),hex(operation_action),subject FROM operation",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,Option<String>>(3)?))).unwrap(),(9223372036854775800,"61FF0062".into(),"00FF".into(),None));
    conn.execute_batch("INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(200,42,'todo')").unwrap();
    assert_eq!(conn.query_row("SELECT json_extract(subject,'$.table'),json_extract(subject,'$.target') FROM operation WHERE operation_time=200",[],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))).unwrap(),("todo_item".into(),"42".into()));
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn operation_count_upgrade_preserves_raw_history_and_rolls_back_cache_shape_and_triggers() {
    let conn = Connection::open_in_memory().unwrap();
    let old = regex::Regex::new(r",\s*start_ms INTEGER,\s*end_ms INTEGER,\s*time_zone TEXT")
        .unwrap()
        .replace(MAIN_SCHEMA_SQL, "")
        .to_string();
    let old = regex::Regex::new(
        r"(?s)CREATE TRIGGER IF NOT EXISTS trg_operation_daily_(?:insert|update|delete)\b.*?END;",
    )
    .unwrap()
    .replace_all(&old, "")
    .to_string();
    let old = regex::Regex::new(r"CREATE INDEX IF NOT EXISTS idx_operation_daily_counts_end[^;]*;")
        .unwrap()
        .replace(&old, "")
        .replace(
            "ON operation(operation_time, operation_content_type, operation_id)",
            "ON operation(operation_time, operation_id)",
        );
    conn.execute_batch(&old).unwrap();
    conn.execute_batch("INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(7,100,9223372036854775800,CAST(x'61FF0062' AS TEXT),'update');INSERT INTO operation_daily_counts VALUES('old',777);CREATE TRIGGER fail_count_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'counts-upgrade-failure');END").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("counts-upgrade-failure"));
    assert!(conn
        .prepare("SELECT start_ms FROM operation_daily_counts")
        .is_err());
    assert_eq!(
        conn.query_row("SELECT count FROM operation_daily_counts", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        777
    );
    conn.execute_batch("DROP TRIGGER fail_count_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let raw = conn
        .query_row(
            "SELECT id,operation_id,hex(operation_content_type) FROM operation",
            [],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(raw, (7, 9223372036854775800, "61FF0062".into()));
    assert_eq!(
        conn.query_row(
            "SELECT count,start_ms,end_ms,time_zone FROM operation_daily_counts",
            [],
            |row| Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, Option<String>>(3)?
            ))
        )
        .unwrap(),
        (777, None, None, None)
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    conn.execute_batch("INSERT INTO operation_daily_counts VALUES('dirty',1,0,200,'UTC')")
        .unwrap();
    {
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute("UPDATE operation SET operation_time=150 WHERE id=7", [])
            .unwrap();
        assert_eq!(
            tx.query_row(
                "SELECT count(*) FROM operation_daily_counts WHERE date='dirty'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM operation_daily_counts WHERE date='dirty'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    conn.execute(
        "INSERT INTO operation(operation_time,operation_id)VALUES(150,2)",
        [],
    )
    .unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM operation_daily_counts WHERE date='dirty'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn pomodoro_timeline_upgrade_keeps_old_history_and_unknown_plans_null() {
    let conn = Connection::open_in_memory().unwrap();
    let pattern = regex::Regex::new(r",\s*calendar_plan TEXT\b").unwrap();
    let old = pattern.replace(MAIN_SCHEMA_SQL, "");
    assert_ne!(old, MAIN_SCHEMA_SQL);
    conn.execute_batch(&old).unwrap();
    conn.execute_batch("INSERT INTO pomodoro_sessions(id,preset_id,start_time,end_time,focus_ms,status,create_time,update_time)VALUES(1,1,100,500,400,'completed',10,20);CREATE TRIGGER reject_plan_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'plan-upgrade-failure');END").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("plan-upgrade-failure"));
    assert!(conn
        .prepare("SELECT calendar_plan FROM pomodoro_sessions")
        .is_err());
    conn.execute_batch("DROP TRIGGER reject_plan_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let row=conn.query_row("SELECT start_time,end_time,focus_ms,create_time,update_time,calendar_plan FROM pomodoro_sessions WHERE id=1",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?,row.get::<_,i64>(4)?,row.get::<_,Option<String>>(5)?))).unwrap();
    assert_eq!(row, (100, 500, 400, 10, 20, None));
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn pomodoro_v1_cache_upgrade_preserves_snapshot_and_rolls_back_storage_and_triggers() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute_batch("INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(10,40,CAST(x'61FF0062' AS TEXT),123,9223372036854775800,777);
      INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time)VALUES(20,10,700);
      DELETE FROM calendar_event_records;
      UPDATE schema_meta SET value='1' WHERE key='calendar_records_storage';
      DROP TRIGGER trg_calendar_pomodoro_record_source;
      CREATE TRIGGER trg_calendar_pomodoro_record_source AFTER INSERT ON pomodoro_calendar_mapping BEGIN DELETE FROM calendar_event_records WHERE id=NEW.calendar_event_id; END;
      CREATE TRIGGER reject_pomo_storage BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'pomo-storage-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("pomo-storage-failure"));
    assert_eq!(
        get_meta(&conn, "calendar_records_storage")
            .unwrap()
            .as_deref(),
        Some("1")
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM calendar_event_records", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert!(conn
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE name='trg_calendar_pomodoro_record_source'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap()
        .contains("DELETE FROM calendar_event_records"));
    conn.execute_batch("DROP TRIGGER reject_pomo_storage")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let snapshot=conn.query_row("SELECT create_time,CAST(title AS BLOB),start_date,update_time FROM calendar_event_records WHERE id=10",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,Vec<u8>>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?))).unwrap();
    assert_eq!(
        snapshot,
        (9223372036854775800, vec![97, 255, 0, 98], 123, 777)
    );
    assert_eq!(
        get_meta(&conn, "calendar_records_storage")
            .unwrap()
            .as_deref(),
        Some("2")
    );
    assert_eq!(
        conn.query_row(
            "SELECT kind FROM calendar_event_origins WHERE calendar_event_id=10",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "legacy"
    );
    conn.execute_batch("INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(11,40,'new snapshot',456,1,2);INSERT INTO pomodoro_calendar_mapping(pomodoro_session_id,calendar_event_id,create_time)VALUES(21,11,3)").unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT title FROM calendar_event_records WHERE id=11",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "new snapshot"
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    conn.execute_batch("DELETE FROM calendar_event_records WHERE id=11")
        .unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("日程规范记录缺失"));
}

#[test]
fn pomodoro_storage_does_not_reinterpret_an_existing_replica_log() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute_batch("INSERT INTO replica_state VALUES('main','source','epoch','profile','actor',1,1,1,x'0102',x'0304');INSERT INTO replica_events(id,actor,sequence,lamport,payload)VALUES('actor#1','actor',1,1,x'05');INSERT INTO replica_outbox(event_id)VALUES('actor#1');UPDATE schema_meta SET value='1' WHERE key='calendar_records_storage'").unwrap();
    let before = total_changes(&conn);
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("显式日志迁移"));
    assert_eq!(total_changes(&conn), before);
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM replica_outbox WHERE event_id='actor#1'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
fn calendar_canonical_upgrade_preserves_bytes_and_refuses_cache_reseeding() {
    let conn = Connection::open_in_memory().unwrap();
    let records =
        include_str!("../../../../../packages/db-schema/schema/main/58_calendar_event_records.sql")
            .trim();
    assert!(MAIN_SCHEMA_SQL.contains(records));
    conn.execute_batch(&MAIN_SCHEMA_SQL.replacen(records, "", 1))
        .unwrap();
    conn.execute_batch("INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(10,40,CAST(x'61FF0062' AS TEXT),123,9223372036854775800,777),(11,40,'legacy',456,2,3);
      INSERT INTO todo_calendar_mapping(todo_item_id,calendar_event_id,sync_type,recurrence_date,create_time)VALUES(27,11,'recurring',456,5);
      INSERT INTO calendar_group(id,name,is_system,create_time,update_time)VALUES(30,'system',1,1,1);
      INSERT INTO calendar(id,title,color,group_id,create_time,update_time)VALUES(41,'orphan markers','red',30,1,1);
      INSERT INTO calendar_event(id,calendar_id,title,start_date,create_time,update_time)VALUES(12,41,'old unlinked marker',0,1,1);
      CREATE TRIGGER reject_calendar_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'calendar-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("calendar-upgrade-failure"));
    assert!(conn
        .prepare("SELECT * FROM calendar_event_records")
        .is_err());
    conn.execute_batch("DROP TRIGGER reject_calendar_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let row=conn.query_row("SELECT create_time,CAST(title AS BLOB),start_date,update_time FROM calendar_event_records WHERE id=10",[],|row|Ok((row.get::<_,i64>(0)?,row.get::<_,Vec<u8>>(1)?,row.get::<_,i64>(2)?,row.get::<_,i64>(3)?))).unwrap();
    assert_eq!(row, (9223372036854775800, vec![97, 255, 0, 98], 123, 777));
    assert_eq!(
        conn.query_row(
            "SELECT kind FROM calendar_event_origins WHERE calendar_event_id=11",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "legacy"
    );
    assert_eq!(
        conn.query_row(
            "SELECT kind FROM calendar_event_origins WHERE calendar_event_id=12",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "legacy"
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    conn.execute_batch("DROP TABLE calendar_event_records")
        .unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("日程规范存储缺失"));
    assert!(conn
        .prepare("SELECT * FROM calendar_event_records")
        .is_err());
    assert_eq!(
        conn.query_row(
            "SELECT CAST(title AS BLOB) FROM calendar_event WHERE id=10",
            [],
            |row| row.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        vec![97, 255, 0, 98]
    );
}

#[test]
fn recovery_storage_upgrade_keeps_legacy_rows_and_rolls_back_partial_storage() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TABLE recovery_record_parts; DROP TABLE recovery_records;
      INSERT INTO todo_recurrence(id,todo_item_id,type,start_date,create_time,update_time) VALUES(1,220,'daily',1764639344972,1764639361212,1764639361212);
      CREATE TRIGGER reject_recovery_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'recovery-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("recovery-upgrade-failure"));
    assert!(conn.prepare("SELECT * FROM recovery_records").is_err());
    assert!(conn.prepare("SELECT * FROM recovery_record_parts").is_err());
    conn.execute_batch("DROP TRIGGER reject_recovery_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(conn.query_row("SELECT todo_item_id||':'||start_date||':'||create_time||':'||update_time FROM todo_recurrence WHERE id=1", [], |row| row.get::<_, String>(0)).unwrap(), "220:1764639344972:1764639361212:1764639361212");
    assert_eq!(
        conn.query_row("SELECT count(*) FROM recovery_records", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    conn.execute("INSERT INTO recovery_records VALUES('packet','origin','todo:220','missing-owner','todo_recurrence',3,1)",[]).unwrap();
    conn.execute(
        "INSERT INTO recovery_record_parts VALUES('packet',0,x'00FF01')",
        [],
    )
    .unwrap();
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    assert_eq!(
        conn.query_row(
            "SELECT data FROM recovery_record_parts WHERE record_id='packet'",
            [],
            |row| row.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        vec![0, 255, 1]
    );
}

#[test]
fn recurrence_rule_times_upgrade_keeps_unknown_metadata_null_and_rolls_back_columns() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("ALTER TABLE todo_recurrence_history DROP COLUMN rule_create_time;
      ALTER TABLE todo_recurrence_history DROP COLUMN rule_update_time;
      INSERT INTO todo_recurrence_history VALUES('legacy',220,7,'2026-01-01',NULL,13);
      CREATE TRIGGER reject_rule_time_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'rule-time-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("rule-time-upgrade-failure"));
    assert!(conn
        .prepare("SELECT rule_create_time FROM todo_recurrence_history")
        .is_err());
    conn.execute_batch("DROP TRIGGER reject_rule_time_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let row=conn.query_row("SELECT series_id,todo_item_id,todo_created_at,effective_date,rule_json,create_time,rule_create_time,rule_update_time FROM todo_recurrence_history",[],|row|Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?,row.get::<_,String>(3)?,row.get::<_,Option<String>>(4)?,row.get::<_,i64>(5)?,row.get::<_,Option<i64>>(6)?,row.get::<_,Option<i64>>(7)?))).unwrap();
    assert_eq!(
        row,
        (
            "legacy".into(),
            220,
            7,
            "2026-01-01".into(),
            None,
            13,
            None,
            None
        )
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn recurrence_projection_receipts_upgrade_without_adopting_or_dropping_legacy_rows() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TABLE todo_recurrence_projection_state;
      INSERT INTO todo_recurrence(id,todo_item_id,type,interval,start_date,create_time,update_time) VALUES(700,220,'daily',1,0,3,4);
      CREATE TRIGGER reject_projection_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'projection-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("projection-upgrade-failure"));
    assert!(conn
        .prepare("SELECT * FROM todo_recurrence_projection_state")
        .is_err());
    conn.execute_batch("DROP TRIGGER reject_projection_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM todo_recurrence_projection_state",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row("SELECT todo_item_id||':'||type||':'||create_time||':'||update_time FROM todo_recurrence WHERE id=700", [], |row| row.get::<_, String>(0))
            .unwrap(),
        "220:daily:3:4"
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn system_slots_upgrade_keeps_original_addresses_preferences_and_duplicate_history() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("ALTER TABLE calendar_group DROP COLUMN system_key; ALTER TABLE calendar DROP COLUMN system_key;
      INSERT INTO calendar_group(id,name,is_system,parent_group_id,create_time,update_time) VALUES(100,'系统日历',1,NULL,1,2),(102,'用户',0,NULL,1,2),(110,'待办清单',0,100,1,2),(111,'待办清单',0,100,1,2);
      INSERT INTO calendar(id,title,color,group_id,visible,pinned,order_index,create_time,update_time) VALUES(120,'截止任务','purple',110,0,1,42,3,4),(121,'截止任务','red',110,1,0,0,3,4),(122,'周期任务','green',110,1,0,0,3,4),(123,'番茄钟','red',100,1,0,0,3,4),(124,'截止任务','blue',102,1,0,0,3,4);
      CREATE TRIGGER reject_system_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'system-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("system-upgrade-failure"));
    assert!(conn.prepare("SELECT system_key FROM calendar").is_err());
    conn.execute_batch("DROP TRIGGER reject_system_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let keys = conn
        .prepare("SELECT id,system_key FROM calendar ORDER BY id")
        .unwrap()
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(
        keys,
        vec![
            (120, Some("todo:deadline".into())),
            (121, None),
            (122, Some("todo:recurring".into())),
            (123, Some("pomodoro:calendar".into())),
            (124, None)
        ]
    );
    assert_eq!(conn.query_row("SELECT color||':'||visible||':'||pinned||':'||order_index||':'||create_time||':'||update_time FROM calendar WHERE id=120",[],|row|row.get::<_,String>(0)).unwrap(),"purple:0:1:42:3:4");
    assert_eq!(
        conn.query_row("SELECT count(*) FROM calendar_group", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        4
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn adding_installation_scope_keeps_user_reminders_and_replaces_legacy_trigger_atomically() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TRIGGER trg_item_reminder_todo_reset; DROP TRIGGER trg_item_reminder_todo_delete; DROP TRIGGER trg_item_reminder_event_delete; DROP TABLE replica_install_context;
      CREATE TRIGGER trg_item_reminder_todo_reset AFTER UPDATE OF remind_before ON todo_item WHEN OLD.remind_before IS NOT NEW.remind_before BEGIN DELETE FROM item_reminder WHERE owner_type='todo' AND owner_id=NEW.id; END;
      INSERT INTO todo_group(id,title,create_time,update_time) VALUES(1,'group',1,1);
      INSERT INTO todo_item(id,group_id,title,create_time,update_time) VALUES(7,1,'task',2,2);
      INSERT INTO item_reminder VALUES('todo',7,60000);
      CREATE TRIGGER reject_install_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'install-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("install-upgrade-failure"));
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name='replica_install_context'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    conn.execute_batch("DROP TRIGGER reject_install_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT offset_ms FROM item_reminder", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        60000
    );
    let sql: String = conn
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE name='trg_item_reminder_todo_reset'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(sql.contains("replica_install_context"));
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    conn.execute("UPDATE todo_item SET remind_before=120000 WHERE id=7", [])
        .unwrap();
    assert_eq!(
        conn.query_row("SELECT count(*) FROM item_reminder", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn adding_publication_disputes_preserves_sealed_claims_and_raw_evidence() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch(
        "DROP TABLE replica_publication_disputes;
      INSERT INTO replica_publications VALUES('group','sealed claim');
      INSERT INTO replica_publication_members VALUES('actor#1','group');
      INSERT INTO replica_inbox VALUES('encoding',X'00FF',NULL,'invalid','retained reason');
      CREATE TRIGGER reject_dispute_upgrade BEFORE INSERT ON schema_meta
        WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'dispute-upgrade-failure'); END;",
    )
    .unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("dispute-upgrade-failure"));
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='replica_publication_disputes'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    conn.execute_batch("DROP TRIGGER reject_dispute_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute(
        "INSERT INTO replica_publication_disputes VALUES('conflicting claim')",
        [],
    )
    .unwrap();
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    assert_eq!(
        conn.query_row(
            "SELECT manifest FROM replica_publications WHERE id='group'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "sealed claim"
    );
    assert_eq!(
        conn.query_row(
            "SELECT manifest FROM replica_publication_disputes",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "conflicting claim"
    );
    assert_eq!(
        conn.query_row(
            "SELECT payload FROM replica_inbox WHERE encoding_id='encoding'",
            [],
            |row| row.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        vec![0, 255]
    );
}

#[test]
fn adding_publication_queue_keeps_original_events_and_recovery_links_across_upgrade() {
    let conn = Connection::open_in_memory().unwrap();
    conn.pragma_update(None, "foreign_keys", true).unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TABLE replica_publication_links; DROP TABLE replica_publication_pending;
      INSERT INTO replica_events(id,actor,sequence,lamport,payload) VALUES('actor#1','actor',1,1,X'00FF');
      INSERT INTO replica_outbox VALUES('actor#1');
      CREATE TRIGGER reject_queue_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash'
        BEGIN SELECT RAISE(ABORT,'queue-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("queue-upgrade-failure"));
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('replica_publication_pending','replica_publication_links')",[],|row|row.get::<_,i64>(0)).unwrap(),0);
    conn.execute_batch("DROP TRIGGER reject_queue_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT payload FROM replica_events WHERE id='actor#1'",
            [],
            |row| row.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        vec![0, 255]
    );
    assert_eq!(
        conn.query_row("SELECT event_id FROM replica_outbox", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "actor#1"
    );
    conn.execute_batch(
        "INSERT INTO replica_publication_pending VALUES('actor#1','retained error');
      INSERT INTO replica_publication_links VALUES('actor#1','scope','retained-scope');",
    )
    .unwrap();
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    assert_eq!(
        conn.query_row(
            "SELECT link_key FROM replica_publication_links WHERE event_id='actor#1'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "retained-scope"
    );
    assert!(conn
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query([])
        .unwrap()
        .next()
        .unwrap()
        .is_none());
}

#[test]
fn adding_publication_groups_preserves_existing_data_and_rolls_back_failed_upgrade() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TABLE replica_publication_members; DROP TABLE replica_publications;
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(7,1,2,'[]',0,1);
      CREATE TRIGGER reject_publication_upgrade BEFORE INSERT ON schema_meta
        WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'publication-upgrade-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("publication-upgrade-failure"));
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('replica_publications','replica_publication_members')",[],|row|row.get::<_,i64>(0)).unwrap(),0);
    conn.execute_batch("DROP TRIGGER reject_publication_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT content FROM contents WHERE id=7", [], |row| row
            .get::<_, String>(
            0
        ))
        .unwrap(),
        "[]"
    );
    conn.execute("INSERT INTO replica_publications VALUES('group','{\"id\":\"group\",\"events\":[\"actor#1\"]}')",[]).unwrap();
    conn.execute(
        "INSERT INTO replica_publication_members VALUES('actor#1','group')",
        [],
    )
    .unwrap();
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    assert_eq!(
        conn.query_row(
            "SELECT publication_id FROM replica_publication_members WHERE event_id='actor#1'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "group"
    );
}

#[test]
fn adding_cache_receipts_preserves_current_version_checkpoint_and_pending_intents() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TABLE content_document_cache_receipts;
      INSERT INTO library_identity VALUES(1,'source','base',NULL,1);
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'stable',4,'[]','original');
      INSERT INTO content_document_states VALUES(1,'original','retained',X'00FF');
      INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'原名',1,1,1);
      UPDATE articles SET title='待转换',update_time=9;").unwrap();
    let before: String = conn
        .query_row("SELECT payload FROM content_document_intents", [], |row| {
            row.get(0)
        })
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT state FROM content_document_states", [], |row| row
            .get::<_, Vec<
            u8,
        >>(
            0
        ))
        .unwrap(),
        vec![0, 255]
    );
    assert_eq!(
        conn.query_row("SELECT payload FROM content_document_intents", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        before
    );
    conn.execute(
        "INSERT INTO content_document_cache_receipts VALUES(1,'cache','revision','retained')",
        [],
    )
    .unwrap();
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
    assert_eq!(
        conn.query_row(
            "SELECT cache_revision FROM content_document_cache_receipts",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "revision"
    );
}

#[test]
fn established_state_upgrade_preserves_checkpoints_and_rolls_back_on_failure() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TRIGGER content_document_state_established;
      DROP TRIGGER content_initial_intent;
      DROP TRIGGER content_article_title_intent; DROP TRIGGER content_project_title_intent;
      ALTER TABLE content_documents DROP COLUMN state_established;
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,'[]',0,1),(2,1,2,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)
        VALUES(1,'established',4,'[]','original'),(2,'not-established',4,'[]','original');
      INSERT INTO content_document_states VALUES(1,'original','retained',X'00FF');
      CREATE TRIGGER reject_witness_migration BEFORE INSERT ON schema_meta
        WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'witness-migration-failure'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("witness-migration-failure"));
    let columns = conn
        .prepare("PRAGMA table_info(content_documents)")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(1))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert!(!columns.iter().any(|column| column == "state_established"));
    conn.execute_batch("DROP TRIGGER reject_witness_migration")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let flags = conn
        .prepare("SELECT state_established FROM content_documents ORDER BY content_id")
        .unwrap()
        .query_map([], |row| row.get::<_, bool>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(flags, vec![true, false]);
    assert_eq!(
        conn.query_row(
            "SELECT state FROM content_document_states WHERE content_id=1",
            [],
            |row| row.get::<_, Vec<u8>>(0)
        )
        .unwrap(),
        vec![0, 255]
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn title_intent_upgrade_preserves_pending_writes_and_records_write_time() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&MAIN_SCHEMA_SQL.replace(",\u{0027}time\u{0027},NEW.update_time", ""))
        .unwrap();
    conn.execute_batch("INSERT INTO library_identity VALUES(1,'source','base',NULL,1);
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'stable',4,'[]','original');
      INSERT INTO content_document_states VALUES(1,'original','retained',X'00');
      INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'旧标题',1,1,1);
      UPDATE articles SET title='升级前修改',update_time=10;").unwrap();
    let before: String = conn
        .query_row("SELECT payload FROM content_document_intents", [], |row| {
            row.get(0)
        })
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT payload FROM content_document_intents", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap(),
        before
    );
    conn.execute_batch("UPDATE articles SET title='升级后修改',update_time=20")
        .unwrap();
    let next: String = conn
        .query_row(
            "SELECT payload FROM content_document_intents ORDER BY sequence DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&next).unwrap(),
        serde_json::json!({"before":"升级前修改","after":"升级后修改","time":20})
    );
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn row_id_upgrade_preserves_data_and_deleted_high_water() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&MAIN_SCHEMA_SQL.replace(" AUTOINCREMENT", ""))
        .unwrap();
    conn.execute_batch("ALTER TABLE cards ADD COLUMN extra TEXT;
      INSERT INTO contents(id,create_time,update_time,content) VALUES(10,1,1,'原正文');
      INSERT INTO cards(id,create_time,update_time,content_id,extra) VALUES(7,1,1,10,'额外字段');
      CREATE TABLE migration_child(id INTEGER PRIMARY KEY,content_id INTEGER REFERENCES contents(id) ON DELETE CASCADE);
      INSERT INTO migration_child VALUES(1,10);
      CREATE INDEX idx_cards_extra ON cards(extra);
      CREATE VIEW migration_view AS SELECT content FROM contents;
      CREATE TRIGGER migration_update AFTER UPDATE ON contents BEGIN UPDATE cards SET extra='已触发' WHERE id=7; END;
      INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action) VALUES(1,800,'card','delete');
      INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('card','810','article','7','derived',1);
      INSERT INTO migration_meta VALUES('task:id-seq:contents','900');
      INSERT INTO schema_meta VALUES('main_schema_version','13',1);").unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT content FROM migration_view", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "原正文"
    );
    assert_eq!(
        conn.query_row("SELECT extra FROM cards WHERE id=7", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "额外字段"
    );
    assert_eq!(
        conn.query_row("SELECT content_id FROM migration_child", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        10
    );
    conn.execute("INSERT INTO cards(create_time,update_time) VALUES(2,2)", [])
        .unwrap();
    assert_eq!(conn.last_insert_rowid(), 811);
    conn.execute(
        "INSERT INTO contents(create_time,update_time) VALUES(2,2)",
        [],
    )
    .unwrap();
    assert_eq!(conn.last_insert_rowid(), 901);
    conn.execute("UPDATE contents SET count=1 WHERE id=10", [])
        .unwrap();
    assert_eq!(
        conn.query_row("SELECT extra FROM cards WHERE id=7", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "已触发"
    );
    assert!(row_ids::foreign_key_errors(&conn).unwrap().is_empty());
    let changes = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), changes);
}

#[test]
fn deleted_row_ids_are_not_reused_after_reopen_and_manual_allocation() {
    let directory = std::env::temp_dir().join(format!("tau-row-id-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    let filename = directory.join("test.db");
    let mut conn = Connection::open(&filename).unwrap();
    ensure_main_schema(&conn).unwrap();
    for (table, columns, values) in [
        ("cards", "create_time,update_time", "1,1"),
        ("articles", "title,create_time,update_time", "'文章',1,1"),
        (
            "project_item",
            "title,create_time,update_time",
            "'文档',1,1",
        ),
        ("contents", "create_time,update_time", "1,1"),
    ] {
        let insert = format!("INSERT INTO {table}({columns}) VALUES({values})");
        conn.execute(&insert, []).unwrap();
        let first = conn.last_insert_rowid();
        conn.execute(&format!("DELETE FROM {table} WHERE id=?1"), [first])
            .unwrap();
        conn.close().unwrap();
        conn = Connection::open(&filename).unwrap();
        ensure_main_schema(&conn).unwrap();
        conn.execute(&insert, []).unwrap();
        assert!(conn.last_insert_rowid() > first);
    }
    conn.execute_batch("INSERT INTO contents(id,create_time,update_time) VALUES(30,1,1); DELETE FROM contents WHERE id=30;").unwrap();
    assert_eq!(
        super::super::assistant_tasks::next_id(&conn, "contents").unwrap(),
        31
    );
    drop(conn);
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn failed_row_id_upgrade_rolls_back_and_restores_foreign_keys() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&MAIN_SCHEMA_SQL.replace(" AUTOINCREMENT", ""))
        .unwrap();
    conn.execute_batch("INSERT INTO contents(id,create_time,update_time,content) VALUES(10,1,1,'保留正文');
        INSERT INTO schema_meta VALUES('main_schema_version','13',1);
        CREATE TRIGGER migration_reject BEFORE INSERT ON schema_meta BEGIN SELECT RAISE(ABORT,'拒绝提交'); END;").unwrap();
    assert!(ensure_main_schema(&conn).unwrap_err().contains("拒绝提交"));
    let sql: String = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE name='contents'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!sql.contains("AUTOINCREMENT"));
    assert_eq!(
        get_meta(&conn, "main_schema_version").unwrap().as_deref(),
        Some("13")
    );
    assert_eq!(
        conn.query_row("SELECT content FROM contents WHERE id=10", [], |row| row
            .get::<_, String>(
            0
        ))
        .unwrap(),
        "保留正文"
    );
    assert!(conn
        .pragma_query_value(None, "foreign_keys", |row| row.get::<_, bool>(0))
        .unwrap());
}

fn total_changes(conn: &Connection) -> i64 {
    conn.query_row("SELECT total_changes()", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn fresh_database_is_initialized_at_current_schema_version() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        get_meta(&conn, "main_schema_version").unwrap(),
        Some(main_schema_version().to_string())
    );
    let tables: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='contents'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tables, 1);
    // 重复打开幂等，不再触发任何写
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        get_meta(&conn, "main_schema_version").unwrap(),
        Some(main_schema_version().to_string())
    );
}

#[test]
fn schema_hash_drift_adds_missing_indexes_at_same_version() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    // 同版本号下模拟 schema 演进：删掉一个索引并使 hash 失效，重新打开应按当前 schema 重建
    conn.execute_batch("DROP INDEX idx_contents_update_time;")
        .unwrap();
    set_meta(&conn, "main_schema_hash", "stale").unwrap();
    ensure_main_schema(&conn).unwrap();
    let index: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='idx_contents_update_time'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(index, 1);
    assert_eq!(
        get_meta(&conn, "main_schema_hash").unwrap().as_deref(),
        Some(compute_hash(MAIN_SCHEMA_SQL).as_str())
    );
}

#[test]
fn version_markers_do_not_block_opening_or_remove_data() {
    for version in [
        None,
        Some("4"),
        Some("5"),
        Some("6"),
        Some("7"),
        Some("8"),
        Some("9"),
        Some("999"),
    ] {
        let conn = Connection::open_in_memory().unwrap();
        ensure_main_schema(&conn).unwrap();
        conn.execute_batch(
            "ALTER TABLE cards ADD COLUMN links TEXT;
            CREATE TABLE questions(id INTEGER PRIMARY KEY, content TEXT);
            INSERT INTO questions VALUES (1, '保留原数据');",
        )
        .unwrap();
        if let Some(version) = version {
            set_meta(&conn, "main_schema_version", version).unwrap();
        } else {
            conn.execute_batch("DROP TABLE schema_meta").unwrap();
        }
        ensure_main_schema(&conn).unwrap();
        assert_eq!(
            get_meta(&conn, "main_schema_version").unwrap(),
            Some(main_schema_version().to_string())
        );
        assert_eq!(
            conn.query_row("SELECT content FROM questions", [], |row| row
                .get::<_, String>(0))
                .unwrap(),
            "保留原数据"
        );
        let before = total_changes(&conn);
        ensure_main_schema(&conn).unwrap();
        assert_eq!(total_changes(&conn), before);
    }
}

#[test]
fn current_baseline_has_no_card_links_and_seeds_web_provider() {
    let conn = Connection::open_in_memory().unwrap();
    ensure_main_schema(&conn).unwrap();
    let retired: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('cards') WHERE name='links'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retired, 0);
    assert_eq!(
        conn.query_row(
            "SELECT label FROM excerpt_provider WHERE source_type='web'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "网页"
    );
    let before = total_changes(&conn);
    ensure_main_schema(&conn).unwrap();
    assert_eq!(total_changes(&conn), before);
}

#[test]
fn failed_initialization_does_not_leave_partial_schema_or_version() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE VIEW contents AS SELECT 1 AS id")
        .unwrap();
    assert!(ensure_main_schema(&conn).is_err());
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

const OLD_PLUGIN_RECEIPTS:&str="CREATE TABLE plugin_create_receipts(plugin_id TEXT NOT NULL,request_id TEXT NOT NULL,input_hash TEXT NOT NULL,entity TEXT NOT NULL CHECK(entity IN ('todo','event')),entity_id INTEGER NOT NULL,created_at INTEGER NOT NULL,operation_id TEXT NOT NULL,retired INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(plugin_id,request_id)) WITHOUT ROWID; INSERT INTO plugin_create_receipts VALUES('p','a','h','todo',7,1,'op-a',0),('p','b','h','event',8,2,'op-b',1);";
#[test]
fn directory_receipt_upgrade_preserves_old_rows_and_retirement() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(OLD_PLUGIN_RECEIPTS).unwrap();
    ensure_main_schema(&db).unwrap();
    let old: Vec<(String, bool)> = db
        .prepare("SELECT request_id,retired FROM plugin_create_receipts ORDER BY request_id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(old, vec![("a".into(), false), ("b".into(), true)]);
    db.execute_batch("INSERT INTO todo_group(id,title,create_time,update_time) VALUES(7,'目录',1,1);INSERT INTO plugin_create_receipts VALUES('p','c','h','todo-list',7,1,'op-c',0);DELETE FROM todo_group WHERE id=7").unwrap();
    assert!(db
        .query_row(
            "SELECT retired FROM plugin_create_receipts WHERE request_id='c'",
            [],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    ensure_main_schema(&db).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM plugin_create_receipts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        3
    );
}
#[test]
fn directory_receipt_upgrade_failure_restores_old_constraint_and_rows() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(OLD_PLUGIN_RECEIPTS).unwrap();
    db.execute_batch("CREATE TABLE data_change_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,domain TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL);INSERT INTO data_change_log VALUES(900,'calendar','9','upsert')").unwrap();
    db.execute_batch("CREATE TABLE schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL CHECK(key<>'main_schema_version' OR value='14'),updated_at INTEGER)").unwrap();
    assert!(ensure_main_schema(&db).is_err());
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM plugin_create_receipts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert!(db
        .execute(
            "INSERT INTO plugin_create_receipts VALUES('p','c','h','calendar',1,1,'op',0)",
            []
        )
        .is_err());
    assert!(needs_receipt_upgrade(&db).unwrap());
    assert!(db.prepare("SELECT action FROM data_change_log").is_err());
    assert_eq!(
        db.query_row("SELECT seq FROM data_change_log", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        900
    );
}

#[test]
fn object_notification_upgrade_preserves_log_rows_and_sequence() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE data_change_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,domain TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')));INSERT INTO data_change_log VALUES(900,'calendar','9','upsert')").unwrap();
    ensure_main_schema(&conn).unwrap();
    let old: (i64, String, Option<String>) = conn
        .query_row(
            "SELECT seq,operation,action FROM data_change_log WHERE seq=900",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(old, (900, "upsert".into(), None));
    conn.execute_batch("INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(1,'新日历','blue',1,1)").unwrap();
    let row: (i64, String) = conn
        .query_row(
            "SELECT seq,action FROM data_change_log WHERE entity_id='1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, (901, "created".into()));
    ensure_main_schema(&conn).unwrap();
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM data_change_log", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn existing_capture_triggers_upgrade_to_exact_object_actions() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP TRIGGER dc_calendar_insert;CREATE TRIGGER dc_calendar_insert AFTER INSERT ON calendar BEGIN INSERT INTO data_change_log(domain,entity_id,operation) VALUES('calendar',CAST(NEW.id AS TEXT),'upsert'); END;").unwrap();
    ensure_main_schema(&conn).unwrap();
    conn.execute_batch("INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(1,'新日历','blue',1,1)").unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT action FROM data_change_log WHERE domain='calendar' AND entity_id='1'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "created"
    );
}

#[test]
fn calendar_time_upgrade_keeps_legacy_reads_and_guards_time_edits() {
    let conn = Connection::open_in_memory().unwrap();
    // 同一用例可在完整 v17 快照结构上压测；默认只构造此次迁移依赖的旧表。
    let fixture = std::env::var("TAU_CALENDAR_V17_SQL").ok();
    let schema=fixture.as_ref().map(|f|std::fs::read_to_string(f).unwrap()).unwrap_or_else(||"CREATE TABLE calendar_event(id INTEGER PRIMARY KEY AUTOINCREMENT,create_time INTEGER NOT NULL,update_time INTEGER NOT NULL,calendar_id INTEGER NOT NULL,title TEXT NOT NULL,detail_content_id INTEGER DEFAULT 0,start_date INTEGER NOT NULL,end_date INTEGER,start_time INTEGER,end_time INTEGER,color TEXT,all_day INTEGER DEFAULT 0,todo_item_id INTEGER)".into());
    conn.execute_batch(&schema).unwrap();
    let count = if fixture.is_some() { 20000 } else { 2 };
    conn.execute("WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<?1) INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,start_date,start_time,end_time,all_day) SELECT i,1,1,1,'历史',i*86400000,540,600,0 FROM series",[count]).unwrap();
    conn.execute_batch("CREATE TEMP TABLE old_rows AS SELECT * FROM calendar_event")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    set_meta(&conn, "main_schema_version", "17").unwrap();
    ensure_main_schema(&conn).unwrap();
    let count_after:i64=conn.query_row("SELECT count(*) FROM calendar_event WHERE start_utc_ms IS NULL AND start_time_zone IS NULL",[],|r|r.get(0)).unwrap();
    assert_eq!(count, count_after);
    let changed:bool=conn.query_row("SELECT EXISTS(SELECT * FROM old_rows EXCEPT SELECT id,create_time,update_time,calendar_id,title,detail_content_id,start_date,end_date,start_time,end_time,color,all_day,todo_item_id FROM calendar_event)",[],|r|r.get(0)).unwrap();
    assert!(!changed);
    conn.execute("UPDATE calendar_event SET start_utc_ms=90000000,end_utc_ms=93600000,start_time_zone='UTC',end_time_zone='UTC' WHERE id=1",[]).unwrap();
    set_meta(&conn, "main_schema_version", "17").unwrap();
    conn.execute("UPDATE calendar_event SET title='旧端改名' WHERE id=1", [])
        .unwrap();
    assert!(conn
        .execute("UPDATE calendar_event SET start_time=20 WHERE id=1", [])
        .unwrap_err()
        .to_string()
        .contains("请升级 Tau"));
    ensure_main_schema(&conn).unwrap();
    let item: (String, i64, String) = conn
        .query_row(
            "SELECT title,start_utc_ms,start_time_zone FROM calendar_event WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(item, ("旧端改名".into(), 90000000, "UTC".into()));
    assert_eq!(
        get_meta(&conn, "main_schema_version").unwrap().unwrap(),
        main_schema_version().to_string()
    );
    assert_eq!(
        conn.pragma_query_value(None, "integrity_check", |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
}

#[test]
fn calendar_location_upgrade_preserves_old_events_and_rolls_back_before_retry() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE calendar_event(
      id INTEGER PRIMARY KEY AUTOINCREMENT,create_time INTEGER NOT NULL,update_time INTEGER NOT NULL,
      calendar_id INTEGER NOT NULL,title TEXT NOT NULL,detail_content_id INTEGER DEFAULT 0,
      start_date INTEGER NOT NULL,end_date INTEGER,start_time INTEGER,end_time INTEGER,color TEXT,
      all_day INTEGER DEFAULT 0,todo_item_id INTEGER,start_utc_ms INTEGER,end_utc_ms INTEGER,
      start_time_zone TEXT,end_time_zone TEXT);
      INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,start_date,start_time,end_time)
        VALUES(41,1,2,1,'旧日程',0,540,600);
      CREATE TABLE schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
      INSERT INTO schema_meta VALUES('main_schema_version','23',1),('main_schema_hash','old',1);
      CREATE TRIGGER fail_location_upgrade BEFORE UPDATE ON schema_meta
        WHEN NEW.key='main_schema_version' BEGIN SELECT RAISE(ABORT,'upgrade interrupted'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("upgrade interrupted"));
    assert!(conn.prepare("SELECT location FROM calendar_event").is_err());
    assert_eq!(
        get_meta(&conn, "main_schema_version").unwrap().as_deref(),
        Some("23")
    );
    conn.execute_batch("DROP TRIGGER fail_location_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let row: (String, i64, i64, Option<String>) = conn
        .query_row(
            "SELECT title,start_time,end_time,location FROM calendar_event WHERE id=41",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(row, ("旧日程".into(), 540, 600, None));
    for update in [
        "UPDATE calendar_event SET location='市图书馆' WHERE id=41",
        "UPDATE calendar_event SET location='线上',start_utc_ms=32400000,end_utc_ms=36000000,start_time_zone='UTC',end_time_zone='UTC' WHERE id=41",
    ] {
        conn.execute_batch("DELETE FROM data_change_log").unwrap();
        conn.execute_batch(update).unwrap();
        let mut stmt = conn.prepare("SELECT domain,operation,action FROM data_change_log").unwrap();
        let logs = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?)))
            .unwrap().collect::<Result<Vec<_>,_>>().unwrap();
        assert_eq!(logs, vec![("event".into(),"upsert".into(),"updated".into())]);
    }
    conn.execute_batch("UPDATE calendar_event SET title='旧端改名' WHERE id=41")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let row: (String, String) = conn
        .query_row(
            "SELECT title,location FROM calendar_event WHERE id=41",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, ("旧端改名".into(), "线上".into()));
}

#[test]
fn linked_tags_upgrade_and_native_writes_preserve_shared_metadata() {
    let rules = include_str!("../../../../../packages/db-schema/schema/main/92_linked_tags.sql");
    let previous = MAIN_SCHEMA_SQL.replace(rules.trim(), "");
    assert_ne!(previous, MAIN_SCHEMA_SQL);
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&previous).unwrap();
    conn.execute_batch(
        "INSERT INTO contents(id,create_time,update_time,content,ref_count) VALUES(1,1,1,'[]',3);
         INSERT INTO cards(id,create_time,update_time,content_id,tags) VALUES(1,1,1,1,'[\"卡片\"]');
         INSERT INTO articles(id,title,create_time,update_time,content_id,tags) VALUES(1,'文章',1,1,1,'[\"文章\"]');
         INSERT INTO project_item(id,title,create_time,update_time,content_id,tags,project_item_type) VALUES(1,'文档',1,1,1,'[\"文档\"]','document');
         INSERT INTO white_boards(id,title,description,create_time,update_time,tags) VALUES(1,'白板','',1,1,'[\"白板\"]');
         INSERT INTO project_item(id,title,create_time,update_time,content_id,tags,project_item_type,ref_type,ref_id) VALUES(2,'白板入口',1,1,0,'[\"项目\"]','white-board','white-board',1);",
    ).unwrap();
    ensure_main_schema(&conn).unwrap();
    let tags = |table: &str, id: i64| -> Vec<String> {
        let raw: String = conn
            .query_row(
                &format!("SELECT tags FROM {table} WHERE id=?1"),
                [id],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&raw).unwrap()
    };
    let expected: std::collections::BTreeSet<String> = ["卡片", "文章", "文档"]
        .iter()
        .map(|tag| (*tag).to_owned())
        .collect();
    for table in ["cards", "articles", "project_item"] {
        assert_eq!(
            tags(table, 1)
                .into_iter()
                .collect::<std::collections::BTreeSet<_>>(),
            expected
        );
    }
    for table in ["cards", "articles", "project_item"] {
        conn.execute(
            &format!("UPDATE {table} SET tags='[\"新标签\"]' WHERE id=1"),
            [],
        )
        .unwrap();
        for owner in ["cards", "articles", "project_item"] {
            assert_eq!(tags(owner, 1), vec!["新标签"]);
        }
        conn.execute(&format!("UPDATE {table} SET tags='[]' WHERE id=1"), [])
            .unwrap();
        for owner in ["cards", "articles", "project_item"] {
            assert!(tags(owner, 1).is_empty());
        }
    }
    assert_eq!(tags("white_boards", 1), vec!["白板", "项目"]);
    conn.execute("UPDATE project_item SET tags='[]' WHERE id=2", [])
        .unwrap();
    assert!(tags("white_boards", 1).is_empty());
    conn.execute("UPDATE white_boards SET tags='[\"画布\"]' WHERE id=1", [])
        .unwrap();
    assert_eq!(tags("project_item", 2), vec!["画布"]);
    conn.execute_batch("BEGIN;UPDATE cards SET tags='[\"回滚\"]' WHERE id=1;ROLLBACK;")
        .unwrap();
    assert!(tags("cards", 1).is_empty());
    assert!(tags("articles", 1).is_empty());
    let before: i64 = conn
        .query_row("SELECT count(*) FROM operation", [], |row| row.get(0))
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    let after: i64 = conn
        .query_row("SELECT count(*) FROM operation", [], |row| row.get(0))
        .unwrap();
    assert_eq!(before, after);
    let body: (String, i64) = conn
        .query_row(
            "SELECT content,ref_count FROM contents WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(body, ("[]".to_owned(), 3));
}

#[test]
#[ignore = "由显式历史压缩压测提供实际资料库的一致性副本"]
fn actual_history_compression_exchange() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    let directory = std::path::PathBuf::from(std::env::var("TAU_HISTORY_COMPRESSION_DIR").unwrap())
        .canonicalize()
        .unwrap();
    assert!(directory.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    assert!(directory
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("tau-history-compression-"));
    let expected: serde_json::Value =
        serde_json::from_slice(&std::fs::read(directory.join("expected.json")).unwrap()).unwrap();
    let versions = expected.as_array().unwrap();
    let verify = |conn: &Connection| {
        for version in versions {
            let document = version["document"].as_str().unwrap();
            let sequence = version["sequence"].as_i64().unwrap();
            let (payload,codec,key,metadata):(Vec<u8>,String,String,String)=conn.query_row("SELECT state,payload_codec,version_key,metadata FROM content_history_versions WHERE document_id=?1 AND sequence=?2",params![document,sequence],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
            let decoded = crate::history_payload::decode(&codec, &payload).unwrap();
            assert_eq!(
                format!("{:x}", Sha256::digest(&decoded)),
                version["hash"].as_str().unwrap()
            );
            assert_eq!(key, version["versionKey"].as_str().unwrap());
            assert_eq!(metadata, version["metadata"].as_str().unwrap());
            let read = crate::history_archive::read_versions(conn, document, None, Some(sequence))
                .unwrap();
            let chain: Vec<String> = read["updates"]
                .as_array()
                .unwrap()
                .iter()
                .map(|value| {
                    format!(
                        "{:x}",
                        Sha256::digest(STANDARD.decode(value.as_str().unwrap()).unwrap())
                    )
                })
                .collect();
            assert_eq!(serde_json::json!(chain), version["chain"]);
        }
        let check: String = conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(check, "ok");
        let errors: i64 = conn
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(errors, 0);
    };
    let desktop = Connection::open_with_flags(
        directory.join("desktop.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .unwrap();
    verify(&desktop);
    drop(desktop);
    let target = directory.join("mobile.db");
    for suffix in ["", "-wal", "-shm"] {
        let file = std::path::PathBuf::from(format!("{}{suffix}", target.to_string_lossy()));
        if file.exists() {
            std::fs::remove_file(file).unwrap();
        }
    }
    std::fs::copy(directory.join("baseline.db"), &target).unwrap();
    let conn = Connection::open(&target).unwrap();
    ensure_main_schema(&conn).unwrap();
    verify(&conn);
    let source: serde_json::Value =
        serde_json::from_slice(&std::fs::read(directory.join("source.json")).unwrap()).unwrap();
    let now = chrono::DateTime::parse_from_rfc3339(source["createdAt"].as_str().unwrap())
        .unwrap()
        .timestamp_millis();
    let fresh = crate::history_compression::compress(&conn, now, 100000).unwrap();
    assert_eq!(fresh.compressed, 0);
    let started = std::time::Instant::now();
    let result =
        crate::history_compression::compress(&conn, now + 45 * 86_400_000, 100000).unwrap();
    assert!(result.compressed > 0);
    verify(&conn);
    let repeated =
        crate::history_compression::compress(&conn, now + 45 * 86_400_000, 100000).unwrap();
    assert_eq!(repeated.compressed, 0);
    std::fs::write(directory.join("native-report.json"),serde_json::to_vec_pretty(&serde_json::json!({"passed":true,"versions":versions.len(),"result":result,"elapsedMs":started.elapsed().as_millis(),"allPayloadBytes":true,"allReadChains":true,"integrity":true,"foreignKeys":true,"idempotent":true})).unwrap()).unwrap();
    println!("HISTORY_COMPRESSION_EXCHANGE_OK");
}

#[test]
#[ignore = "由显式条数保留压测提供实际资料库副本和真实 Yjs 更新"]
fn actual_history_retention_exchange() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    let root = std::path::PathBuf::from(std::env::var("TAU_HISTORY_RETENTION_DIR").unwrap())
        .canonicalize()
        .unwrap();
    assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    assert!(root
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("tau-history-retention-"));
    let expected: serde_json::Value =
        serde_json::from_slice(&std::fs::read(root.join("retention-expected.json")).unwrap())
            .unwrap();
    fn verify(conn: &Connection, expected: &serde_json::Value) {
        for row in expected.as_array().unwrap() {
            let value = crate::history_archive::read_versions(
                conn,
                row["document"].as_str().unwrap(),
                None,
                row["sequence"].as_i64(),
            )
            .unwrap();
            assert_eq!(value["versionKey"], row["key"]);
            assert_eq!(value["previousSequence"], row["previous"]);
            for (updates, hashes) in [("updates", "chain"), ("previousUpdates", "previousChain")] {
                let actual: Vec<String> = value[updates]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|v| {
                        format!(
                            "{:x}",
                            Sha256::digest(STANDARD.decode(v.as_str().unwrap()).unwrap())
                        )
                    })
                    .collect();
                assert_eq!(serde_json::json!(actual), row[hashes]);
            }
        }
        let check: String = conn
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(check, "ok");
        assert!(!conn
            .prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap());
    }
    std::fs::copy(root.join("baseline.db"), root.join("native-baseline.db")).unwrap();
    let baseline = Connection::open(root.join("native-baseline.db")).unwrap();
    ensure_main_schema(&baseline).unwrap();
    let retired: i64 = baseline
        .query_row(
            "SELECT count(*) FROM content_history_versions WHERE retired=1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(retired, 0);
    drop(baseline);

    let target = root.join("native.db");
    let cache_path = root.join("native-cache.db");
    if cache_path.exists() {
        std::fs::remove_file(&cache_path).unwrap();
    }
    std::fs::copy(root.join("prepared.db"), &target).unwrap();
    let mut conn = Connection::open(&target).unwrap();
    ensure_main_schema(&conn).unwrap();
    let cache = Connection::open(&cache_path).unwrap();
    crate::content_history::prepare(&cache).unwrap();
    drop(cache);
    conn.execute(
        "ATTACH DATABASE ?1 AS history_cache",
        [cache_path.to_string_lossy().as_ref()],
    )
    .unwrap();
    crate::history_payload::prepare_backup(&conn).unwrap();
    conn.execute_batch("INSERT INTO history_cache.library_history_backup(cache_id,sequence,version_key,previous_key,target_key,checkpoint,metadata,state,payload_codec,retired)
      SELECT json_array(l.source_id,v.document_id),v.sequence,v.version_key,json_extract(v.previous_id,'$[1]'),json_extract(v.target_id,'$[1]'),v.checkpoint,v.metadata,v.state,v.payload_codec,v.retired FROM content_history_versions v JOIN library_identity l ON l.id=1;
      DETACH DATABASE history_cache;").unwrap();
    let started = std::time::Instant::now();
    let mut processed = 0;
    while crate::history_retention::retain(&conn).unwrap() {
        processed += 1;
    }
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
    verify(&conn, &expected);
    crate::history_archive::capture(&mut conn, &cache_path, None, true, None).unwrap();
    verify(&conn, &expected);
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    drop(conn);
    std::fs::copy(root.join("prepared.db"), &target).unwrap();
    let mut conn = Connection::open(&target).unwrap();
    ensure_main_schema(&conn).unwrap();
    crate::history_archive::capture(&mut conn, &cache_path, None, true, None).unwrap();
    verify(&conn, &expected);

    let input: serde_json::Value =
        serde_json::from_slice(&std::fs::read(root.join("phone-updates.json")).unwrap()).unwrap();
    let cache = Connection::open(&cache_path).unwrap();
    let metadata = serde_json::json!({"mode":"local","baselineId":"retention-phone","source":{"librarySourceId":input["sourceId"],"contentDocumentId":input["document"]}});
    for (i, update) in input["updates"].as_array().unwrap().iter().enumerate() {
        let write: crate::content_history::ContentHistoryWrite = serde_json::from_value(
            serde_json::json!({"operationId":format!("retention-phone-{i}")}),
        )
        .unwrap();
        crate::content_history::record(
            &cache,
            &metadata,
            &STANDARD.decode(update.as_str().unwrap()).unwrap(),
            i == 0,
            Some(&write),
        )
        .unwrap();
    }
    let newest: i64 = conn
        .query_row(
            "SELECT max(json_extract(metadata,'$.time')) FROM content_history_versions",
            [],
            |r| r.get(0),
        )
        .unwrap();
    cache.execute("UPDATE local_content_history SET metadata=json_set(metadata,'$.time',?1+sequence) WHERE json_extract(metadata,'$.kind')!='baseline'",[newest+1]).unwrap();
    drop(cache);
    crate::history_archive::capture(&mut conn, &cache_path, None, true, None).unwrap();
    let visible:i64=conn.query_row("SELECT count(*) FROM content_history_versions WHERE document_id=?1 AND retired=0 AND json_extract(metadata,'$.kind')!='baseline'",[input["document"].as_str().unwrap()],|r|r.get(0)).unwrap();
    assert_eq!(visible, 100);
    let phone:i64=conn.query_row("SELECT count(*) FROM content_history_versions WHERE retired=0 AND version_key LIKE 'op:retention-phone-%'",[],|r|r.get(0)).unwrap();
    assert_eq!(phone, 3);
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    drop(conn);
    std::fs::write(root.join("native-retention-report.json"),serde_json::to_vec_pretty(&serde_json::json!({"passed":true,"processed":processed,"elapsedMs":elapsed_ms,"retained":100,"chainAndPreviousHashes":true,"oldCache":true,"oldLibrary":true,"phoneEdits":phone})).unwrap()).unwrap();
    println!("HISTORY_RETENTION_EXCHANGE_OK");
}

#[test]
fn task_validation_view_upgrade_preserves_body_and_rejects_duplicate_ids() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(MAIN_SCHEMA_SQL).unwrap();
    conn.execute_batch("DROP VIEW document_task_invalid_parts; CREATE VIEW document_task_invalid_parts AS SELECT id AS content_id,'' AS part_key,'outdated' AS reason FROM contents WHERE 0;").unwrap();
    let body = r#"[{"type":"check-list-item","taskId":"a","children":[{"text":"待办"}]}]"#;
    conn.execute("INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,10,20,?1,1,1)",[body]).unwrap();
    ensure_main_schema(&conn).unwrap();
    let saved: String = conn
        .query_row("SELECT content FROM contents WHERE id=1", [], |r| r.get(0))
        .unwrap();
    assert_eq!(saved, body);
    let duplicate =
        r#"[{"type":"check-list-item","taskId":"a"},{"type":"check-list-item","taskId":"a"}]"#;
    conn.execute("UPDATE contents SET content=?1 WHERE id=1", [duplicate])
        .unwrap();
    let errors: i64 = conn
        .query_row(
            "SELECT count(*) FROM document_task_projection_errors WHERE content_id=1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(errors, 1);
}
