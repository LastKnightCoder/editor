import DataChangesTable from "../tables/data-changes";
// @vitest-environment node
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import version from "@tau/db-schema/schema/main-version.json";
import { ensureMainSchema } from "../main-schema";
import currentSchema from "@tau/db-schema/schema/main.sql?raw";
import { getNextModuleEntityId, getNextTaskEntityId } from "../tables/module-entity-id";
import { canonicalContractJson, prepareContentContract } from "@tau/db-schema/content-contracts";
import { readContractDictionary } from "@tau/database-replication/main/content-contract-store";
import OperationTable from "../tables/operation";

it("旧音频删除规则升级失败保全身份与队列，成功后接收不重造退役而来源删除仍退役", () => {
  db.exec(
    currentSchema
      .replaceAll("\r\n", "\n")
      .replace(
        "AFTER DELETE ON audio_note_sources\nWHEN COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0\nBEGIN",
        "AFTER DELETE ON audio_note_sources\nBEGIN"
      )
  );
  db.exec(
    "INSERT INTO audio_note_sources(id,create_time,update_time,meta_info)VALUES(991,10,10,'original'),(992,20,20,'local');INSERT INTO entity_identities VALUES('audio-note','received',991,10,NULL),('audio-note','source',992,20,NULL);INSERT INTO replica_inbox VALUES('queued',x'00FF',NULL,'received',NULL);INSERT INTO schema_meta VALUES('main_schema_version','36',1);CREATE TRIGGER reject_audio_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'audio-upgrade-failure');END"
  );
  const original = db.prepare("SELECT * FROM audio_note_sources ORDER BY id").all();
  expect(() => ensureMainSchema(db)).toThrow("audio-upgrade-failure");
  expect(db.prepare("SELECT * FROM audio_note_sources ORDER BY id").all()).toEqual(original);
  expect(db.prepare("SELECT retired_at FROM entity_identities").pluck().all()).toEqual([
    null,
    null,
  ]);
  db.exec("DROP TRIGGER reject_audio_upgrade");
  ensureMainSchema(db);
  db.exec(
    "BEGIN;UPDATE replica_install_context SET active=1;DELETE FROM audio_note_sources WHERE id=991;UPDATE replica_install_context SET active=0;COMMIT"
  );
  expect(
    db.prepare("SELECT retired_at FROM entity_identities WHERE entity_id='received'").pluck().get()
  ).toBeNull();
  db.exec("DELETE FROM audio_note_sources WHERE id=992");
  expect(
    Number(
      db.prepare("SELECT retired_at FROM entity_identities WHERE entity_id='source'").pluck().get()
    )
  ).toBeGreaterThan(0);
  expect(
    db.prepare("SELECT hex(payload) FROM replica_inbox WHERE encoding_id='queued'").pluck().get()
  ).toBe("00FF");
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("闪卡排期升级保留原进度与旧评分，失败回滚且不会从旧历史猜测新共同起点", () => {
  db.exec(
    currentSchema
      .replace(/\s*schedule_seed TEXT,/, "")
      .replace(/\s*suspended INTEGER NOT NULL DEFAULT 0 CHECK\(suspended IN \(0,1\)\),/, "")
      .replace(/\s*schedule_version INTEGER,/, "")
  );
  db.exec(
    "INSERT INTO flashcard_decks(id,name,create_time,update_time)VALUES(3,'old deck',1,2);INSERT INTO flashcards(id,deck_id,type,prompt,data,due_time,last_review_time,review_count,memory_stability,memory_difficulty,status,create_time,update_time)VALUES(7,3,'qa','[]','{}',1700100000000,1700000000000,9,5.25,4.5,'suspended',3,4);INSERT INTO flashcard_reviews(id,card_id,deck_id,rating,review_time,interval)VALUES(8,7,3,'easy',1600000000000,123);INSERT INTO schema_meta VALUES('main_schema_version','34',1)"
  );
  const before = db.prepare("SELECT * FROM flashcards").get();
  const history = db.prepare("SELECT * FROM flashcard_reviews").get();
  db.exec(
    "CREATE TRIGGER reject_flashcard_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'flashcard-upgrade-failure');END"
  );
  expect(() => ensureMainSchema(db)).toThrow("flashcard-upgrade-failure");
  expect(db.prepare("SELECT * FROM flashcards").get()).toEqual(before);
  expect(db.prepare("SELECT * FROM flashcard_reviews").get()).toEqual(history);
  db.exec("DROP TRIGGER reject_flashcard_upgrade");
  ensureMainSchema(db);
  const card = db.prepare("SELECT * FROM flashcards").get() as Record<string, unknown>,
    review = db.prepare("SELECT * FROM flashcard_reviews").get() as Record<string, unknown>;
  expect(card.schedule_seed).toBeNull();
  expect(card.suspended).toBe(0);
  expect(review.schedule_version).toBeNull();
  delete card.schedule_seed;
  delete card.suspended;
  delete review.schedule_version;
  expect(card).toEqual(before);
  expect(review).toEqual(history);
});

it("正文任务转出槽位升级保留旧待办和关联，失败不留下半个字段且重开不重写", () => {
  db.exec(currentSchema.replaceAll(", document_task_origin TEXT", ""));
  db.exec(
    "INSERT INTO schema_meta VALUES('main_schema_version','33',1);INSERT INTO todo_group(id,title,create_time,update_time)VALUES(7,'original',1,2);INSERT INTO todo_item(id,group_id,title,create_time,update_time,tags)VALUES(41,7,'retained',3,4,'[\"original\"]');INSERT INTO todo_note_link(id,todo_id,content_id,title,create_time,update_time)VALUES(42,41,999,'retained note',5,6);INSERT INTO replica_inbox VALUES('queued',x'00FF',NULL,'received',NULL)"
  );
  const before = [
    db.prepare("SELECT * FROM todo_item").all(),
    db.prepare("SELECT * FROM todo_note_link").all(),
    db.prepare("SELECT * FROM replica_inbox").all(),
  ];
  const missing = () =>
    ["todo_item", "todo_note_link"].map(table =>
      (db.pragma(`table_info(${table})`) as { name: string }[]).some(
        column => column.name === "document_task_origin"
      )
    );
  expect(missing()).toEqual([false, false]);
  db.exec(
    "CREATE TRIGGER reject_task_origin BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'task-origin-upgrade-failure');END"
  );
  expect(() => ensureMainSchema(db)).toThrow("task-origin-upgrade-failure");
  expect(missing()).toEqual([false, false]);
  expect(
    db.prepare("SELECT value FROM schema_meta WHERE key='main_schema_version'").pluck().get()
  ).toBe("33");
  db.exec("DROP TRIGGER reject_task_origin");
  ensureMainSchema(db);
  for (const [index, table] of ["todo_item", "todo_note_link"].entries()) {
    const row = db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown>;
    expect(row.document_task_origin).toBeNull();
    delete row.document_task_origin;
    expect([row]).toEqual(before[index]);
  }
  expect(db.prepare("SELECT * FROM replica_inbox").all()).toEqual(before[2]);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("正文块清理边界升级回滚保留旧块，接收安装不重复删除而来源整篇替换仍清理", () => {
  db.exec(
    currentSchema
      .replaceAll("\r\n", "\n")
      .replace(
        "AND (SELECT active FROM replica_install_context WHERE id='main')=0\nBEGIN\n  DELETE FROM content_document_blocks",
        "BEGIN\n  DELETE FROM content_document_blocks"
      )
  );
  db.exec(
    "INSERT INTO contents VALUES(991,1,1,NULL,0,1);INSERT INTO content_document_blocks VALUES(991,'block',0,'{}',0);INSERT INTO content_document_block_counts VALUES(991,'old-rules');CREATE TRIGGER reject_block_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'block-upgrade-failure');END"
  );
  const trigger = () =>
    db
      .prepare("SELECT sql FROM sqlite_schema WHERE name='content_document_blocks_reset'")
      .pluck()
      .get();
  const old = trigger();
  expect(String(old)).not.toContain("replica_install_context");
  expect(() => ensureMainSchema(db)).toThrow("block-upgrade-failure");
  expect(trigger()).toBe(old);
  expect(
    db.prepare("SELECT content FROM content_document_blocks WHERE content_id=991").pluck().get()
  ).toBe("{}");
  db.exec("DROP TRIGGER reject_block_upgrade");
  ensureMainSchema(db);
  db.transaction(() => {
    db.exec(
      "UPDATE replica_install_context SET active=1;UPDATE contents SET content='[]' WHERE id=991;UPDATE replica_install_context SET active=0"
    );
  })();
  expect(
    db.prepare("SELECT count(*) FROM content_document_blocks WHERE content_id=991").pluck().get()
  ).toBe(1);
  db.prepare("UPDATE contents SET content='[]' WHERE id=991").run();
  expect(
    db.prepare("SELECT count(*) FROM content_document_blocks WHERE content_id=991").pluck().get()
  ).toBe(0);
  expect(
    db
      .prepare("SELECT count(*) FROM content_document_block_counts WHERE content_id=991")
      .pluck()
      .get()
  ).toBe(0);
});

it("标题安装作用域升级失败时恢复旧触发器，重试后接收不反造意图而来源改名仍耐久记录", () => {
  const old = currentSchema.replaceAll(
    " AND COALESCE((SELECT active FROM replica_install_context WHERE id='main'),0)=0",
    ""
  );
  db.exec(old);
  db.exec(`INSERT INTO library_identity VALUES(1,'library','baseline',NULL,1);
    INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(1,1,1,'[]',0,1);
    INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)VALUES(1,'document',4,'[]','original');
    INSERT INTO articles(id,title,create_time,update_time,content_id)VALUES(1,'旧标题',1,1,1);
    CREATE TRIGGER fail_title_install_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'title-install-upgrade-failure');END`);
  const trigger = () =>
    db
      .prepare("SELECT sql FROM sqlite_schema WHERE name='content_article_title_intent'")
      .pluck()
      .get();
  const before = trigger(),
    rows = db.prepare("SELECT * FROM articles").all();
  expect(() => ensureMainSchema(db)).toThrow("title-install-upgrade-failure");
  expect(trigger()).toBe(before);
  expect(db.prepare("SELECT * FROM articles").all()).toEqual(rows);
  db.exec("DROP TRIGGER fail_title_install_upgrade");
  ensureMainSchema(db);
  db.transaction(() =>
    db.exec(
      "UPDATE replica_install_context SET active=1;UPDATE articles SET title='接收标题';UPDATE replica_install_context SET active=0"
    )
  )();
  expect(db.prepare("SELECT * FROM content_document_intents").all()).toEqual([]);
  db.exec("UPDATE articles SET title='来源标题'");
  expect(
    db
      .prepare(
        "SELECT json_extract(payload,'$.after') FROM content_document_intents WHERE kind='title'"
      )
      .pluck()
      .get()
  ).toBe("来源标题");
});

it("实体别名升级保留旧映射，失败还原唯一约束，成功后同对象的多个名称均保留", () => {
  db.exec(currentSchema);
  db.exec(`DROP INDEX idx_entity_identities_active;
    CREATE UNIQUE INDEX idx_entity_identities_active ON entity_identities(entity_kind,local_id) WHERE retired_at IS NULL;
    INSERT INTO entity_identities VALUES('card','original',7,123,NULL);
    CREATE TRIGGER reject_entity_alias_upgrade BEFORE INSERT ON schema_meta
      WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'entity-alias-upgrade-failure'); END;`);
  const before = db.prepare("SELECT * FROM entity_identities").all();
  expect(() => ensureMainSchema(db)).toThrow("entity-alias-upgrade-failure");
  expect(db.prepare("SELECT * FROM entity_identities").all()).toEqual(before);
  expect(() =>
    db.exec("INSERT INTO entity_identities VALUES('card','alias',7,123,NULL)")
  ).toThrow();
  db.exec("DROP TRIGGER reject_entity_alias_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM entity_identities").all()).toEqual(before);
  db.exec("INSERT INTO entity_identities VALUES('card','alias',7,123,NULL)");
  const aliases = db
    .prepare("SELECT entity_id FROM entity_identities ORDER BY entity_id")
    .pluck()
    .all();
  expect(aliases).toEqual(["alias", "original"]);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("摘录展示视图升级失败可重试，原始摘录字节保留且再次开库不重写", () => {
  db.exec(currentSchema);
  db.exec(`DROP VIEW excerpt_display;
    INSERT INTO excerpt(source_type,source_key,source_title,external_id,quote,note,create_time,update_time)
      VALUES('web','https://example.com','来源快照','entry',CAST(x'61FF' AS TEXT),'原想法',1,2);
    INSERT INTO web_page(url,host,page_title,custom_title,create_time,update_time)
      VALUES('https://example.com','example.com','网站标题','用户名称',1,3);
    CREATE TRIGGER reject_excerpt_view_upgrade BEFORE INSERT ON schema_meta
      WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'excerpt-view-upgrade-failure'); END;`);
  const original = () =>
    db
      .prepare(
        "SELECT id,source_title,hex(quote) AS quote,note,create_time,update_time FROM excerpt"
      )
      .all();
  const before = original();
  expect(() => ensureMainSchema(db)).toThrow("excerpt-view-upgrade-failure");
  expect(() => db.prepare("SELECT * FROM excerpt_display")).toThrow();
  expect(original()).toEqual(before);
  db.exec("DROP TRIGGER reject_excerpt_view_upgrade");
  ensureMainSchema(db);
  expect(original()).toEqual(before);
  expect(db.prepare("SELECT source_title,update_time FROM excerpt_display").get()).toEqual({
    source_title: "用户名称",
    update_time: 3,
  });
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  expect(original()).toEqual(before);
});

it("活动恢复索引按同版本结构升级建立，失败回滚且旧活动原始字节不变", () => {
  db.exec(currentSchema);
  db.exec(
    "DROP TABLE operation_recovery;INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action)VALUES(1,42,CAST(x'61FF' AS TEXT),'update');CREATE TRIGGER reject_activity_recovery_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'activity-recovery-upgrade-failure');END"
  );
  const before = db
    .prepare(
      "SELECT id,operation_time,operation_id,hex(operation_content_type) AS type,hex(operation_action) AS action FROM operation"
    )
    .all();
  expect(() => ensureMainSchema(db)).toThrow("activity-recovery-upgrade-failure");
  expect(() => db.prepare("SELECT * FROM operation_recovery")).toThrow();
  expect(
    db
      .prepare(
        "SELECT id,operation_time,operation_id,hex(operation_content_type) AS type,hex(operation_action) AS action FROM operation"
      )
      .all()
  ).toEqual(before);
  db.exec("DROP TRIGGER reject_activity_recovery_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM operation_recovery").all()).toEqual([]);
  expect(
    db
      .prepare(
        "SELECT id,operation_time,operation_id,hex(operation_content_type) AS type,hex(operation_action) AS action FROM operation"
      )
      .all()
  ).toEqual(before);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("活动目标升级只补空列并保留原始字节，失败时列、索引、触发器和版本一起回滚", () => {
  db.exec(currentSchema);
  db.exec(
    "DROP TRIGGER trg_operation_subject;DROP INDEX idx_operation_subject_pending;DROP TRIGGER trg_operation_daily_update;ALTER TABLE operation DROP COLUMN subject;INSERT INTO operation(id,operation_time,operation_id,operation_content_type,operation_action)VALUES(9,100,9223372036854775800,CAST(x'61FF0062' AS TEXT),CAST(x'00FF' AS TEXT));CREATE TRIGGER reject_subject_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'subject-upgrade-failure'); END"
  );
  const raw = () =>
    db
      .prepare(
        "SELECT id,operation_time,typeof(operation_id) AS storage,hex(CAST(operation_id AS BLOB)) AS address,hex(CAST(operation_content_type AS BLOB)) AS type,hex(CAST(operation_action AS BLOB)) AS action FROM operation"
      )
      .all();
  const before = raw();
  expect(() => ensureMainSchema(db)).toThrow("subject-upgrade-failure");
  expect(() => db.prepare("SELECT subject FROM operation")).toThrow();
  expect(
    db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE name IN ('trg_operation_subject','idx_operation_subject_pending')"
      )
      .all()
  ).toEqual([]);
  expect(raw()).toEqual(before);
  db.exec("DROP TRIGGER reject_subject_upgrade");
  ensureMainSchema(db);
  expect(raw()).toEqual(before);
  expect(db.prepare("SELECT subject FROM operation").pluck().all()).toEqual([null]);
  db.exec(
    "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(200,42,'todo')"
  );
  expect(
    JSON.parse(
      db.prepare("SELECT subject FROM operation WHERE operation_time=200").pluck().get() as string
    )
  ).toMatchObject({ kind: "entity", table: "todo_item", target: "42" });
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("活动统计缓存升级保留旧活动和缓存，失败时列、索引和触发器整体回滚", () => {
  const old = currentSchema
    .replace(/,\s*start_ms INTEGER,\s*end_ms INTEGER,\s*time_zone TEXT/, "")
    .replace(
      /CREATE TRIGGER IF NOT EXISTS trg_operation_daily_(?:insert|update|delete)\b[\s\S]*?END;/g,
      ""
    )
    .replace(/CREATE INDEX IF NOT EXISTS idx_operation_daily_counts_end[^;]*;/, "")
    .replace(
      "ON operation(operation_time, operation_content_type, operation_id)",
      "ON operation(operation_time, operation_id)"
    );
  db.exec(old);
  const at = new Date(2026, 1, 1).getTime();
  db.prepare(
    "INSERT INTO operation(operation_time,operation_id,operation_content_type)VALUES(?,1,'card'),(?,1,'article')"
  ).run(at, at);
  db.exec(
    "INSERT INTO operation_daily_counts VALUES('2026-02-01',777);CREATE TRIGGER fail_count_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'counts-upgrade-failure');END"
  );
  const before = db.prepare("SELECT * FROM operation").all();
  expect(() => ensureMainSchema(db)).toThrow("counts-upgrade-failure");
  expect(db.prepare("SELECT * FROM operation").all()).toEqual(before);
  expect(db.prepare("SELECT * FROM operation_daily_counts").all()).toEqual([
    { date: "2026-02-01", count: 777 },
  ]);
  expect(
    db.prepare("SELECT name FROM sqlite_schema WHERE name='trg_operation_daily_insert'").all()
  ).toEqual([]);
  db.exec("DROP TRIGGER fail_count_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM operation_daily_counts").all()).toEqual([
    { date: "2026-02-01", count: 777, start_ms: null, end_ms: null, time_zone: null },
  ]);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  expect(OperationTable.getOperationDailyCounts(db, 2026)).toContainEqual({
    time: "2026-02-01",
    count: 2,
  });
  expect(db.prepare("SELECT * FROM operation").all()).toEqual(before);
});

it("规则来源时间升级保留旧行，未知时间保持空值，失败后列和版本一起回滚", () => {
  db.exec(currentSchema);
  db.exec(`ALTER TABLE todo_recurrence_history DROP COLUMN rule_create_time;
    ALTER TABLE todo_recurrence_history DROP COLUMN rule_update_time;
    INSERT INTO todo_recurrence_history VALUES('legacy',220,7,'2026-01-01',NULL,13);
    CREATE TRIGGER reject_rule_time_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'rule-time-upgrade-failure'); END;`);
  const before = db.prepare("SELECT * FROM todo_recurrence_history").all();
  expect(() => ensureMainSchema(db)).toThrow("rule-time-upgrade-failure");
  expect(db.prepare("SELECT * FROM todo_recurrence_history").all()).toEqual(before);
  expect(
    (db.pragma("table_info(todo_recurrence_history)") as { name: string }[]).some(
      column => column.name === "rule_create_time"
    )
  ).toBe(false);
  db.exec("DROP TRIGGER reject_rule_time_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM todo_recurrence_history").get()).toEqual({
    ...(before[0] as Record<string, unknown>),
    rule_create_time: null,
    rule_update_time: null,
  });
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("系统槽位升级保留原编号、偏好和同名用户数据，新增字段失败时整笔回滚", () => {
  db.exec(currentSchema);
  db.exec(`ALTER TABLE calendar_group DROP COLUMN system_key; ALTER TABLE calendar DROP COLUMN system_key;
    INSERT INTO calendar_group(id,name,is_system,parent_group_id,create_time,update_time) VALUES(100,'系统日历',1,NULL,1,2),(102,'用户',0,NULL,1,2),(110,'待办清单',0,100,1,2),(111,'待办清单',0,100,1,2);
    INSERT INTO calendar(id,title,color,group_id,visible,pinned,order_index,create_time,update_time) VALUES(120,'截止任务','purple',110,0,1,42,3,4),(121,'截止任务','red',110,1,0,0,3,4),(122,'周期任务','green',110,1,0,0,3,4),(123,'番茄钟','red',100,1,0,0,3,4),(124,'截止任务','blue',102,1,0,0,3,4);
    CREATE VIEW retained_system_view AS SELECT id,title FROM calendar;
    CREATE TRIGGER reject_system_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'system-upgrade-failure'); END;`);
  const before = db.prepare("SELECT * FROM calendar ORDER BY id").all();
  expect(() => ensureMainSchema(db)).toThrow("system-upgrade-failure");
  expect(
    (db.pragma("table_info(calendar)") as { name: string }[]).some(
      column => column.name === "system_key"
    )
  ).toBe(false);
  expect(db.prepare("SELECT * FROM calendar ORDER BY id").all()).toEqual(before);
  db.exec("DROP TRIGGER reject_system_upgrade");
  ensureMainSchema(db);
  const after = db.prepare("SELECT * FROM calendar ORDER BY id").all() as Record<string, unknown>[];
  expect(after.map(({ system_key, ...row }) => row)).toEqual(before);
  expect(after.map(row => [row.id, row.system_key])).toEqual([
    [120, "todo:deadline"],
    [121, null],
    [122, "todo:recurring"],
    [123, "pomodoro:calendar"],
    [124, null],
  ]);
  expect(db.prepare("SELECT id,system_key FROM calendar_group ORDER BY id").all()).toEqual([
    { id: 100, system_key: "calendar:system" },
    { id: 102, system_key: null },
    { id: 110, system_key: "calendar:todos" },
    { id: 111, system_key: null },
  ]);
  expect(db.prepare("SELECT * FROM retained_system_view ORDER BY id").all()).toEqual(
    before.map(row => ({ id: (row as { id: number }).id, title: (row as { title: string }).title }))
  );
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("安装作用域升级原子替换旧提醒触发器并保留用户提醒，失败后原样可重试", () => {
  db.exec(currentSchema);
  db.exec(`DROP TRIGGER trg_item_reminder_todo_reset;DROP TRIGGER trg_item_reminder_todo_delete;DROP TRIGGER trg_item_reminder_event_delete;DROP TABLE replica_install_context;
    CREATE TRIGGER trg_item_reminder_todo_reset AFTER UPDATE OF remind_before ON todo_item WHEN OLD.remind_before IS NOT NEW.remind_before BEGIN DELETE FROM item_reminder WHERE owner_type='todo' AND owner_id=NEW.id;END;
    INSERT INTO todo_group(id,title,create_time,update_time)VALUES(1,'group',1,1);
    INSERT INTO todo_item(id,group_id,title,create_time,update_time)VALUES(7,1,'task',2,2);
    INSERT INTO item_reminder VALUES('todo',7,60000);
    CREATE TRIGGER reject_install_upgrade BEFORE INSERT ON schema_meta WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'install-upgrade-failure');END;`);
  expect(() => ensureMainSchema(db)).toThrow("install-upgrade-failure");
  expect(
    db.prepare("SELECT name FROM sqlite_schema WHERE name='replica_install_context'").all()
  ).toEqual([]);
  db.exec("DROP TRIGGER reject_install_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT offset_ms FROM item_reminder").pluck().get()).toBe(60000);
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  db.transaction(() => {
    db.exec(
      "UPDATE replica_install_context SET active=1; UPDATE todo_item SET remind_before=120000 WHERE id=7;UPDATE replica_install_context SET active=0;"
    );
  })();
  expect(db.prepare("SELECT offset_ms FROM item_reminder").pluck().get()).toBe(60000);
  db.exec("UPDATE todo_item SET remind_before=300000 WHERE id=7");
  expect(db.prepare("SELECT * FROM item_reminder").all()).toEqual([]);
});

it("可复制主键升级保留正文连接顺序、额外列和自定义依赖，重复开库不重写", () => {
  const old = currentSchema
    .replaceAll("TEXT PRIMARY KEY NOT NULL", "TEXT PRIMARY KEY")
    .replace(/,\s*PRIMARY KEY\(content_id, target_content_id\)/, "");
  db.exec(old);
  db.exec(`ALTER TABLE content_links ADD COLUMN extra TEXT;
    INSERT INTO content_links(rowid,content_id,target_content_id,create_time,extra) VALUES(19,10,20,3,'保留列');
    INSERT INTO chat_session(id,scope,session_file,create_time,update_time) VALUES('session','chat','session.jsonl',1,2);
    CREATE VIEW key_upgrade_view AS SELECT rowid,extra FROM content_links;
    CREATE INDEX key_upgrade_index ON content_links(extra);
    CREATE TRIGGER key_upgrade_trigger AFTER UPDATE OF create_time ON content_links BEGIN UPDATE content_links SET extra='已触发' WHERE rowid=NEW.rowid; END;`);
  const rows = db.prepare("SELECT rowid,* FROM content_links").all();
  const session = db.prepare("SELECT rowid,* FROM chat_session").all();
  ensureMainSchema(db);
  expect(db.prepare("SELECT rowid,* FROM content_links").all()).toEqual(rows);
  expect(db.prepare("SELECT rowid,* FROM chat_session").all()).toEqual(session);
  expect(db.prepare("SELECT * FROM key_upgrade_view").all()).toEqual([
    { rowid: 19, extra: "保留列" },
  ]);
  expect(() => db.exec("INSERT INTO content_links VALUES(10,20,4,'重复')")).toThrow();
  expect(() =>
    db.exec(
      "INSERT INTO chat_session(id,scope,session_file,create_time,update_time) VALUES(NULL,'chat','x',1,1)"
    )
  ).toThrow();
  db.exec("UPDATE content_links SET create_time=4 WHERE rowid=19");
  expect(db.prepare("SELECT extra FROM content_links").pluck().get()).toBe("已触发");
  const changes = db.prepare("SELECT total_changes()").pluck().get();
  ensureMainSchema(db);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
});

it("旧库存在 NULL 主键时升级整体回滚并保留原始行和版本", () => {
  db.exec(currentSchema.replaceAll("TEXT PRIMARY KEY NOT NULL", "TEXT PRIMARY KEY"));
  db.exec(
    "INSERT INTO chat_session(id,scope,session_file,create_time,update_time) VALUES(NULL,'chat','旧记录',1,2); INSERT INTO schema_meta VALUES('main_schema_version','20',1)"
  );
  const before = schema();
  expect(() => ensureMainSchema(db)).toThrow();
  expect(schema()).toEqual(before);
  expect(db.prepare("SELECT id,session_file FROM chat_session").all()).toEqual([
    { id: null, session_file: "旧记录" },
  ]);
  expect(
    db.prepare("SELECT value FROM schema_meta WHERE key='main_schema_version'").pluck().get()
  ).toBe("20");
  expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
});

it("旧库升级按摘要共享契约，保留正文身份、修订、时间与漫步进度", async () => {
  const contract = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  db.exec(
    currentSchema
      .replace(/CREATE TABLE IF NOT EXISTS content_contract_definitions[\s\S]*?;/, "")
      .replaceAll("contract_ids", "contracts")
  );
  const dictionary = { [contract.id]: contract.contract };
  for (const id of [1, 2]) {
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,10,20,'[]',0,1)"
    ).run(id);
    db.prepare(
      "INSERT INTO content_documents(content_id,document_id,format_version,contracts,revision) VALUES(?,?,2,?,'original-revision')"
    ).run(id, `document-${id}`, JSON.stringify(dictionary));
  }
  const entry = {
    ref: { kind: "card", id: 1 },
    reason: { type: "random" },
    content: [{ text: "正文副本" }],
    title: "旧标题",
  };
  db.prepare("INSERT INTO walk_daily_decks VALUES('2026-11-28',?,1,10,20)").run(
    JSON.stringify([entry])
  );
  const body = db.prepare("SELECT * FROM contents ORDER BY id").all();
  ensureMainSchema(db);
  const rows = db
    .prepare(
      "SELECT content_id,document_id,contract_ids,revision FROM content_documents ORDER BY content_id"
    )
    .all() as { content_id: number; document_id: string; contract_ids: string; revision: string }[];
  expect(rows.map(row => row.document_id)).toEqual(["document-1", "document-2"]);
  for (const row of rows) {
    expect(row.revision).toBe("original-revision");
    expect(readContractDictionary(db, row.contract_ids)).toEqual(dictionary);
  }
  expect(db.prepare("SELECT * FROM contents ORDER BY id").all()).toEqual(body);
  expect(db.prepare("SELECT hash FROM content_contract_definitions").all()).toEqual([
    { hash: contract.id },
  ]);
  const deck = db.prepare("SELECT * FROM walk_daily_decks").get() as {
    items: string;
    cursor: number;
    create_time: number;
    update_time: number;
  };
  expect(JSON.parse(deck.items)).toEqual([{ ref: entry.ref, reason: entry.reason }]);
  expect([deck.cursor, deck.create_time, deck.update_time]).toEqual([1, 10, 20]);
  const repeat = schema();
  ensureMainSchema(db);
  expect(schema()).toEqual(repeat);
});

it("旧库契约摘要冲突时整个结构升级回滚", async () => {
  const contract = await prepareContentContract("tau.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  db.exec(currentSchema.replaceAll("contract_ids", "contracts"));
  db.exec(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,10,20,'[]',0,1)"
  );
  db.prepare(
    "INSERT INTO content_documents(content_id,document_id,format_version,contracts,revision) VALUES(1,'document',2,?,'revision')"
  ).run(JSON.stringify({ [contract.id]: contract.contract }));
  db.prepare("INSERT INTO content_contract_definitions VALUES(?,?)").run(
    contract.id,
    canonicalContractJson({ ...contract.contract, type: "conflicting" })
  );
  const originalSchema = schema(),
    originalRows = db.prepare("SELECT * FROM content_documents").all();
  expect(() => ensureMainSchema(db)).toThrow("契约定义冲突");
  expect(schema()).toEqual(originalSchema);
  expect(db.prepare("SELECT * FROM content_documents").all()).toEqual(originalRows);
});

let db: Database.Database;
const directories: string[] = [];
beforeEach(() => {
  db = new Database(":memory:");
});
afterEach(() => {
  db.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
const schema = () => db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();

it("历史载荷升级在版本标记写入失败时整体回滚，不留下半个新布局", () => {
  ensureMainSchema(db);
  db.exec(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,0,0,'[]',0,1);INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'old',4,'[]','original');"
  );
  db.exec(
    "DROP TABLE content_history_resources;DROP INDEX idx_content_history_cold;DROP TABLE content_history_versions;CREATE TABLE content_history_versions(document_id TEXT,sequence INTEGER,version_key TEXT,previous_key TEXT,target_key TEXT,checkpoint INTEGER,metadata TEXT,state BLOB,PRIMARY KEY(document_id,sequence));INSERT INTO content_history_versions VALUES('old',0,'base',NULL,NULL,1,'{\"kind\":\"baseline\",\"time\":0}',x'0000');CREATE TRIGGER fail_history_upgrade BEFORE UPDATE ON schema_meta WHEN NEW.key='main_schema_version' BEGIN SELECT RAISE(ABORT,'version write failed'); END;"
  );
  const original = db.prepare("SELECT * FROM content_history_versions").all();
  expect(() => ensureMainSchema(db)).toThrow("version write failed");
  expect(db.prepare("SELECT * FROM content_history_versions").all()).toEqual(original);
  expect(
    (db.pragma("table_info(content_history_versions)") as { name: string }[]).some(
      column => column.name === "state"
    )
  ).toBe(true);
  db.exec("DROP TRIGGER fail_history_upgrade");
  ensureMainSchema(db);
  expect(db.prepare("SELECT state,payload_codec FROM content_history_versions").get()).toEqual({
    state: Buffer.from([0, 0]),
    payload_codec: "raw",
  });
});

describe("主库当前基线", () => {
  it("首次状态标记升级保留检查点与未初始化正文，失败整体回滚且重复打开不重写", () => {
    db.exec(currentSchema);
    db.exec(`DROP TRIGGER content_document_state_established;
      DROP TRIGGER content_initial_intent;
      DROP TRIGGER content_article_title_intent; DROP TRIGGER content_project_title_intent;
      ALTER TABLE content_documents DROP COLUMN state_established;
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,'[]',0,1),(2,1,2,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision)
        VALUES(1,'established',4,'[]','original'),(2,'not-established',4,'[]','original');
      INSERT INTO content_document_states VALUES(1,'original','retained',X'00FF');
      CREATE TRIGGER reject_witness_migration BEFORE INSERT ON schema_meta
        WHEN NEW.key='main_schema_hash' BEGIN SELECT RAISE(ABORT,'witness-migration-failure'); END;`);
    const before = db.prepare("SELECT * FROM content_documents ORDER BY content_id").all();
    expect(() => ensureMainSchema(db)).toThrow("witness-migration-failure");
    expect(db.prepare("SELECT * FROM content_documents ORDER BY content_id").all()).toEqual(before);
    db.exec("DROP TRIGGER reject_witness_migration");
    ensureMainSchema(db);
    expect(
      db
        .prepare("SELECT state_established FROM content_documents ORDER BY content_id")
        .pluck()
        .all()
    ).toEqual([1, 0]);
    expect(
      db.prepare("SELECT state FROM content_document_states WHERE content_id=1").pluck().get()
    ).toEqual(Buffer.from([0, 255]));
    expect(
      db.prepare("SELECT revision FROM content_documents ORDER BY content_id").pluck().all()
    ).toEqual(["original", "original"]);
    const changes = db.prepare("SELECT total_changes()").pluck().get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  });
  it("升级改名意图触发器保留旧队列，并为后续历史保存原写入时间", () => {
    db.exec(currentSchema.replaceAll(",\u0027time\u0027,NEW.update_time", ""));
    db.exec(`INSERT INTO library_identity VALUES(1,'source','base',NULL,1);
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'stable',4,'[]','original');
      INSERT INTO content_document_states VALUES(1,'original','retained',X'00');
      INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'旧标题',1,1,1);
      UPDATE articles SET title='升级前修改',update_time=10;`);
    const pending = db.prepare("SELECT * FROM content_document_intents").all();
    ensureMainSchema(db);
    expect(db.prepare("SELECT * FROM content_document_intents").all()).toEqual(pending);
    db.exec("UPDATE articles SET title='升级后修改',update_time=20");
    const payload = db
      .prepare("SELECT payload FROM content_document_intents ORDER BY sequence DESC LIMIT 1")
      .pluck()
      .get() as string;
    expect(JSON.parse(payload)).toEqual({ before: "升级前修改", after: "升级后修改", time: 20 });
    const changes = db.prepare("SELECT total_changes()").pluck().get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT total_changes()").pluck().get()).toBe(changes);
  });
  it("已有资料库补建协同检查点表不重写正文，重复打开保留已保存的二进制", () => {
    ensureMainSchema(db);
    db.exec(`DROP TABLE content_document_states;
      UPDATE schema_meta SET value='before-content-states' WHERE key='main_schema_hash';
      INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,2,'[]',0,1);
      INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'stable',4,'[]','original');`);
    const content = db.prepare("SELECT rowid,* FROM contents").all(),
      documents = db.prepare("SELECT * FROM content_documents").all();
    ensureMainSchema(db);
    expect(db.prepare("SELECT rowid,* FROM contents").all()).toEqual(content);
    expect(db.prepare("SELECT * FROM content_documents").all()).toEqual(documents);
    db.prepare("INSERT INTO content_document_states VALUES(1,'original','retained',?)").run(
      Buffer.from([0, 255])
    );
    ensureMainSchema(db);
    expect(
      db.prepare("SELECT state FROM content_document_states WHERE content_id=1").pluck().get()
    ).toEqual(Buffer.from([0, 255]));
    db.exec("DELETE FROM contents WHERE id=1");
    expect(db.prepare("SELECT content_id FROM content_document_states").all()).toEqual([]);
  });
  it("地点升级在同一事务内补列并保留旧日程，失败可重试且只记录一次地点变更", () => {
    db.exec(`
      CREATE TABLE calendar_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,create_time INTEGER NOT NULL,update_time INTEGER NOT NULL,
        calendar_id INTEGER NOT NULL,title TEXT NOT NULL,detail_content_id INTEGER DEFAULT 0,
        start_date INTEGER NOT NULL,end_date INTEGER,start_time INTEGER,end_time INTEGER,color TEXT,
        all_day INTEGER DEFAULT 0,todo_item_id INTEGER,start_utc_ms INTEGER,end_utc_ms INTEGER,
        start_time_zone TEXT,end_time_zone TEXT
      );
      INSERT INTO calendar_event(id,create_time,update_time,calendar_id,title,start_date,start_time,end_time)
        VALUES(41,1,2,1,'旧日程',0,540,600);
      CREATE TABLE schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
      INSERT INTO schema_meta VALUES('main_schema_version','23',1),('main_schema_hash','old',1);
      CREATE TRIGGER fail_location_upgrade BEFORE UPDATE ON schema_meta
        WHEN NEW.key='main_schema_version' BEGIN SELECT RAISE(ABORT,'upgrade interrupted'); END;
    `);
    const original = db.prepare("SELECT * FROM calendar_event").get() as Record<
      string,
      string | number | null
    >;
    expect(() => ensureMainSchema(db)).toThrow("upgrade interrupted");
    expect(db.prepare("SELECT * FROM calendar_event").get()).toEqual(original);
    expect(
      db.prepare("SELECT value FROM schema_meta WHERE key='main_schema_version'").get()
    ).toEqual({
      value: "23",
    });
    db.exec("DROP TRIGGER fail_location_upgrade");
    ensureMainSchema(db);
    expect(db.prepare("SELECT * FROM calendar_event").get()).toEqual({
      ...original,
      location: null,
    });
    db.exec(
      "DELETE FROM data_change_log;UPDATE calendar_event SET location='市图书馆' WHERE id=41"
    );
    expect(db.prepare("SELECT domain,operation,action FROM data_change_log").all()).toEqual([
      { domain: "event", operation: "upsert", action: "updated" },
    ]);
    db.exec(`
      DELETE FROM data_change_log;
      UPDATE calendar_event SET location='线上',start_utc_ms=32400000,end_utc_ms=36000000,
        start_time_zone='UTC',end_time_zone='UTC' WHERE id=41;
    `);
    expect(db.prepare("SELECT domain,operation,action FROM data_change_log").all()).toEqual([
      { domain: "event", operation: "upsert", action: "updated" },
    ]);
    db.exec("UPDATE calendar_event SET title='旧端改名' WHERE id=41");
    const saved = db.prepare("SELECT * FROM calendar_event").get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT * FROM calendar_event").get()).toEqual(saved);
    expect(saved).toMatchObject({ title: "旧端改名", location: "线上" });
  });

  it("带时区的日程允许旧端打开和改名，拒绝只改旧时间字段", () => {
    ensureMainSchema(db);
    db.exec(`
      INSERT INTO calendar_event(id,calendar_id,title,create_time,update_time,start_date,start_time,all_day,start_utc_ms,start_time_zone)
        VALUES(1,1,'定时事项',1,1,0,30,0,1800000,'UTC');
      INSERT INTO schema_meta(key,value,updated_at) VALUES('main_schema_version','17',1)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value;
      UPDATE calendar_event SET title='新标题',start_date=0,end_date=0,start_time=30,all_day=0 WHERE id=1;
    `);
    expect(() => db.exec("UPDATE calendar_event SET start_time=50 WHERE id=1")).toThrow(
      "请升级 Tau"
    );
    ensureMainSchema(db);
    expect(
      db
        .prepare(
          "SELECT title,start_time,start_utc_ms,start_time_zone FROM calendar_event WHERE id=1"
        )
        .get()
    ).toEqual({ title: "新标题", start_time: 30, start_utc_ms: 1800000, start_time_zone: "UTC" });
  });
  it("正文任务可靠身份目录丢失后重新准备并切换代次，正文和原始身份保留", () => {
    ensureMainSchema(db);
    const content = JSON.stringify([
      {
        type: "check-list-item",
        taskId: "task",
        children: [{ type: "paragraph", children: [{ text: "正文" }] }],
      },
    ]);
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,ref_count) VALUES(1,10,10,?,1)"
    ).run(content);
    db.prepare(
      "INSERT INTO articles(title,content_id,create_time,update_time) VALUES('原文',1,10,10)"
    ).run();
    const request = {
      phase: "snapshot" as const,
      domains: ["todo" as const],
      todoSource: "document" as const,
      afterDomain: "",
      afterKey: 0,
      afterSeq: 0,
      limit: 10,
    };
    const before = DataChangesTable.read(db, request, "local");
    db.exec("DROP TABLE document_task_identities");
    ensureMainSchema(db);
    const after = DataChangesTable.read(db, request, "local");
    expect(after.scope).not.toBe(before.scope);
    expect(after.items.map(item => item.id)).toEqual(["document:1:10:task"]);
    expect(db.prepare("SELECT content FROM contents WHERE id=1").get()).toEqual({ content });
  });

  it("旧库升级保留正文、额外列、外键、索引、视图与触发器，并恢复历史编号上限", () => {
    db.exec(currentSchema.replaceAll(" AUTOINCREMENT", ""));
    db.exec(`
      ALTER TABLE cards ADD COLUMN extra TEXT;
      INSERT INTO contents(id,create_time,update_time,content) VALUES(10,1,1,'原正文');
      INSERT INTO cards(id,create_time,update_time,content_id,extra) VALUES(7,1,1,10,'额外字段');
      INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at) VALUES('card','original',7,1);
      CREATE TABLE migration_child(id INTEGER PRIMARY KEY,content_id INTEGER REFERENCES contents(id) ON DELETE CASCADE);
      INSERT INTO migration_child VALUES(1,10);
      CREATE INDEX idx_cards_extra ON cards(extra);
      CREATE VIEW migration_view AS SELECT content FROM contents;
      CREATE TRIGGER migration_update AFTER UPDATE ON contents BEGIN UPDATE cards SET extra='已触发' WHERE id=7; END;
      INSERT INTO operation(operation_time,operation_id,operation_content_type,operation_action) VALUES(1,800,'card','delete');
      INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('card','810','article','7','derived',1);
      INSERT INTO migration_meta VALUES('task:id-seq:contents','900');
      INSERT INTO schema_meta VALUES('main_schema_version','13',1);
    `);
    ensureMainSchema(db);
    expect(db.prepare("SELECT content FROM migration_view").get()).toEqual({ content: "原正文" });
    expect(db.prepare("SELECT extra,content_id FROM cards WHERE id=7").get()).toEqual({
      extra: "额外字段",
      content_id: 10,
    });
    expect(db.prepare("SELECT * FROM migration_child").all()).toEqual([{ id: 1, content_id: 10 }]);
    expect(
      db.prepare("SELECT retired_at FROM entity_identities WHERE entity_id='original'").get()
    ).toEqual({ retired_at: null });
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name='idx_cards_extra'").get()
    ).toBeTruthy();
    expect(
      db.prepare("INSERT INTO cards(create_time,update_time) VALUES(2,2)").run().lastInsertRowid
    ).toBe(811);
    expect(
      db.prepare("INSERT INTO contents(create_time,update_time) VALUES(2,2)").run().lastInsertRowid
    ).toBe(901);
    db.exec("UPDATE contents SET count=1 WHERE id=10");
    expect(db.prepare("SELECT extra FROM cards WHERE id=7").get()).toEqual({ extra: "已触发" });
    expect(db.pragma("foreign_key_check")).toEqual([]);
    const changes = db.prepare("SELECT total_changes() AS count").get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT total_changes() AS count").get()).toEqual(changes);
  });

  it.each([
    ["cards", "create_time,update_time", "1,1"],
    ["articles", "title,create_time,update_time", "'文章',1,1"],
    ["project_item", "title,create_time,update_time", "'文档',1,1"],
    ["contents", "create_time,update_time", "1,1"],
  ])("%s 删除最大编号并重开后不复用，回滚不消耗编号", (table, columns, values) => {
    const directory = mkdtempSync(join(tmpdir(), "tau-row-id-"));
    directories.push(directory);
    const filename = join(directory, "test.db");
    db.close();
    db = new Database(filename);
    ensureMainSchema(db);
    const insert = db.prepare(`INSERT INTO ${table}(${columns}) VALUES(${values})`);
    const first = Number(insert.run().lastInsertRowid);
    db.prepare(`DELETE FROM ${table} WHERE id=?`).run(first);
    db.exec("BEGIN");
    const rolledBack = Number(insert.run().lastInsertRowid);
    db.exec("ROLLBACK");
    db.close();
    db = new Database(filename);
    ensureMainSchema(db);
    const next = Number(
      db.prepare(`INSERT INTO ${table}(${columns}) VALUES(${values})`).run().lastInsertRowid
    );
    expect(next).toBeGreaterThan(first);
    expect(next).toBe(rolledBack);
  });

  it("手工分配入口遵守数据库序列，保留跨模块共享编号规则", () => {
    ensureMainSchema(db);
    db.exec(`
      INSERT INTO contents(id,create_time,update_time) VALUES(30,1,1); DELETE FROM contents WHERE id=30;
      INSERT INTO database_item(id,create_time,update_time,title) VALUES(50,1,1,'数据库'); DELETE FROM database_item WHERE id=50;
    `);
    expect(getNextTaskEntityId(db, "contents")).toBe(31);
    expect(getNextModuleEntityId(db)).toBe(51);
  });

  it("编号升级失败时旧表、数据及版本回滚，并恢复外键开关", () => {
    db.exec(currentSchema.replaceAll(" AUTOINCREMENT", ""));
    db.exec(`
      INSERT INTO contents(id,create_time,update_time,content) VALUES(10,1,1,'保留正文');
      INSERT INTO schema_meta VALUES('main_schema_version','13',1);
      CREATE TRIGGER migration_reject BEFORE INSERT ON schema_meta BEGIN SELECT RAISE(ABORT,'拒绝提交'); END;
    `);
    const before = schema();
    expect(() => ensureMainSchema(db)).toThrow("拒绝提交");
    expect(schema()).toEqual(before);
    expect(db.prepare("SELECT content FROM contents WHERE id=10").get()).toEqual({
      content: "保留正文",
    });
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(
      db.prepare("SELECT value FROM schema_meta WHERE key='main_schema_version'").get()
    ).toEqual({ value: "13" });
  });

  it("文件数据库启用 WAL 与外键，重开继续使用同一基线", () => {
    const directory = mkdtempSync(join(tmpdir(), "tau-schema-"));
    directories.push(directory);
    const filename = join(directory, "test.db");
    db.close();
    db = new Database(filename);
    ensureMainSchema(db);
    expect(db.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    db.close();
    db = new Database(filename);
    ensureMainSchema(db);
    expect(
      db.prepare("SELECT value FROM schema_meta WHERE key = 'main_schema_version'").get()
    ).toEqual({ value: String(version) });
  });
  it("新库一次建成当前结构、提供方与版本，重复打开不写入", () => {
    ensureMainSchema(db);
    expect(
      db.prepare("SELECT value FROM schema_meta WHERE key = 'main_schema_version'").get()
    ).toEqual({ value: String(version) });
    expect(
      db.prepare("SELECT label FROM excerpt_provider WHERE source_type = 'web'").get()
    ).toEqual({ label: "网页" });
    expect(
      db.prepare("SELECT name FROM pragma_table_info('cards') WHERE name = 'links'").all()
    ).toEqual([]);
    expect(
      db
        .prepare("SELECT name FROM pragma_table_info('flashcards') WHERE name = 'memory_stability'")
        .get()
    ).toEqual({ name: "memory_stability" });
    const changes = db.prepare("SELECT total_changes() AS count").get();
    ensureMainSchema(db);
    expect(db.prepare("SELECT total_changes() AS count").get()).toEqual(changes);
  });

  it.each([undefined, "4", "5", "6", "7", "8", "9", "999"])(
    "版本标记 %s 不阻止开库，业务记录与额外字段保持原样",
    oldVersion => {
      ensureMainSchema(db);
      db.exec(
        "ALTER TABLE cards ADD COLUMN links TEXT; CREATE TABLE questions(id INTEGER PRIMARY KEY, content TEXT); INSERT INTO questions VALUES (1, '保留原数据')"
      );
      if (oldVersion === undefined) db.exec("DROP TABLE schema_meta");
      else
        db.prepare("UPDATE schema_meta SET value = ? WHERE key = 'main_schema_version'").run(
          oldVersion
        );
      ensureMainSchema(db);
      expect(db.prepare("SELECT content FROM questions").get()).toEqual({ content: "保留原数据" });
      expect(
        db.prepare("SELECT name FROM pragma_table_info('cards') WHERE name = 'links'").get()
      ).toEqual({ name: "links" });
      expect(
        db.prepare("SELECT value FROM schema_meta WHERE key = 'main_schema_version'").get()
      ).toEqual({ value: String(version) });
      const changes = db.prepare("SELECT total_changes() AS count").get();
      ensureMainSchema(db);
      expect(db.prepare("SELECT total_changes() AS count").get()).toEqual(changes);
    }
  );

  // 已有工作区升级不能弹出首次启动选用途，否则老用户会被要求重新挑功能
  it("只有空库标记等待选用途，已有库升级补表后不标记", () => {
    ensureMainSchema(db);
    const onboarding = () =>
      db.prepare("SELECT value FROM workspace_preferences WHERE key = 'features.onboarding'").get();
    expect(onboarding()).toEqual({ value: "pending" });

    db.exec("DROP TABLE workspace_preferences");
    db.prepare("UPDATE schema_meta SET value = 'stale' WHERE key = 'main_schema_hash'").run();
    ensureMainSchema(db);
    expect(onboarding()).toBeUndefined();
  });

  it("同版本补齐缺失索引，不改写已有数据和提供方名称", () => {
    ensureMainSchema(db);
    db.exec(
      "INSERT INTO migration_meta VALUES ('project:id-seq', '77'); UPDATE excerpt_provider SET label = '我的网页' WHERE source_type = 'web'; DROP INDEX idx_contents_update_time; UPDATE schema_meta SET value = 'stale' WHERE key = 'main_schema_hash'"
    );
    ensureMainSchema(db);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_contents_update_time'").get()
    ).toBeTruthy();
    expect(
      db.prepare("SELECT value FROM migration_meta WHERE key = 'project:id-seq'").get()
    ).toEqual({ value: "77" });
    expect(
      db.prepare("SELECT label FROM excerpt_provider WHERE source_type = 'web'").get()
    ).toEqual({ label: "我的网页" });
  });

  it("初始化失败时结构与版本标记一并回滚", () => {
    db.exec("CREATE VIEW contents AS SELECT 1 AS id");
    const before = schema();
    expect(() => ensureMainSchema(db)).toThrow();
    expect(schema()).toEqual(before);
  });
});

const oldReceiptsSql = `CREATE TABLE plugin_create_receipts (
 plugin_id TEXT NOT NULL,request_id TEXT NOT NULL,input_hash TEXT NOT NULL,
 entity TEXT NOT NULL CHECK(entity IN ('todo','event')),entity_id INTEGER NOT NULL,created_at INTEGER NOT NULL,
 operation_id TEXT NOT NULL,retired INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(plugin_id,request_id)
) WITHOUT ROWID;
INSERT INTO plugin_create_receipts VALUES('p','a','h','todo',7,1,'op-a',0),('p','b','h','event',8,2,'op-b',1);`;
it("旧创建回执约束升级保留全部回执及退役状态，目录删除可永久退役请求", () => {
  db.exec(oldReceiptsSql);
  const before = db.prepare("SELECT * FROM plugin_create_receipts ORDER BY request_id").all();
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM plugin_create_receipts ORDER BY request_id").all()).toEqual(
    before
  );
  db.exec(
    "INSERT INTO todo_group(id,title,create_time,update_time) VALUES(7,'目录',1,1);INSERT INTO plugin_create_receipts VALUES('p','c','h','todo-list',7,1,'op-c',0);DELETE FROM todo_group WHERE id=7"
  );
  expect(
    db.prepare("SELECT retired FROM plugin_create_receipts WHERE request_id='c'").get()
  ).toEqual({ retired: 1 });
  ensureMainSchema(db);
  expect(
    db
      .prepare(
        "SELECT * FROM plugin_create_receipts WHERE request_id IN ('a','b') ORDER BY request_id"
      )
      .all()
  ).toEqual(before);
});
it("回执升级后续初始化失败会恢复原约束与原数据", () => {
  db.exec(oldReceiptsSql);
  db.exec(
    "CREATE TABLE data_change_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,domain TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL);INSERT INTO data_change_log VALUES(900,'calendar','9','upsert')"
  );
  const before = db.prepare("SELECT * FROM plugin_create_receipts ORDER BY request_id").all();
  db.exec(
    "CREATE TABLE schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL CHECK(key<>'main_schema_version' OR value='14'),updated_at INTEGER)"
  );
  expect(() => ensureMainSchema(db)).toThrow();
  expect(db.prepare("SELECT * FROM plugin_create_receipts ORDER BY request_id").all()).toEqual(
    before
  );
  expect(() =>
    db.exec("INSERT INTO plugin_create_receipts VALUES('p','c','h','calendar',1,1,'op',0)")
  ).toThrow(/CHECK/);
  expect(
    db.prepare("SELECT name FROM sqlite_master WHERE name='plugin_create_receipts_upgrade'").all()
  ).toEqual([]);
  expect(db.prepare("SELECT * FROM data_change_log").get()).toEqual({
    seq: 900,
    domain: "calendar",
    entity_id: "9",
    operation: "upsert",
  });
  expect(
    (db.pragma("table_info(data_change_log)") as { name: string }[]).some(
      column => column.name === "action"
    )
  ).toBe(false);
});

it("对象事件升级保留旧日志和自增序号，历史动作保持未知且新写入正确分类", () => {
  db.exec(
    "CREATE TABLE data_change_log(seq INTEGER PRIMARY KEY AUTOINCREMENT,domain TEXT NOT NULL,entity_id TEXT NOT NULL,operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')));INSERT INTO data_change_log(seq,domain,entity_id,operation) VALUES(900,'calendar','9','upsert');"
  );
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM data_change_log").get()).toEqual({
    seq: 900,
    domain: "calendar",
    entity_id: "9",
    operation: "upsert",
    action: null,
  });
  db.exec(
    "INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(1,'新日历','blue',1,1)"
  );
  expect(db.prepare("SELECT seq,action FROM data_change_log WHERE entity_id='1'").get()).toEqual({
    seq: 901,
    action: "created",
  });
  ensureMainSchema(db);
  expect(db.prepare("SELECT COUNT(*) AS n FROM data_change_log").get()).toEqual({ n: 2 });
});

