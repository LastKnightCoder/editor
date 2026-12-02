import type Database from "better-sqlite3";
import BOOTSTRAP_SQL from "@tau/db-schema/src/calendar-records/bootstrap.sql?raw";
import UPGRADE_V1_SQL from "@tau/db-schema/src/calendar-records/upgrade-v1.sql?raw";

export function needsCalendarRecordBootstrap(db: Database.Database): boolean {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name IN('schema_meta','calendar_event_records','calendar_event_origins')"
    )
    .pluck()
    .all() as string[];
  const marker = tables.includes("schema_meta")
    ? db.prepare("SELECT value FROM schema_meta WHERE key='calendar_records_storage'").pluck().get()
    : undefined;
  if (marker !== undefined && marker !== "1" && marker !== "2")
    throw new Error("日程规范存储版本不兼容，原资料保留");
  if (
    marker === "1" &&
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='replica_state'").get() &&
    db.prepare("SELECT 1 FROM replica_state LIMIT 1").get()
  )
    throw new Error("已有复制会话的日程存储升级需要显式日志迁移，原队列保留");
  const count =
    Number(tables.includes("calendar_event_records")) +
    Number(tables.includes("calendar_event_origins"));
  if (count === 1 || (marker !== undefined && count !== 2))
    throw new Error("日程规范存储缺失，需要从规范材料恢复，不能从读取缓存重建");
  if (
    count === 2 &&
    db
      .prepare(
        `SELECT 1 FROM calendar_event_origins o WHERE (o.kind IN('manual','legacy') ${marker === "2" ? "OR o.kind='pomodoro'" : ""}) AND NOT EXISTS(SELECT 1 FROM calendar_event_records r WHERE r.id=o.calendar_event_id) LIMIT 1`
      )
      .get()
  )
    throw new Error("日程规范记录缺失，读取缓存和原输入保留");
  return marker !== "2";
}

export function bootstrapCalendarRecords(db: Database.Database, needed: boolean): void {
  if (!needed) return;
  if (!db.inTransaction) throw new Error("日程规范存储初始化需要原升级事务");
  const marker = db
    .prepare("SELECT value FROM schema_meta WHERE key='calendar_records_storage'")
    .pluck()
    .get();
  db.exec(marker === "1" ? UPGRADE_V1_SQL : BOOTSTRAP_SQL);
  db.prepare(
    "INSERT INTO schema_meta(key,value,updated_at)VALUES('calendar_records_storage','2',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at"
  ).run(Date.now());
  needsCalendarRecordBootstrap(db);
}
