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
import { readContractDictionary } from "../content-contract-store";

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

it("同版本补充媒体笔记索引时保留已有条目和正文，重复开库不再改变结构", () => {
  db.exec(
    currentSchema.replace(
      /CREATE INDEX IF NOT EXISTS idx_(?:video_note_item|audio_note_entries)_content[^;]+;/g,
      ""
    )
  );
  db.exec(`
    INSERT INTO contents(id,create_time,update_time,content) VALUES(100,10,20,'[]'),(101,30,40,'[]');
    INSERT INTO video_notes(id,create_time,update_time,meta_info) VALUES(9,10,20,'{}');
    INSERT INTO audio_note_sources(id,create_time,update_time,meta_info) VALUES(12,30,40,'{}');
    INSERT INTO video_note_item(id,create_time,update_time,video_note_id,content_id,title)
      VALUES(42,10,20,9,100,'视频小结');
    INSERT INTO audio_note_entries(id,create_time,update_time,source_id,content_id,title)
      VALUES(55,30,40,12,101,'音频小结');
  `);
  const before = ["contents", "video_note_item", "audio_note_entries"].map(table =>
    db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
  );
  db.prepare(
    "INSERT INTO schema_meta(key,value,updated_at) VALUES('main_schema_version',?,1),('main_schema_hash','old',1)"
  ).run(String(version));
  ensureMainSchema(db);
  expect(
    ["contents", "video_note_item", "audio_note_entries"].map(table =>
      db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
    )
  ).toEqual(before);
  const upgraded = schema();
  ensureMainSchema(db);
  expect(schema()).toEqual(upgraded);
});

it("历史载荷升级在版本标记写入失败时整体回滚，不留下半个新布局", () => {
  ensureMainSchema(db);
  db.exec(
    "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,0,0,'[]',0,1);INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'old',4,'[]','original');"
  );
  db.exec(
    "DROP INDEX idx_content_history_cold;DROP TABLE content_history_versions;CREATE TABLE content_history_versions(document_id TEXT,sequence INTEGER,version_key TEXT,previous_key TEXT,target_key TEXT,checkpoint INTEGER,metadata TEXT,state BLOB,PRIMARY KEY(document_id,sequence));INSERT INTO content_history_versions VALUES('old',0,'base',NULL,NULL,1,'{\"kind\":\"baseline\",\"time\":0}',x'0000');CREATE TEMP TRIGGER fail_history_upgrade BEFORE UPDATE ON schema_meta WHEN NEW.key='main_schema_version' BEGIN SELECT RAISE(ABORT,'version write failed'); END;"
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
  expect(db.prepare("SELECT payload,payload_codec FROM content_history_versions").get()).toEqual({
    payload: Buffer.from([0, 0]),
    payload_codec: "raw",
  });
});

describe("主库当前基线", () => {
  it("PDF 元数据升级补列并按阅读记录回填一次状态，保留旧行与 update_time", () => {
    db.exec(`
      CREATE TABLE pdfs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,create_time INTEGER NOT NULL,update_time INTEGER NOT NULL,
        tags TEXT,content TEXT,is_local INTEGER NOT NULL,category TEXT DEFAULT 'default',
        file_name TEXT,file_path TEXT,remote_url TEXT,page_count INTEGER,last_open_time INTEGER,last_page INTEGER
      );
      INSERT INTO pdfs(id,create_time,update_time,tags,is_local,file_name,page_count,last_open_time,last_page) VALUES
        (1,1,7,'[]',1,'never.pdf',10,NULL,NULL),
        (2,1,7,'[]',1,'midway.pdf',10,5,4),
        (3,1,7,'["课程"]',1,'finished.pdf',10,5,10),
        (4,1,7,'[]',1,'single.pdf',1,5,1);
      CREATE TABLE schema_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL);
      INSERT INTO schema_meta VALUES('main_schema_version','24',1),('main_schema_hash','old',1);
    `);
    ensureMainSchema(db);
    const rows = () =>
      db.prepare("SELECT id,update_time,tags,reading_status,title FROM pdfs ORDER BY id").all();
    expect(rows()).toEqual([
      { id: 1, update_time: 7, tags: "[]", reading_status: "unread", title: null },
      { id: 2, update_time: 7, tags: "[]", reading_status: "reading", title: null },
      { id: 3, update_time: 7, tags: '["课程"]', reading_status: "done", title: null },
      { id: 4, update_time: 7, tags: "[]", reading_status: "reading", title: null },
    ]);
    // 回填只在补列时执行一次：用户之后手动改的状态不会被再次推断覆盖
    db.exec("UPDATE pdfs SET reading_status='archived' WHERE id=1");
    db.exec("UPDATE schema_meta SET value='old' WHERE key='main_schema_hash'");
    ensureMainSchema(db);
    expect(db.prepare("SELECT reading_status FROM pdfs WHERE id=1").get()).toEqual({
      reading_status: "archived",
    });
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
      CREATE TEMP TRIGGER fail_location_upgrade BEFORE UPDATE ON schema_meta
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

it("结构标记仍有效但血缘表缺失时补齐表和索引，保留既有会话", () => {
  ensureMainSchema(db);
  db.prepare(
    "INSERT INTO chat_session(id,scope,domain_ref,session_file,create_time,update_time) VALUES('reading','pdf-chat','42','reading.jsonl',1,1)"
  ).run();
  db.exec("DROP TABLE entity_lineage");
  ensureMainSchema(db);
  expect(db.prepare("SELECT scope,domain_ref FROM chat_session WHERE id='reading'").get()).toEqual({
    scope: "pdf-chat",
    domain_ref: "42",
  });
  db.prepare(
    "INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('pdf','42','chat-session','reading','discussed_in',1)"
  ).run();
  expect(() =>
    db
      .prepare(
        "INSERT INTO entity_lineage(src_kind,src_id,dst_kind,dst_id,relation,create_time) VALUES('pdf','42','chat-session','reading','discussed_in',1)"
      )
      .run()
  ).toThrow();
});
