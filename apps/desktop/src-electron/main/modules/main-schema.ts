import { needsReceiptUpgrade, upgradeCreateReceipts } from "./main-plugin-receipts";
import { needsHistoryPayloadUpgrade, upgradeHistoryPayload } from "./main-history-payload";
import DocumentTaskIdentitiesTable from "./tables/document-task-identities";
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import MAIN_SCHEMA_SQL from "@tau/db-schema/schema/main.sql?raw";
import MAIN_SCHEMA_VERSION from "@tau/db-schema/schema/main-version.json";
import { migrateRowIds, rowIdTables, seedRowIdSequences } from "./main-row-ids";
import { FEATURE_ONBOARDING_KEY } from "./tables/workspace-preferences";
import { needsQueryDatabaseUpgrade, upgradeQueryDatabases } from "./main-query-databases";
import {
  needsContentContractStorageUpgrade,
  upgradeContentContractStorage,
} from "./main-content-contracts";

const PDF_META_COLUMNS = [
  ["title", "TEXT"],
  [
    "reading_status",
    "TEXT NOT NULL DEFAULT 'unread' CHECK(reading_status IN ('unread','reading','done','archived'))",
  ],
  ["author", "TEXT"],
  ["pub_year", "INTEGER"],
  ["venue", "TEXT"],
  ["summary", "TEXT"],
  ["doi", "TEXT"],
  ["content_hash", "TEXT"],
] as const;
/** 只在新加阅读状态列时执行一次：按打开记录与读到的页推断，之后由用户与阅读器维护 */
const PDF_READING_STATUS_BACKFILL = `UPDATE pdfs SET reading_status = CASE
  WHEN last_open_time IS NULL THEN 'unread'
  WHEN page_count > 1 AND last_page >= page_count THEN 'done'
  ELSE 'reading' END`;

const VIDEO_NOTE_META_COLUMNS = [
  ["speakers", "TEXT DEFAULT ''"],
  ["title", "TEXT NOT NULL DEFAULT ''"],
  ["tags", "TEXT NOT NULL DEFAULT '[]'"],
  [
    "watch_status",
    "TEXT NOT NULL DEFAULT 'unwatched' CHECK(watch_status IN ('unwatched','watching','done','archived'))",
  ],
  [
    "prev_watch_status",
    "TEXT NOT NULL DEFAULT 'watching' CHECK(prev_watch_status IN ('unwatched','watching','done'))",
  ],
  [
    "auto_complete_suppressed",
    "INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1))",
  ],
  ["author", "TEXT NOT NULL DEFAULT ''"],
  ["venue", "TEXT NOT NULL DEFAULT ''"],
  ["memo", "TEXT NOT NULL DEFAULT ''"],
  ["duration_ms", "INTEGER"],
  ["last_position_ms", "INTEGER NOT NULL DEFAULT 0"],
  ["last_open_time", "INTEGER"],
  ["cover_path", "TEXT NOT NULL DEFAULT ''"],
  ["content_hash", "TEXT NOT NULL DEFAULT ''"],
] as const;

const AUDIO_NOTE_META_COLUMNS = [
  ["title", "TEXT NOT NULL DEFAULT ''"],
  ["tags", "TEXT NOT NULL DEFAULT '[]'"],
  [
    "watch_status",
    "TEXT NOT NULL DEFAULT 'unwatched' CHECK(watch_status IN ('unwatched','watching','done','archived'))",
  ],
  [
    "prev_watch_status",
    "TEXT NOT NULL DEFAULT 'watching' CHECK(prev_watch_status IN ('unwatched','watching','done'))",
  ],
  [
    "auto_complete_suppressed",
    "INTEGER NOT NULL DEFAULT 0 CHECK(auto_complete_suppressed IN (0,1))",
  ],
  ["author", "TEXT NOT NULL DEFAULT ''"],
  ["venue", "TEXT NOT NULL DEFAULT ''"],
  ["memo", "TEXT NOT NULL DEFAULT ''"],
  ["last_position_ms", "INTEGER NOT NULL DEFAULT 0"],
  ["last_open_time", "INTEGER"],
  ["content_hash", "TEXT NOT NULL DEFAULT ''"],
] as const;

const mediaTitleBackfillSql = (
  table: "video_notes" | "audio_note_sources",
  refType: "video-note" | "audio-note",
  hasProjectItem: boolean
) => {
  const fromProject = hasProjectItem
    ? `(SELECT NULLIF(TRIM(pi.title), '') FROM project_item pi WHERE pi.ref_id = ${table}.id AND (pi.ref_type = '${refType}' OR pi.project_item_type = '${refType}') ORDER BY pi.update_time DESC LIMIT 1),`
    : "";
  return `UPDATE ${table} SET title = COALESCE(
    ${fromProject}
    CASE WHEN json_valid(meta_info) THEN COALESCE(
      NULLIF(TRIM(json_extract(meta_info, '$.title')), ''),
      NULLIF(TRIM(json_extract(meta_info, '$.fileName')), '')
    ) END,
    ''
  ) WHERE title = ''`;
};

