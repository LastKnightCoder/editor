import type Database from "better-sqlite3";
import ContentTable from "../tables/content";
import { canonical, fail, type Row } from "./common";

const KEYS: Record<string, string[]> = {
  todo_item: ["id"],
  item_reminder: ["owner_type", "owner_id", "offset_ms"],
  calendar_event: ["id"],
  todo_recurrence: ["id"],
  todo_recurrence_completion: ["id"],
  todo_calendar_mapping: ["id"],
  todo_note_link: ["id"],
  doc_task_calendar_link: ["calendar_event_id"],
  todo_schedule_occurrence: ["calendar_event_id"],
  todo_group: ["id"],
  calendar: ["id"],
  todo_recurrence_history: ["series_id"],
  todo_occurrence_override: ["todo_item_id", "todo_created_at", "series_id", "occurrence_date"],
  calendar_event_recurrence: ["id"],
  calendar_event_exception: ["id"],
  calendar_event_note_link: ["id"],
};
const EVENT_CHILD_TABLES = new Set([
  "calendar_event_recurrence",
  "calendar_event_exception",
  "calendar_event_note_link",
  "doc_task_calendar_link",
  "todo_schedule_occurrence",
]);
export type Snapshot = Record<string, Row[]>;
export function normalizeSnapshotRow(table: string, row: Row | undefined): Row | undefined {
  if (table !== "calendar_event" || !row) return row;
  const normalized = { ...row };
  // 旧快照缺少新增的可空列，空值不代表后续编辑。
  for (const field of [
    "start_utc_ms",
    "end_utc_ms",
    "start_time_zone",
    "end_time_zone",
    "location",
  ])
    if (normalized[field] === null) delete normalized[field];
  return normalized;
}
const dependencies = new Set(["todo_group", "calendar"]);
function withDependencies(db: Database.Database, snapshot: Snapshot): Snapshot {
  for (const [table, rows, field] of [
    ["todo_group", snapshot.todo_item ?? [], "group_id"],
    ["calendar", snapshot.calendar_event ?? [], "calendar_id"],
  ] as const) {
    const ids = [...new Set(rows.map(row => row[field]))];
    snapshot[table] = ids.length
      ? (db
          .prepare(
            `SELECT id,create_time FROM ${table} WHERE id IN (${ids.map(() => "?").join(",")})`
          )
          .all(...ids) as Row[])
      : [];
  }
  return snapshot;
}
export function captureTodos(db: Database.Database, ids: number[]): Snapshot {
  if (!ids.length) return {};
  const marks = ids.map(() => "?").join(",");
  const result: Snapshot = {};
  const take = (table: string, where: string) => {
    result[table] = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...ids) as Row[];
  };
  take("todo_item", `id IN (${marks})`);
  take("todo_recurrence", `todo_item_id IN (${marks})`);
  take(
    "todo_recurrence_completion",
    `recurrence_id IN (SELECT id FROM todo_recurrence WHERE todo_item_id IN (${marks}))`
  );
  take("todo_calendar_mapping", `todo_item_id IN (${marks})`);
  take("todo_note_link", `todo_id IN (${marks})`);
  take("todo_recurrence_history", `todo_item_id IN (${marks})`);
  take("todo_occurrence_override", `todo_item_id IN (${marks})`);
  result.calendar_event = db
    .prepare(
      `SELECT * FROM calendar_event WHERE todo_item_id IN (${marks})
    OR id IN (SELECT calendar_event_id FROM todo_calendar_mapping WHERE todo_item_id IN (${marks}))`
    )
    .all(...ids, ...ids) as Row[];
  const events = (result.calendar_event ?? []).map(row => row.id);
  result.todo_schedule_occurrence = events.length
    ? (db
        .prepare(
          `SELECT * FROM todo_schedule_occurrence WHERE calendar_event_id IN (${events.map(() => "?").join(",")})`
        )
        .all(...events) as Row[])
    : [];
  result.calendar_event_note_link = events.length
    ? (db
        .prepare(
          `SELECT * FROM calendar_event_note_link WHERE event_id IN (${events.map(() => "?").join(",")})`
        )
        .all(...events) as Row[])
    : [];
  result.item_reminder = db
    .prepare(
      `SELECT * FROM item_reminder WHERE (owner_type='todo' AND owner_id IN (${marks})) OR (owner_type='event' AND owner_id IN (SELECT id FROM calendar_event WHERE todo_item_id IN (${marks}))) ORDER BY owner_type,owner_id,offset_ms`
    )
    .all(...ids, ...ids) as Row[];
  return withDependencies(db, result);
}
export function captureEvents(db: Database.Database, ids: number[]): Snapshot {
  const baseIds = [...new Set(ids)];
  if (!baseIds.length) return {};
  const baseMarks = baseIds.map(() => "?").join(",");
  const overrideRows = db
    .prepare(
      `SELECT override_event_id AS id FROM calendar_event_exception WHERE event_id IN (${baseMarks}) AND override_event_id IS NOT NULL`
    )
    .all(...baseIds) as Array<{ id: number }>;
  const allIds = [...new Set([...baseIds, ...overrideRows.map(row => Number(row.id))])];
  const marks = allIds.map(() => "?").join(",");
  const result: Snapshot = {
    item_reminder: db
      .prepare(
        `SELECT * FROM item_reminder WHERE owner_type='event' AND owner_id IN (${marks}) ORDER BY owner_type,owner_id,offset_ms`
      )
      .all(...allIds) as Row[],
    calendar_event: db
      .prepare(`SELECT * FROM calendar_event WHERE id IN (${marks})`)
      .all(...allIds) as Row[],
    doc_task_calendar_link: db
      .prepare(`SELECT * FROM doc_task_calendar_link WHERE calendar_event_id IN (${marks})`)
      .all(...allIds) as Row[],
    todo_schedule_occurrence: db
      .prepare(`SELECT * FROM todo_schedule_occurrence WHERE calendar_event_id IN (${marks})`)
      .all(...allIds) as Row[],
    calendar_event_recurrence: db
      .prepare(`SELECT * FROM calendar_event_recurrence WHERE event_id IN (${marks})`)
      .all(...allIds) as Row[],
    calendar_event_exception: db
      .prepare(
        `SELECT * FROM calendar_event_exception WHERE event_id IN (${marks}) OR override_event_id IN (${marks})`
      )
      .all(...allIds, ...allIds) as Row[],
    calendar_event_note_link: db
      .prepare(`SELECT * FROM calendar_event_note_link WHERE event_id IN (${marks})`)
      .all(...allIds) as Row[],
  };
  return withDependencies(db, result);
}
export function mergeSnapshots(...snapshots: Snapshot[]): Snapshot {
  const result: Snapshot = {};
  for (const snapshot of snapshots)
    for (const [table, rows] of Object.entries(snapshot)) {
      const byKey = new Map((result[table] ?? []).map(row => [rowKey(table, row), row]));
      for (const row of rows) byKey.set(rowKey(table, row), row);
      result[table] = [...byKey.values()];
    }
  return result;
}
const rowKey = (table: string, row: Row) => canonical(KEYS[table].map(key => row[key]));
export function snapshotEffects(before: Snapshot, after: Snapshot) {
  const effects: Record<string, { created: number; updated: number; deleted: number }> = {};
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (dependencies.has(table)) continue;
    const previous = new Map((before[table] ?? []).map(row => [rowKey(table, row), row]));
    const current = new Map((after[table] ?? []).map(row => [rowKey(table, row), row]));
    const counts = { created: 0, updated: 0, deleted: 0 };
    for (const key of new Set([...previous.keys(), ...current.keys()])) {
      if (!previous.has(key)) counts.created++;
      else if (!current.has(key)) counts.deleted++;
      else if (canonical(previous.get(key)) !== canonical(current.get(key))) counts.updated++;
    }
    if (counts.created + counts.updated + counts.deleted) effects[table] = counts;
  }
  return effects;
}
export function captureKnown(db: Database.Database, snapshot: Snapshot): Snapshot {
  return Object.fromEntries(
    Object.entries(snapshot).map(([table, rows]) => {
      if (!KEYS[table]) fail("INVALID_SNAPSHOT", "撤销快照包含未知表");
      const statement = db.prepare(
        `SELECT ${dependencies.has(table) ? "id,create_time" : "*"} FROM ${table} WHERE ${KEYS[table].map(key => `${key}=?`).join(" AND ")}`
      );
      return [
        table,
        rows.flatMap(row => {
          const current = statement.get(...KEYS[table].map(key => row[key])) as Row | undefined;
          return current ? [current] : [];
        }),
      ];
    })
  );
}