it("升级替换既有捕获触发器，不把新建误报成修改", () => {
  db.exec(currentSchema);
  db.exec(
    "DROP TRIGGER dc_calendar_insert;CREATE TRIGGER dc_calendar_insert AFTER INSERT ON calendar BEGIN INSERT INTO data_change_log(domain,entity_id,operation) VALUES('calendar',CAST(NEW.id AS TEXT),'upsert'); END;"
  );
  ensureMainSchema(db);
  db.exec(
    "INSERT INTO calendar(id,title,color,create_time,update_time) VALUES(1,'新日历','blue',1,1)"
  );
  expect(
    db.prepare("SELECT action FROM data_change_log WHERE domain='calendar' AND entity_id='1'").get()
  ).toEqual({ action: "created" });
});

it("updates the task validation view in place while preserving documents and task identities", () => {
  db.exec(currentSchema);
  db.exec(
    "DROP VIEW document_task_invalid_parts; CREATE VIEW document_task_invalid_parts AS SELECT id AS content_id,'' AS part_key,'outdated' AS reason FROM contents WHERE 0;"
  );
  const task = (id: string) => ({
    type: "check-list-item",
    taskId: id,
    children: [{ text: "待办" }],
  });
  db.prepare(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,10,20,?,1,1)"
  ).run(JSON.stringify([task("a")]));
  const before = db.prepare("SELECT * FROM contents").all();
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM contents").all()).toEqual(before);
  expect(
    db.prepare("SELECT task_id FROM document_task_identities WHERE content_id=1").all()
  ).toEqual([{ task_id: "a" }]);
  db.prepare("UPDATE contents SET content=? WHERE id=1").run(
    JSON.stringify([task("a"), task("a")])
  );
  expect(
    db.prepare("SELECT reason FROM document_task_projection_errors WHERE content_id=1").all()
  ).toEqual([{ reason: "invalid task projection" }]);
  db.prepare("UPDATE contents SET content=? WHERE id=1").run(
    JSON.stringify([task("a"), task("b")])
  );
  expect(
    db.prepare("SELECT reason FROM document_task_projection_errors WHERE content_id=1").all()
  ).toEqual([]);
  expect(
    db
      .prepare("SELECT task_id FROM document_task_identities WHERE content_id=1 ORDER BY task_id")
      .all()
  ).toEqual([{ task_id: "a" }, { task_id: "b" }]);
});

