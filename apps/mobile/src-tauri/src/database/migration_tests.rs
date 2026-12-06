use super::*;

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
      CREATE TEMP TRIGGER fail_location_upgrade BEFORE UPDATE ON schema_meta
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
            let (payload,codec,key,metadata):(Vec<u8>,String,String,String)=conn.query_row("SELECT payload,payload_codec,version_key,metadata FROM content_history_versions WHERE document_id=?1 AND sequence=?2",params![document,sequence],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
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
      SELECT json_array(l.source_id,v.document_id),v.sequence,v.version_key,v.previous_key,v.target_key,v.checkpoint,v.metadata,v.payload,v.payload_codec,v.retired FROM content_history_versions v JOIN library_identity l ON l.id=1;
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

#[test]
fn media_completion_undo_upgrade_preserves_state_and_rolls_back_before_retry() {
    let column = "        auto_complete_suppressed INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1)),\n";
    let previous = MAIN_SCHEMA_SQL.replace(column, "");
    assert_ne!(previous, MAIN_SCHEMA_SQL);
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(&previous).unwrap();
    conn.execute_batch("INSERT INTO video_notes(id,create_time,update_time,meta_info,title,watch_status) VALUES(1,1,123,'broken json','保留视频','watching');
        INSERT INTO audio_note_sources(id,create_time,update_time,meta_info,title,watch_status) VALUES(1,1,456,'{}','保留音频','done');
        INSERT INTO schema_meta(key,value,updated_at) VALUES('main_schema_version','26',1);
        CREATE TEMP TRIGGER interrupt_media_upgrade BEFORE UPDATE ON schema_meta WHEN NEW.key='main_schema_version' BEGIN SELECT RAISE(ABORT,'media upgrade interrupted'); END;").unwrap();
    assert!(ensure_main_schema(&conn)
        .unwrap_err()
        .contains("media upgrade interrupted"));
    assert!(conn
        .prepare("SELECT auto_complete_suppressed FROM video_notes")
        .is_err());
    conn.execute_batch("DROP TRIGGER interrupt_media_upgrade")
        .unwrap();
    ensure_main_schema(&conn).unwrap();
    for (table, title, status, time) in [
        ("video_notes", "保留视频", "watching", 123),
        ("audio_note_sources", "保留音频", "done", 456),
    ] {
        let row: (String, String, i64, i64) = conn.query_row(
            &format!("SELECT title,watch_status,update_time,auto_complete_suppressed FROM {table} WHERE id=1"), [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        ).unwrap();
        assert_eq!(row, (title.into(), status.into(), time, 0));
        conn.execute_batch(&format!(
            "UPDATE {table} SET auto_complete_suppressed=1 WHERE id=1"
        ))
        .unwrap();
        assert!(conn
            .execute_batch(&format!(
                "UPDATE {table} SET auto_complete_suppressed=2 WHERE id=1"
            ))
            .is_err());
    }
    ensure_main_schema(&conn).unwrap();
    let flags: (i64, i64) = conn.query_row("SELECT (SELECT auto_complete_suppressed FROM video_notes WHERE id=1),(SELECT auto_complete_suppressed FROM audio_note_sources WHERE id=1)", [], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(flags, (1, 1));
}