function references(snapshot: Snapshot): Map<number, number> {
  const result = new Map<number, number>();
  for (const [table, field] of [
    ["todo_item", "description_content_id"],
    ["todo_note_link", "content_id"],
    ["calendar_event", "detail_content_id"],
    ["calendar_event_note_link", "content_id"],
  ]) {
    for (const row of snapshot[table] ?? []) {
      // 系统日历标记借用待办描述，未持有额外引用。
      if (
        table === "calendar_event" &&
        (snapshot.todo_calendar_mapping ?? []).some(link => link.calendar_event_id === row.id)
      )
        continue;
      const id = Number(row[field]);
      if (id > 0) result.set(id, (result.get(id) ?? 0) + 1);
    }
  }
  return result;
}
export function pinSnapshot(db: Database.Database, operationId: string, snapshot: Snapshot) {
  for (const id of references(snapshot).keys()) {
    const row = db.prepare("SELECT create_time FROM content_snapshots WHERE id=?").get(id) as
      | { create_time: number }
      | undefined;
    if (!row) return fail("NOT_FOUND", "关联正文不存在");
    const inserted = db
      .prepare("INSERT OR IGNORE INTO task_assistant_content_pin VALUES (?,?,?)")
      .run(operationId, id, row.create_time).changes;
    if (inserted) ContentTable.incrementRefCount(db, id);
  }
}
export function releasePins(db: Database.Database, operationId: string) {
  const pins = db
    .prepare("SELECT * FROM task_assistant_content_pin WHERE operation_id=?")
    .all(operationId) as Array<{ content_id: number; content_created_at: number }>;
  for (const pin of pins) {
    const row = db
      .prepare("SELECT create_time,ref_count FROM content_snapshots WHERE id=?")
      .get(pin.content_id) as { create_time: number; ref_count: number } | undefined;
    if (row?.create_time === pin.content_created_at) {
      if (row.ref_count > 1) ContentTable.decrementRefCount(db, pin.content_id);
      else ContentTable.deleteContent(db, pin.content_id);
    }
  }
  db.prepare("DELETE FROM task_assistant_content_pin WHERE operation_id=?").run(operationId);
}