const schemaHash = createHash("sha1").update(MAIN_SCHEMA_SQL).digest("hex");
const independentRowIdTables = rowIdTables(MAIN_SCHEMA_SQL);

/** 版本标记仅记录初始化结果，不作为开库门禁；结构与标记同事务提交。
 *  空库（没有任何表）是新建的工作区，在同一事务里标记等待首次启动选用途。 */
export function ensureMainSchema(db: Database.Database): void {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  const meta = tables.some(table => table.name === "schema_meta")
    ? Object.fromEntries(
        (
          db.prepare("SELECT key, value FROM schema_meta").all() as { key: string; value: string }[]
        ).map(({ key, value }) => [key, value])
      )
    : {};
  const projectionMissing = [
    "document_task_identities",
    "document_task_projection_state",
    "document_task_projection_errors",
  ].some(name => !tables.some(table => table.name === name));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  const lineageMissing = !tables.some(table => table.name === "entity_lineage");
  const receiptUpgrade = needsReceiptUpgrade(db);
  const queryDatabaseUpgrade = needsQueryDatabaseUpgrade(db);
  const contractStorageUpgrade = needsContentContractStorageUpgrade(db);
  const historyPayloadUpgrade = needsHistoryPayloadUpgrade(db);
  const hashChanged = meta.main_schema_hash !== schemaHash;
  const versionChanged = meta.main_schema_version !== String(MAIN_SCHEMA_VERSION);
  if (
    !projectionMissing &&
    !lineageMissing &&
    !receiptUpgrade &&
    !queryDatabaseUpgrade &&
    !contractStorageUpgrade &&
    !historyPayloadUpgrade &&
    !hashChanged &&
    !versionChanged
  ) {
    while (!DocumentTaskIdentitiesTable.prepare(db)) {
      /* 每批独立提交，允许中断后续建。 */
    }
    return;
  }
  // 升级期间资料库不可用；每次启动都触发升级说明标记没有落住，靠 reasons 定位
  const upgradeStartAt = Date.now();
  const reasons = [
    projectionMissing && "projection",
    lineageMissing && "entity-lineage",
    receiptUpgrade && "receipts",
    queryDatabaseUpgrade && "query-databases",
    contractStorageUpgrade && "content-contracts",
    historyPayloadUpgrade && "history-payload",
    hashChanged && "schema-hash",
    versionChanged && "version",
  ].filter(Boolean);
  const foreignKeyErrors = () => db.pragma("foreign_key_check") as Record<string, unknown>[];
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      const foreignKeys = new Set(foreignKeyErrors().map(row => JSON.stringify(row)));
      migrateRowIds(db, independentRowIdTables);
      upgradeCreateReceipts(db, MAIN_SCHEMA_SQL);
      if (tables.some(table => table.name === "calendar_event")) {
        const columns = db.pragma("table_info(calendar_event)") as { name: string }[];
        for (const [name, type] of [
          ["start_utc_ms", "INTEGER"],
          ["end_utc_ms", "INTEGER"],
          ["start_time_zone", "TEXT"],
          ["end_time_zone", "TEXT"],
          ["location", "TEXT"],
        ]) {
          if (!columns.some(column => column.name === name))
            db.exec(`ALTER TABLE calendar_event ADD COLUMN ${name} ${type}`);
        }
      }
      if (tables.some(table => table.name === "todo_item")) {
        const columns = db.pragma("table_info(todo_item)") as { name: string }[];
        for (const [name, definition] of [
          [
            "priority",
            "TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none','low','medium','high'))",
          ],
          ["tags", "TEXT NOT NULL DEFAULT '[]'"],
        ]) {
          if (!columns.some(column => column.name === name))
            db.exec(`ALTER TABLE todo_item ADD COLUMN ${name} ${definition}`);
        }
      }
      for (const [table, columns] of [
        [
          "pomodoro_presets",
          [
            ["rounds", "INTEGER NOT NULL DEFAULT 1"],
            ["break_min", "INTEGER NOT NULL DEFAULT 5"],
            ["long_break_min", "INTEGER NOT NULL DEFAULT 15"],
            ["auto_advance", "INTEGER NOT NULL DEFAULT 1"],
          ],
        ],
        [
          "pomodoro_sessions",
          [
            ["cycle_id", "INTEGER"],
            ["cycle_round", "INTEGER"],
          ],
        ],
        [
          "calendar_event_recurrence",
          [["exclude_holidays", "INTEGER NOT NULL DEFAULT 0 CHECK(exclude_holidays IN (0,1))"]],
        ],
        ["video_notes", VIDEO_NOTE_META_COLUMNS],
        ["audio_note_sources", AUDIO_NOTE_META_COLUMNS],
        ["pdfs", PDF_META_COLUMNS],
        ["ebooks", [["parse_options", "TEXT"]]],
      ] as const) {
        if (!tables.some(entry => entry.name === table)) continue;
        const existing = db.pragma(`table_info(${table})`) as { name: string }[];
        const hasProjectItem = tables.some(entry => entry.name === "project_item");
        for (const [name, definition] of columns) {
          if (existing.some(column => column.name === name)) continue;
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
          if (table === "pdfs" && name === "reading_status") db.exec(PDF_READING_STATUS_BACKFILL);
          if (table === "video_notes" && name === "title") {
            db.exec(mediaTitleBackfillSql("video_notes", "video-note", hasProjectItem));
          }
          if (table === "audio_note_sources" && name === "title") {
            db.exec(mediaTitleBackfillSql("audio_note_sources", "audio-note", hasProjectItem));
          }
          if (
            table === "video_notes" &&
            name === "watch_status" &&
            tables.some(entry => entry.name === "video_note_item")
          ) {
            db.exec(
              "UPDATE video_notes SET watch_status = 'watching' WHERE EXISTS (SELECT 1 FROM video_note_item vni WHERE vni.video_note_id = video_notes.id)"
            );
          }
          if (
            table === "audio_note_sources" &&
            name === "watch_status" &&
            tables.some(entry => entry.name === "audio_note_entries")
          ) {
            db.exec(
              "UPDATE audio_note_sources SET watch_status = 'watching' WHERE EXISTS (SELECT 1 FROM audio_note_entries ane WHERE ane.source_id = audio_note_sources.id)"
            );
          }
        }
      }
      const logExists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='data_change_log'")
        .get();
      if (
        logExists &&
        !(db.pragma("table_info(data_change_log)") as { name: string }[]).some(
          column => column.name === "action"
        )
      )
        db.exec(
          "ALTER TABLE data_change_log ADD COLUMN action TEXT CHECK(action IN ('created','updated','deleted'))"
        );
      for (const trigger of [
        "calendar_time_legacy_edit",
        "calendar_time_reader_version",
        "calendar_time_first_insert",
        "calendar_time_first_update",
        "dc_todo_item_insert",
        "dc_todo_item_update",
        "dc_todo_item_meta_update",
        "dc_calendar_event_insert",
        "dc_calendar_event_update",
        "dc_calendar_event_zone_update",
        "dc_todo_group_insert",
        "dc_todo_group_update",
        "dc_calendar_insert",
        "dc_calendar_update",
        "dc_document_task_identity_insert",
        "dc_content_documents_insert",
        "dc_content_documents_update",
        "dc_content_documents_delete",
        "dc_contents_update",
        "dc_contents_delete",
        "dc_content_document_blocks_insert",
        "dc_content_document_blocks_update",
        "dc_content_document_blocks_delete",
      ])
        db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
      upgradeContentContractStorage(db);
      upgradeHistoryPayload(db);
      db.exec("DROP VIEW IF EXISTS document_task_invalid_parts");
      db.exec(MAIN_SCHEMA_SQL);
      upgradeQueryDatabases(db);
      if (projectionMissing)
        db.prepare(
          "UPDATE document_task_projection_state SET ready=0,after_content_id=0,epoch=lower(hex(randomblob(16))) WHERE id='main'"
        ).run();
      seedRowIdSequences(db, independentRowIdTables);
      if (foreignKeyErrors().some(row => !foreignKeys.has(JSON.stringify(row))))
        throw new Error("主库编号升级引入了外键不一致");
      const write = db.prepare(
        "INSERT INTO schema_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
      );
      const now = Date.now();
      write.run("main_schema_version", String(MAIN_SCHEMA_VERSION), now);
      write.run("main_schema_hash", schemaHash, now);
      if (tables.length === 0)
        db.prepare(
          "INSERT OR IGNORE INTO workspace_preferences (key, value, update_time) VALUES (?, ?, ?)"
        ).run(FEATURE_ONBOARDING_KEY, "pending", now);
    }).immediate();
  } finally {
    db.pragma("foreign_keys = ON");
  }
  console.info(
    `[database] 主库结构升级完成: fromVersion=${meta.main_schema_version ?? "none"}, fromHash=${String(meta.main_schema_hash ?? "none").slice(0, 8)}, toVersion=${MAIN_SCHEMA_VERSION}, reasons=${reasons.join(",")}, elapsedMs=${Date.now() - upgradeStartAt}`
  );
  while (!DocumentTaskIdentitiesTable.prepare(db)) {
    /* 每批独立提交，允许中断后续建。 */
  }
}
