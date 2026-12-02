import type Database from "better-sqlite3";
import { quoteIdentifier } from "@tau/database-replication/catalog";
import { RecoveryRowStore } from "./recovery-rows";
import {
  TaskPreparationIssue,
  readPreparationRows,
  refuseTaskPreparation as refuse,
} from "./task-preparation-values";

export interface PomodoroCalendarPreparationOptions {
  readonly source: string;
  readonly after?: bigint;
  readonly limit?: number;
}
export interface PomodoroCalendarPreparationBatch {
  readonly after: bigint | undefined;
  readonly hasMore: boolean;
  readonly prepared: readonly bigint[];
  readonly recovered: readonly string[];
  readonly unresolved: readonly { session: bigint; reason: string }[];
}

/** 映射证明历史来源，不从当前预设或计时时长重造旧日程。 */
export function prepareLegacyPomodoroCalendars(
  db: Database.Database,
  options: PomodoroCalendarPreparationOptions
): PomodoroCalendarPreparationBatch {
  const noSession = () => {
    if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
      throw new Error("已有复制会话需显式迁移，不能重新证明初次来源");
  };
  noSession();
  const limit = options.limit ?? 16;
  if (!Number.isInteger(limit) || limit < 1 || limit > 64)
    throw new Error("日程来源准备分页预算无效");
  const archive = new RecoveryRowStore(
    db,
    options.source,
    new Set(["calendar_event", "calendar_event_origins", "pomodoro_calendar_mapping"])
  );
  const columns = (
    db.prepare("PRAGMA table_info(calendar_event_records)").all() as { name: string }[]
  ).map(column => column.name);
  if (!columns.length) throw new Error("日程规范存储尚未建立");
  const mismatch = columns
    .map(column => `r.${quoteIdentifier(column)} IS NOT e.${quoteIdentifier(column)}`)
    .join(" OR ");
  const equal = db.prepare(
    `SELECT 1 FROM calendar_event e JOIN calendar_event_records r ON r.id=e.id WHERE e.id=? AND NOT (${mismatch})`
  );
  const owners = db
    .prepare(
      `SELECT DISTINCT m.pomodoro_session_id FROM pomodoro_calendar_mapping m JOIN calendar_event_origins o ON o.calendar_event_id=m.calendar_event_id WHERE o.kind='legacy' AND (? IS NULL OR m.pomodoro_session_id>?) ORDER BY m.pomodoro_session_id LIMIT ?`
    )
    .safeIntegers(true)
    .pluck()
    .all(options.after ?? null, options.after ?? null, limit + 1) as bigint[];
  if (owners.some(id => typeof id !== "bigint"))
    throw new Error("历史会话地址不是整数，当前页原资料保留");
  const prepared: bigint[] = [],
    recovered: string[] = [],
    unresolved: { session: bigint; reason: string }[] = [];
  for (const owner of owners.slice(0, limit)) {
    try {
      const saved = db
        .transaction(() => {
          noSession();
          const read = (sql: string, ...values: bigint[]) => readPreparationRows(db, sql, values);
          const session = read("SELECT id,end_time FROM pomodoro_sessions WHERE id=?", owner)[0];
          if (!session || typeof session.end_time !== "bigint")
            refuse("历史日程没有已结束的会话来源，原件保留");
          const mappings = read(
            "SELECT * FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=?",
            owner
          );
          const pending: { event: bigint; mapping: bigint }[] = [];
          for (const mapping of mappings) {
            if (typeof mapping.id !== "bigint" || typeof mapping.calendar_event_id !== "bigint")
              refuse("历史日程映射地址无效，原件保留");
            const event = mapping.calendar_event_id;
            const origin = read(
              "SELECT kind FROM calendar_event_origins WHERE calendar_event_id=?",
              event
            )[0];
            if (!origin || (origin.kind !== "legacy" && origin.kind !== "pomodoro"))
              refuse("历史日程来源回执与番茄钟映射矛盾，原件保留");
            if (!equal.get(event)) refuse("历史日程或规范副本缺失／不一致，原件保留");
            if (
              read("SELECT id FROM pomodoro_calendar_mapping WHERE calendar_event_id=?", event)
                .length !== 1
            )
              refuse("同一历史日程被多个会话认领，原件保留");
            if (
              db
                .prepare(
                  `SELECT 1 FROM todo_calendar_mapping WHERE calendar_event_id=? UNION ALL SELECT 1 FROM doc_task_calendar_link WHERE calendar_event_id=? UNION ALL SELECT 1 FROM todo_schedule_occurrence WHERE calendar_event_id=? LIMIT 1`
                )
                .get(event, event, event)
            )
              refuse("历史日程混有其他来源，原件保留");
            if (
              db
                .prepare(
                  `SELECT 1 FROM calendar_event e WHERE e.id=? AND (NOT EXISTS(SELECT 1 FROM calendar c WHERE c.id=e.calendar_id) OR (e.detail_content_id IS NOT NULL AND e.detail_content_id<>0 AND NOT EXISTS(SELECT 1 FROM contents c WHERE c.id=e.detail_content_id)))`
                )
                .get(event)
            )
              refuse("历史日程的目录或备注正文缺失，原件保留");
            if (origin.kind === "legacy") pending.push({ event, mapping: mapping.id });
          }
          const ids: string[] = [];
          for (const { event, mapping } of pending) {
            const component = `pomodoro-calendar:${owner}`;
            for (const ref of [
              { table: "calendar_event", key: [event] },
              { table: "calendar_event_origins", key: [event] },
              { table: "pomodoro_calendar_mapping", key: [mapping] },
            ]) {
              const record = archive.capture(ref, "pomodoro-calendar-provenance", component);
              archive.verify(record.id);
              ids.push(record.id);
            }
            db.prepare(
              "UPDATE calendar_event_origins SET kind='pomodoro' WHERE calendar_event_id=? AND kind='legacy'"
            ).run(event);
          }
          return ids;
        })
        .immediate();
      prepared.push(owner);
      recovered.push(...saved);
    } catch (error) {
      if (!(error instanceof TaskPreparationIssue)) throw error;
      unresolved.push({ session: owner, reason: error.message });
    }
  }
  return {
    after: owners.slice(0, limit).at(-1) ?? options.after,
    hasMore: owners.length > limit,
    prepared,
    recovered,
    unresolved,
  };
}
