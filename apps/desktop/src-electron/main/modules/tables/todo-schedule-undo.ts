import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { SqliteRow } from "../../types/table";
import { contentSession, readLocalSessionContent } from "../collaboration/content-sessions";

interface ScheduleUndo {
  kind: "create" | "convert";
  itemId: number;
  eventId: number;
  originalEvent?: SqliteRow;
  originalReminders?: number[];
}

interface StoredUndo extends ScheduleUndo {
  createdAt: number;
  fingerprint: string;
}
const records = new WeakMap<Database.Database, Map<string, StoredUndo>>();
const LIFETIME_MS = 10 * 60_000;
const MAX_RECORDS = 256;

function fingerprint(db: Database.Database, { itemId, eventId }: ScheduleUndo) {
  const rows = (table: string, where: string, ...ids: number[]) =>
    (db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...ids) as SqliteRow[])
      .map(row => JSON.stringify(row))
      .sort();
  const item = db.prepare("SELECT * FROM todo_item WHERE id=?").get(itemId) as
    | SqliteRow
    | undefined;
  const contentId = Number(item?.description_content_id ?? 0);
  const session = contentId ? contentSession(db, contentId) : undefined;
  const storedContent = contentId
    ? (db
        .prepare("SELECT id,create_time,update_time,content FROM content_snapshots WHERE id=?")
        .get(contentId) as
        | { id: number; create_time: number; update_time: number; content: string }
        | undefined)
    : undefined;
  const state = [
    item,
    rows("todo_item", "parent_id=?", itemId),
    rows("calendar_event", "id=? OR todo_item_id=?", eventId, itemId),
    rows(
      "item_reminder",
      "(owner_type='todo' AND owner_id=?) OR (owner_type='event' AND owner_id=?)",
      itemId,
      eventId
    ),
    rows("todo_recurrence", "todo_item_id=?", itemId),
    rows("todo_calendar_mapping", "todo_item_id=? OR calendar_event_id=?", itemId, eventId),
    rows("todo_note_link", "todo_id=?", itemId),
    rows("todo_recurrence_history", "todo_item_id=?", itemId),
    rows("todo_occurrence_override", "todo_item_id=?", itemId),
    rows("doc_task_calendar_link", "calendar_event_id=?", eventId),
    rows("todo_schedule_occurrence", "calendar_event_id=?", eventId),
    storedContent
      ? {
          ...storedContent,
          content: session
            ? readLocalSessionContent(session).content
            : JSON.parse(storedContent.content),
        }
      : null,
    contentId
      ? db.prepare("SELECT revision FROM content_documents WHERE content_id=?").get(contentId)
      : null,
  ];
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

/** 凭据只属于当前连接；外层事务提交失败后仍可按原状态重试。 */
export function rememberTodoScheduleUndo(db: Database.Database, record: ScheduleUndo): string {
  const pending = records.get(db) ?? new Map<string, StoredUndo>();
  records.set(db, pending);
  const now = Date.now();
  for (const [token, entry] of pending) {
    if (now - entry.createdAt > LIFETIME_MS) pending.delete(token);
  }
  while (pending.size >= MAX_RECORDS) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
  const token = randomUUID();
  pending.set(token, { ...record, createdAt: now, fingerprint: fingerprint(db, record) });
  return token;
}

export function readTodoScheduleUndo(
  db: Database.Database,
  token: string,
  kind: ScheduleUndo["kind"]
): ScheduleUndo {
  const record = records.get(db)?.get(token);
  if (
    !record ||
    record.kind !== kind ||
    Date.now() - record.createdAt > LIFETIME_MS ||
    record.fingerprint !== fingerprint(db, record)
  ) {
    throw new Error("UNDO_STALE: 日程或待办已变化，无法撤销");
  }
  return record;
}
