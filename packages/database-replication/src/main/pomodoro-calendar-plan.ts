import type Database from "better-sqlite3";
import { readPomodoroCalendarPlan } from "@tau/db-schema/pomodoro";
import { withReplicaInstallScope } from "../install-scope";

export function localPomodoroCalendarPlan(text: string | null) {
  return readPomodoroCalendarPlan(text === null ? null : JSON.parse(text), value => {
    if (
      (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) &&
      (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    )
      throw new Error("番茄钟显示计划的本机编号无效");
    return BigInt(value);
  });
}

/** 只物化会话选中的片段；未显示的历史记录和正文继续由规范事实持有。 */
export function materializePomodoroCalendarPlan(
  db: Database.Database,
  sessionId: bigint | number
): boolean {
  const session = db
    .prepare("SELECT calendar_plan FROM pomodoro_sessions WHERE id=?")
    .get(sessionId) as { calendar_plan: string | null } | undefined;
  if (!session || session.calendar_plan === null) return false;
  if (!db.inTransaction) throw new Error("番茄钟显示计划需要原事务");
  const plan = localPomodoroCalendarPlan(session.calendar_plan);
  if (plan === null) return false;
  const mappings = db
    .prepare("SELECT calendar_event_id FROM pomodoro_calendar_mapping WHERE pomodoro_session_id=?")
    .safeIntegers(true)
    .pluck()
    .all(sessionId) as bigint[];
  const owned = new Set(mappings.map(String));
  for (const span of plan)
    if (!owned.has(String(span.eventId))) throw new Error("显示片段不属于当前番茄钟会话");
  const active = new Map(plan.map(span => [String(span.eventId), span]));
  const columns = (
    db.prepare("PRAGMA table_info(calendar_event_records)").all() as { name: string }[]
  ).map(column => column.name);
  if (!columns.length) throw new Error("番茄钟历史存储缺失");
  const names = columns.map(name => `"${name.replaceAll('"', '""')}"`).join(",");
  const install = db.prepare(
    `INSERT OR IGNORE INTO calendar_event(${names}) SELECT ${names} FROM calendar_event_records WHERE id=?`
  );
  withReplicaInstallScope(
    db,
    () => {
      for (const eventId of mappings) {
        if (!db.prepare("SELECT 1 FROM calendar_event_records WHERE id=?").get(eventId))
          throw new Error("番茄钟历史日程缺失，原材料保留");
        const span = active.get(String(eventId));
        if (!span) db.prepare("DELETE FROM calendar_event WHERE id=?").run(eventId);
        else {
          install.run(eventId);
          db.prepare(`UPDATE calendar_event SET start_date=?,end_date=?,start_time=?,end_time=?,all_day=0,start_utc_ms=NULL,end_utc_ms=NULL,start_time_zone=NULL,end_time_zone=NULL
          WHERE id=? AND (start_date IS NOT ? OR end_date IS NOT ? OR start_time IS NOT ? OR end_time IS NOT ? OR all_day IS NOT 0 OR start_utc_ms IS NOT NULL OR end_utc_ms IS NOT NULL OR start_time_zone IS NOT NULL OR end_time_zone IS NOT NULL)`).run(
            span.startDate,
            span.endDate,
            span.startTime,
            span.endTime,
            eventId,
            span.startDate,
            span.endDate,
            span.startTime,
            span.endTime
          );
        }
      }
    },
    { required: true }
  );
  return true;
}
