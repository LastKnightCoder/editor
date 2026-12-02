import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import type { CapturedRow } from "../driver";
import type { ReplicaProjector } from "../projections";
import { quoteIdentifier } from "../catalog";
import { withReplicaInstallScope } from "../install-scope";
import { materializePomodoroCalendarPlan } from "./pomodoro-calendar-plan";

/** 用户安排及历史番茄钟从规范事实还原，待办窗口标记保持本机来源。 */
export function calendarRecordProjection(
  db: Database.Database,
  profile: ReplicationProfile
): ReplicaProjector {
  const record = profile.tables.find(table => table.name === "calendar_event_records");
  const mapping = profile.tables.find(table => table.name === "pomodoro_calendar_mapping");
  const session = profile.tables.find(table => table.name === "pomodoro_sessions");
  if (
    !record ||
    profile.tables.some(table =>
      ["calendar_event", "calendar_event_origins", "todo_calendar_mapping"].includes(table.name)
    )
  )
    throw new Error("日程读取投影要求规范记录为唯一日程权威");
  const columns = record.columns.map(column => column.name);
  const actual = db.prepare("PRAGMA table_info(calendar_event)").all() as { name: string }[];
  if (actual.length !== columns.length || actual.some(column => !columns.includes(column.name)))
    throw new Error("日程读取列与规范存储不一致，需要同源迁移");
  if (db.prepare("SELECT 1 FROM calendar_event_origins WHERE kind='legacy' LIMIT 1").get())
    throw new Error("旧日程来源尚未证明，原始记录保留");
  if (
    !mapping &&
    db.prepare("SELECT 1 FROM calendar_event_origins WHERE kind='pomodoro' LIMIT 1").get()
  )
    throw new Error("历史番茄钟日程需要会话来源事实，不能作为缓存忽略");
  if (
    db
      .prepare(
        "SELECT 1 FROM calendar_event e WHERE NOT EXISTS(SELECT 1 FROM calendar_event_origins o WHERE o.calendar_event_id=e.id) LIMIT 1"
      )
      .get()
  )
    throw new Error("日程读取行没有来源回执，需要显式准备");
  if (
    db
      .prepare(
        "SELECT 1 FROM calendar_event_origins o WHERE o.kind IN('manual','pomodoro') AND NOT EXISTS(SELECT 1 FROM calendar_event_records r WHERE r.id=o.calendar_event_id) LIMIT 1"
      )
      .get()
  )
    throw new Error("日程规范记录缺失，不能从缓存重新造事实");
  const fields = columns.filter(column => column !== "id"),
    names = columns.map(quoteIdentifier).join(",");
  const install =
    db.prepare(`INSERT INTO calendar_event(${names}) SELECT ${names} FROM calendar_event_records WHERE id=?
    ON CONFLICT(id) DO UPDATE SET ${fields.map(column => `${quoteIdentifier(column)}=excluded.${quoteIdentifier(column)}`).join(",")}
    WHERE ${fields.map(column => `calendar_event.${quoteIdentifier(column)} IS NOT excluded.${quoteIdentifier(column)}`).join(" OR ")}`);
  const origin = db.prepare("SELECT kind FROM calendar_event_origins WHERE calendar_event_id=?");
  const exists = db.prepare("SELECT 1 FROM calendar_event_records WHERE id=?");
  const drop = db.prepare("DELETE FROM calendar_event WHERE id=?");
  const installOrigin = db.prepare(
    "INSERT INTO calendar_event_origins(calendar_event_id,kind)VALUES(?,?) ON CONFLICT(calendar_event_id) DO UPDATE SET kind=excluded.kind WHERE kind IS NOT excluded.kind"
  );
  const mappingOwners = db.prepare(
    "SELECT pomodoro_session_id FROM pomodoro_calendar_mapping WHERE calendar_event_id=? LIMIT 2"
  );
  const mappingEvent = db
    .prepare("SELECT calendar_event_id FROM pomodoro_calendar_mapping WHERE id=?")
    .pluck();
  const dropOrigin = db.prepare("DELETE FROM calendar_event_origins WHERE calendar_event_id=?");
  const kindOf = (id: bigint) => origin.get(id) as { kind: string } | undefined;
  function* initialIds(): Generator<bigint> {
    let after: bigint | undefined;
    for (;;) {
      const page = (
        after === undefined
          ? db.prepare("SELECT id FROM calendar_event_records ORDER BY id LIMIT 128").pluck().all()
          : db
              .prepare("SELECT id FROM calendar_event_records WHERE id>? ORDER BY id LIMIT 128")
              .pluck()
              .all(after)
      ) as bigint[];
      if (!page.length) return;
      yield* page;
      after = page.at(-1);
      if (page.length < 128) return;
    }
  }
  return {
    tables: [
      "calendar_event",
      "calendar_event_origins",
      "todo_calendar_mapping",
      ...(!mapping ? ["pomodoro_calendar_mapping"] : []),
    ],
    apply(changes) {
      if (!db.inTransaction) throw new Error("日程读取投影需要原事务");
      let ids: Iterable<bigint>;
      const planned = new Set<bigint>();
      const ownerOf = db
        .prepare(
          "SELECT pomodoro_session_id FROM pomodoro_calendar_mapping WHERE calendar_event_id=?"
        )
        .safeIntegers(true)
        .pluck();
      const ownerEvents = db
        .prepare(
          "SELECT calendar_event_id FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=?"
        )
        .safeIntegers(true)
        .pluck();
      if (changes === undefined && session) {
        for (const id of db
          .prepare("SELECT id FROM pomodoro_sessions WHERE calendar_plan IS NOT NULL")
          .safeIntegers(true)
          .pluck()
          .all() as bigint[])
          planned.add(id);
      }
      if (changes === undefined) ids = initialIds();
      else {
        const changed = new Set<bigint>();
        const index = record.columns.findIndex(column => column.name === "id");
        for (const change of changes as readonly CapturedRow[]) {
          if (session && change.table === session.name) {
            const index = session.columns.findIndex(column => column.name === "id");
            const id = change.newValues[index] ?? change.oldValues[index];
            if (typeof id !== "bigint") throw new Error("番茄钟会话地址无效");
            planned.add(id);
            for (const event of ownerEvents.all(id) as bigint[]) changed.add(event);
            continue;
          }
          if (mapping && change.table === mapping.name) {
            const ownerIndex = mapping.columns.findIndex(
              column => column.name === "pomodoro_session_id"
            );
            for (const owner of [change.oldValues[ownerIndex], change.newValues[ownerIndex]])
              if (typeof owner === "bigint") planned.add(owner);
            const eventIndex = mapping.columns.findIndex(
              column => column.name === "calendar_event_id"
            );
            for (const value of [change.oldValues[eventIndex], change.newValues[eventIndex]])
              if (typeof value === "bigint") changed.add(value);
            const idIndex = mapping.columns.findIndex(column => column.name === "id");
            const id = change.newValues[idIndex] ?? change.oldValues[idIndex];
            if (typeof id === "bigint") {
              const event = mappingEvent.get(id);
              if (typeof event === "bigint") changed.add(event);
            }
            continue;
          }
          if (change.table !== record.name) continue;
          const id = change.newValues[index] ?? change.oldValues[index];
          if (typeof id !== "bigint") throw new Error("日程规范记录地址无效");
          changed.add(id);
        }
        ids = changed;
      }
      const iterator = ids[Symbol.iterator]();
      let current = iterator.next();
      if (current.done) {
        for (const id of planned) materializePomodoroCalendarPlan(db, id);
        return planned.size ? ["calendar_event", "calendar_event_origins"] : [];
      }
      withReplicaInstallScope(
        db,
        () => {
          while (!current.done) {
            const id = current.value,
              origin = kindOf(id);
            if (origin && origin.kind !== "manual" && !(mapping && origin.kind === "pomodoro"))
              throw new Error("用户日程编号已被本机标记占用，原数据保留");
            if (exists.get(id)) {
              const owners = mappingOwners.all(id);
              if (owners.length > 1) throw new Error("历史日程拥有多个番茄钟来源，原数据保留");
              if (owners.length && !mapping) throw new Error("历史番茄钟日程缺少来源事实");
              installOrigin.run(id, owners.length ? "pomodoro" : "manual");
              install.run(id);
              for (const owner of ownerOf.all(id) as bigint[]) planned.add(owner);
            } else if (origin) {
              drop.run(id);
              dropOrigin.run(id);
            }
            current = iterator.next();
          }
        },
        { required: true }
      );
      for (const id of planned) materializePomodoroCalendarPlan(db, id);
      return ["calendar_event", "calendar_event_origins"];
    },
  };
}