export function restoreSnapshot(
  db: Database.Database,
  before: Snapshot,
  after: Snapshot,
  validateOnly = false
) {
  const reminderOwners = new Map<string, { owner: string; id: number }>();
  for (const [table, owner] of [
    ["todo_item", "todo"],
    ["calendar_event", "event"],
  ] as const)
    for (const row of [...(before[table] ?? []), ...(after[table] ?? [])])
      reminderOwners.set(`${owner}:${row.id}`, { owner, id: Number(row.id) });
  for (const { owner, id } of reminderOwners.values()) {
    const current = db
      .prepare("SELECT * FROM item_reminder WHERE owner_type=? AND owner_id=? ORDER BY offset_ms")
      .all(owner, id);
    const expected = (after.item_reminder ?? [])
      .filter(row => row.owner_type === owner && row.owner_id === id)
      .sort((a, b) => Number(a.offset_ms) - Number(b.offset_ms));
    if (canonical(current) !== canonical(expected))
      fail("UNDO_CONFLICT", "提醒已有后续修改，不能自动撤销");
  }
  for (const table of dependencies)
    for (const identity of before[table] ?? []) {
      const current = db.prepare(`SELECT create_time FROM ${table} WHERE id=?`).get(identity.id) as
        | { create_time: number }
        | undefined;
      if (!current || current.create_time !== identity.create_time)
        fail("UNDO_CONFLICT", "原项目或日历已删除或被重新创建，不能自动撤销");
    }
  const changes: Array<{ table: string; before?: Row; after?: Row }> = [];
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (dependencies.has(table)) continue;
    if (!KEYS[table]) fail("INVALID_SNAPSHOT", "撤销快照包含未知表");
    const oldRows = new Map((before[table] ?? []).map(row => [rowKey(table, row), row]));
    const newRows = new Map((after[table] ?? []).map(row => [rowKey(table, row), row]));
    for (const key of new Set([...oldRows.keys(), ...newRows.keys()])) {
      const previous = oldRows.get(key),
        expected = newRows.get(key);
      if (canonical(previous) === canonical(expected)) continue;
      const identity = expected ?? previous;
      if (!identity) continue;
      const current = db
        .prepare(
          `SELECT * FROM ${table} WHERE ${KEYS[table].map(field => `${field}=?`).join(" AND ")}`
        )
        .get(...KEYS[table].map(field => identity[field])) as Row | undefined;
      if (
        canonical(normalizeSnapshotRow(table, current)) !==
        canonical(normalizeSnapshotRow(table, expected))
      )
        fail("UNDO_CONFLICT", "操作对象已有后续修改，不能自动撤销");
      changes.push({ table, before: previous, after: expected });
    }
  }
  for (const { table, before: previous, after: next } of changes) {
    if (
      table === "calendar_event" &&
      previous &&
      !db.prepare("SELECT 1 FROM calendar WHERE id=?").get(previous.calendar_id)
    )
      fail("UNDO_CONFLICT", "原日历已删除，无法恢复日程");
    if (
      (table === "calendar_event_recurrence" ||
        table === "calendar_event_exception" ||
        table === "calendar_event_note_link") &&
      previous
    ) {
      const restoredEvents = new Set((before.calendar_event ?? []).map(row => row.id));
      if (
        !restoredEvents.has(previous.event_id) &&
        !db.prepare("SELECT 1 FROM calendar_event WHERE id=?").get(previous.event_id)
      )
        fail("UNDO_CONFLICT", "原主日程已删除，无法恢复关联数据");
      if (
        table === "calendar_event_exception" &&
        previous.override_event_id != null &&
        !restoredEvents.has(previous.override_event_id) &&
        !db.prepare("SELECT 1 FROM calendar_event WHERE id=?").get(previous.override_event_id)
      )
        fail("UNDO_CONFLICT", "原例外日程已删除，无法恢复关联关系");
    }
    if (table === "todo_item" && previous) {
      const restoredIds = new Set((before.todo_item ?? []).map(row => row.id));
      if (!db.prepare("SELECT 1 FROM todo_group WHERE id=?").get(previous.group_id))
        fail("UNDO_CONFLICT", "原项目已删除，无法撤销");
      if (
        previous.parent_id != null &&
        !restoredIds.has(previous.parent_id) &&
        !db.prepare("SELECT 1 FROM todo_item WHERE id=?").get(previous.parent_id)
      )
        fail("UNDO_CONFLICT", "原父待办已删除，无法撤销");
    }
    if (table === "todo_item" && !previous && next) {
      const expectedChildren = new Set((after.todo_item ?? []).map(row => row.id));
      const children = db.prepare("SELECT id FROM todo_item WHERE parent_id=?").all(next.id) as {
        id: number;
      }[];
      if (children.some(child => !expectedChildren.has(child.id)))
        fail("UNDO_CONFLICT", "待办新增了子项，不能撤销创建");
      const expectedEvents = new Set((after.calendar_event ?? []).map(row => row.id));
      const events = db
        .prepare("SELECT id FROM calendar_event WHERE todo_item_id=?")
        .all(next.id) as { id: number }[];
      if (events.some(event => !expectedEvents.has(event.id)))
        fail("UNDO_CONFLICT", "待办新增了安排，不能撤销创建");
    }
  }
  if (validateOnly) return;
  // 删除先清子表再删主日程（避免删除触发器改写待还原的例外行），恢复先写主日程再写子表。
  const deletions = changes
    .filter(change => !change.before && change.after)
    .sort(
      (a, b) => Number(EVENT_CHILD_TABLES.has(b.table)) - Number(EVENT_CHILD_TABLES.has(a.table))
    );
  const restorations = changes
    .filter(change => change.before)
    .sort(
      (a, b) => Number(EVENT_CHILD_TABLES.has(a.table)) - Number(EVENT_CHILD_TABLES.has(b.table))
    );
  for (const { table, after: next } of deletions) {
    if (!next) continue;
    const identity = next;
    db.prepare(
      `DELETE FROM ${table} WHERE ${KEYS[table].map(key => `${key}=?`).join(" AND ")}`
    ).run(...KEYS[table].map(key => identity[key]));
  }
  for (const { table, before: previous } of restorations) {
    if (!previous) continue;
    const fields = Object.keys(previous);
    const updates = fields
      .filter(field => !KEYS[table].includes(field))
      .map(field => `${field}=excluded.${field}`)
      .join(",");
    db.prepare(
      `INSERT INTO ${table} (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")}) ON CONFLICT (${KEYS[table].join(",")}) ${updates ? `DO UPDATE SET ${updates}` : "DO NOTHING"}`
    ).run(...fields.map(field => previous[field]));
  }
  // 恢复首条提醒的触发器会清空追加项，因此最后恢复每个对象的完整提醒集合。
  for (const { owner, id } of reminderOwners.values()) {
    db.prepare("DELETE FROM item_reminder WHERE owner_type=? AND owner_id=?").run(owner, id);
    for (const row of before.item_reminder ?? [])
      if (row.owner_type === owner && row.owner_id === id)
        db.prepare("INSERT INTO item_reminder(owner_type,owner_id,offset_ms) VALUES(?,?,?)").run(
          owner,
          id,
          row.offset_ms
        );
  }
  const oldRefs = references(before),
    newRefs = references(after);
  for (const id of new Set([...oldRefs.keys(), ...newRefs.keys()])) {
    const difference = (oldRefs.get(id) ?? 0) - (newRefs.get(id) ?? 0);
    for (let count = 0; count < Math.abs(difference); count++) {
      if (difference > 0) ContentTable.incrementRefCount(db, id);
      else ContentTable.deleteContent(db, id);
    }
  }
}