it("opens a library predating import provenance without rewriting its bodies and retains provenance across reopen", () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-import-origin-upgrade-"));
  directories.push(directory);
  const file = join(directory, "main.sqlite");
  db.close();
  db = new Database(file);
  db.exec(currentSchema.replace(/CREATE TABLE IF NOT EXISTS content_import_origins[\s\S]*?;/, ""));
  db.exec(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(17,10,20,'[]',0,1); INSERT INTO articles(id,title,content_id,create_time,update_time) VALUES(21,'原文',17,10,20)"
  );
  const original = db.prepare("SELECT * FROM contents WHERE id=17").get();
  db.close();
  db = new Database(file);
  ensureMainSchema(db);
  expect(db.prepare("SELECT * FROM contents WHERE id=17").get()).toEqual(original);
  db.prepare("INSERT INTO content_import_origins VALUES(17,'tau:bear','source',-1000,2000,?)").run(
    JSON.stringify({ labels: ["来源标签"] })
  );
  db.close();
  db = new Database(file);
  ensureMainSchema(db);
  expect(
    db
      .prepare(
        "SELECT importer_id,created_at,properties FROM content_import_origins WHERE content_id=17"
      )
      .get()
  ).toEqual({ importer_id: "tau:bear", created_at: -1000, properties: '{"labels":["来源标签"]}' });
  expect(db.prepare("SELECT * FROM contents WHERE id=17").get()).toEqual(original);
  db.exec("DELETE FROM articles WHERE id=21; DELETE FROM contents WHERE id=17");
  expect(db.prepare("SELECT content_id FROM content_import_origins").all()).toEqual([]);
});
