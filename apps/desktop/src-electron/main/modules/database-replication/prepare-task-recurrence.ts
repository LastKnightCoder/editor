import type Database from "better-sqlite3";
import { canonicalJson } from "@tau/db-schema/replication";
import { dateTime, localDate } from "../task-assistant/common";
import { RecoveryRowStore, type RecoveryRowReference } from "./recovery-rows";
import { taskRecurrenceRuleColumns, taskRecurrenceRuleValues } from "./task-recurrence-projection";
import { planLegacyTaskSchedules } from "./prepare-task-schedules";
import {
  TaskPreparationIssue as PreparationIssue,
  refuseTaskPreparation as refuse,
  readPreparationDay as day,
  readPreparationJson as json,
  readPreparationNumber as number,
  readPreparationRule as rule,
  readPreparationRows,
  readPreparationState as state,
  type TaskPreparationRow as Row,
} from "./task-preparation-values";

export interface RecurrencePreparationOptions {
  readonly source: string;
  readonly after?: bigint;
  readonly limit?: number;
  readonly today?: string;
}
export interface RecurrencePreparationBatch {
  readonly after: bigint | undefined;
  readonly hasMore: boolean;
  readonly prepared: readonly bigint[];
  readonly recovered: readonly string[];
  readonly unresolved: readonly { todo: bigint; reason: string }[];
}

/** 首次复制前逐拥有者整理；游标只表示扫描进度，不表示全部资料已获准发布。 */
export function prepareLegacyRecurrences(
  db: Database.Database,
  options: RecurrencePreparationOptions
): RecurrencePreparationBatch {
  if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    throw new Error("已有复制会话需显式迁移，不能重新准备基线");
  const limit = options.limit ?? 16;
  if (!Number.isInteger(limit) || limit < 1 || limit > 64) throw new Error("周期准备分页预算无效");
  const today = day(options.today ?? localDate(Date.now()));
  const archive = new RecoveryRowStore(
    db,
    options.source,
    new Set([
      "todo_recurrence",
      "todo_recurrence_completion",
      "todo_recurrence_history",
      "todo_occurrence_override",
      "todo_schedule_occurrence",
      "todo_calendar_mapping",
    ])
  );
  const owners = db
    .prepare(
      `SELECT todo_item_id FROM (
        SELECT todo_item_id FROM todo_recurrence UNION
        SELECT todo_item_id FROM todo_recurrence_history UNION
        SELECT todo_item_id FROM todo_occurrence_override UNION
        SELECT todo_item_id FROM todo_calendar_mapping WHERE sync_type='recurring' OR recurrence_date IS NOT NULL
      ) WHERE (? IS NULL OR todo_item_id>?) ORDER BY todo_item_id LIMIT ?`
    )
    .safeIntegers(true)
    .pluck()
    .all(options.after ?? null, options.after ?? null, limit + 1) as bigint[];
  if (owners.some(id => typeof id !== "bigint"))
    throw new Error("旧周期拥有者地址不是整数，当前页原资料保留");
  const prepared: bigint[] = [],
    recovered: string[] = [],
    unresolved: { todo: bigint; reason: string }[] = [];
  for (const id of owners.slice(0, limit)) {
    try {
      const records = db
        .transaction(() => {
          if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
            throw new Error("准备期间复制会话已启用，未改动该拥有者");
          const read = (sql: string, ...values: (bigint | string | null)[]): Row[] => {
            return readPreparationRows(db, sql, values);
          };
          const legacy = read("SELECT * FROM todo_recurrence WHERE todo_item_id=?", id),
            history = read(
              "SELECT * FROM todo_recurrence_history WHERE todo_item_id=? ORDER BY effective_date",
              id
            ),
            overrides = read("SELECT * FROM todo_occurrence_override WHERE todo_item_id=?", id),
            item = db
              .prepare("SELECT create_time FROM todo_item WHERE id=?")
              .safeIntegers(true)
              .get(id) as { create_time: bigint } | undefined;
          if (legacy.length > 1) refuse("同一待办存在多份旧规则，原资料保留");
          const current = legacy[0],
            completions = current
              ? read("SELECT * FROM todo_recurrence_completion WHERE recurrence_id=?", current.id)
              : [];
          const aliases = new Map<string, string>();
          if (current)
            aliases.set(
              `native:${current.id}:${current.create_time}`,
              `recurrence:${current.id}:${current.create_time}`
            );
          const series = new Set([
            ...history.map(row => String(row.series_id)),
            ...aliases.keys(),
            ...aliases.values(),
          ]);
          if (series.size > 512) refuse("周期分段过多，需要流式整理，原资料保留");
          const schedules = read(
            `SELECT s.* FROM todo_schedule_occurrence s LEFT JOIN calendar_event e ON e.id=s.calendar_event_id
           WHERE e.todo_item_id=? OR EXISTS(SELECT 1 FROM todo_calendar_mapping m WHERE m.calendar_event_id=s.calendar_event_id AND m.todo_item_id=?)
             OR s.series_id IN (${[...series].map(() => "?").join(",") || "NULL"})`,
            id,
            id,
            ...series
          );
          const saved: string[] = [];
          let mappingRows: readonly Row[] = [];
          const save = (ref: RecoveryRowReference, reason: string) => {
            const record = archive.capture(ref, reason, `todo:${id}`);
            saved.push(record.id);
          };
          const preserve = (reason: string) => {
            for (const row of legacy) save({ table: "todo_recurrence", key: [row.id] }, reason);
            for (const row of completions)
              save({ table: "todo_recurrence_completion", key: [row.id] }, reason);
            for (const row of history)
              save({ table: "todo_recurrence_history", key: [row.series_id] }, reason);
            for (const row of overrides)
              save(
                {
                  table: "todo_occurrence_override",
                  key: [row.todo_item_id, row.todo_created_at, row.series_id, row.occurrence_date],
                },
                reason
              );
            for (const row of schedules)
              save({ table: "todo_schedule_occurrence", key: [row.calendar_event_id] }, reason);
            for (const row of mappingRows)
              save({ table: "todo_calendar_mapping", key: [row.id] }, reason);
          };
          if (!item) {
            if (
              schedules.length ||
              db.prepare("SELECT 1 FROM calendar_event WHERE todo_item_id=? LIMIT 1").get(id) ||
              db
                .prepare("SELECT 1 FROM todo_calendar_mapping WHERE todo_item_id=? LIMIT 1")
                .get(id) ||
              [...series].some(value =>
                db
                  .prepare("SELECT 1 FROM doc_task_calendar_link WHERE series_id=? LIMIT 1")
                  .get(value)
              )
            )
              refuse("孤立周期仍有日程引用，需要保留关联资料后再转换");
            preserve("recurrence-missing-owner");
            for (const row of completions)
              db.prepare("DELETE FROM todo_recurrence_completion WHERE id=?").run(row.id);
            db.prepare("DELETE FROM todo_occurrence_override WHERE todo_item_id=?").run(id);
            db.prepare("DELETE FROM todo_recurrence_history WHERE todo_item_id=?").run(id);
            db.prepare("DELETE FROM todo_recurrence WHERE todo_item_id=?").run(id);
            return saved;
          }
          if ([...history, ...overrides].some(row => row.todo_created_at !== item.create_time))
            refuse("周期历史属于另一个待办生命期，原资料保留");
          const segments = history.map(row => ({
            row,
            series: aliases.get(String(row.series_id)) ?? String(row.series_id),
            effective: day(row.effective_date),
            rule: row.rule_json === null ? null : rule(json(row.rule_json)),
          }));
          let values: readonly (string | bigint | null)[] | undefined;
          if (current) {
            if (current.exclude_holidays !== 0n && current.exclude_holidays !== 1n)
              refuse("旧规则节假日标记无效，原资料保留");
            const parsed = rule({
              type: current.type,
              interval: number(current.interval),
              startDate: day(current.start_date),
              endDate: current.end_date === null ? null : day(current.end_date),
              weekdays: current.weekdays === null ? undefined : json(current.weekdays),
              monthDay: current.month_day === null ? undefined : number(current.month_day),
              yearMonth: current.year_month === null ? undefined : number(current.year_month),
              yearDay: current.year_day === null ? undefined : number(current.year_day),
              excludeHolidays: current.exclude_holidays === 1n,
              maxOccurrences:
                current.max_occurrences === null ? null : number(current.max_occurrences),
            });
            if (!parsed) refuse("旧规则为空，原资料保留");
            const expectedValues = taskRecurrenceRuleValues(parsed);
            values = expectedValues;
            if (!segments.length)
              segments.push({
                row: {
                  series_id: `recurrence:${current.id}:${current.create_time}`,
                  effective_date: parsed.startDate,
                  todo_item_id: id,
                  todo_created_at: item.create_time,
                  rule_json: JSON.stringify(parsed),
                  create_time: current.create_time,
                  rule_create_time: current.create_time,
                  rule_update_time: current.update_time,
                },
                series: `recurrence:${current.id}:${current.create_time}`,
                effective: parsed.startDate,
                rule: parsed,
              });
            const active = segments.findLast(segment => segment.effective <= today),
              selected = active?.rule
                ? active
                : segments.find(segment => segment.effective > today && segment.rule);
            if (
              !selected?.rule ||
              taskRecurrenceRuleValues(selected.rule).some(
                (value, index) => value !== expectedValues[index]
              ) ||
              (selected.row.rule_create_time != null &&
                selected.row.rule_create_time !== current.create_time) ||
              (selected.row.rule_update_time != null &&
                selected.row.rule_update_time !== current.update_time)
            )
              refuse("旧当前规则与历史相互矛盾，原资料保留");
            selected.row = {
              ...selected.row,
              rule_create_time: current.create_time,
              rule_update_time: current.update_time,
            };
          }
          for (const segment of segments) {
            const occupied = db
              .prepare("SELECT todo_item_id FROM todo_recurrence_history WHERE series_id=?")
              .safeIntegers(true)
              .get(segment.series) as { todo_item_id: bigint } | undefined;
            if (occupied && occupied.todo_item_id !== id)
              refuse("周期标识已被其他待办使用，原资料保留");
          }
          for (const alias of aliases.keys())
            if (
              db
                .prepare("SELECT 1 FROM doc_task_calendar_link WHERE series_id=? LIMIT 1")
                .get(alias)
            )
              refuse("旧周期别名还有正文日程引用，需要证明归属后再转换");
          const seriesAt = (date: string) => {
            const segment = segments.findLast(value => value.effective <= date);
            if (!segment?.rule) refuse("发生状态没有可证明的原规则归属，原资料保留");
            return segment.series;
          };
          const schedulePlan = planLegacyTaskSchedules(db, id, schedules, aliases, seriesAt);
          mappingRows = schedulePlan.mappings;
          const desired = new Map<
            string,
            { series: string; date: string; state: Record<string, unknown>; updated: bigint }
          >();
          const at = (series: string, date: string) => {
            if (seriesAt(date) !== series) refuse("发生状态没有可证明的原规则归属，原资料保留");
          };
          const put = (
            series: string,
            date: string,
            input: Record<string, unknown>,
            time: bigint
          ) => {
            at(series, date);
            const key = canonicalJson([series, date]),
              old = desired.get(key);
            for (const [name, value] of Object.entries(input))
              if (
                old &&
                Object.hasOwn(old.state, name) &&
                canonicalJson(old.state[name]) !== canonicalJson(value)
              )
                refuse("旧完成行、例外或别名包含矛盾状态，原资料保留");
            const merged = state(JSON.stringify({ ...old?.state, ...input }));
            desired.set(key, {
              series,
              date,
              state: merged,
              updated: old && old.updated > time ? old.updated : time,
            });
          };
          for (const row of overrides)
            put(
              aliases.get(String(row.series_id)) ?? String(row.series_id),
              day(row.occurrence_date),
              state(row.state_json),
              row.update_time as bigint
            );
          const dates = new Set<string>();
          for (const row of completions) {
            const date = day(row.scheduled_date),
              segment = segments.findLast(value => value.effective <= date);
            if (dates.has(date)) refuse("同一原发生日期有多份完成记录，原资料保留");
            dates.add(date);
            if (row.skipped !== 0n && row.skipped !== 1n) refuse("旧跳过标记无效，原资料保留");
            const input = {
              completedAt: row.completed_at === null ? null : number(row.completed_at),
              skipped: row.skipped === 1n,
              completionCreatedAt: number(row.create_time),
            };
            state(JSON.stringify(input));
            put(segment?.series ?? "", date, input, row.create_time as bigint);
          }
          const needsWrite =
            segments.some(segment => {
              const old = history.find(row => row.effective_date === segment.effective);
              return (
                !old ||
                old.series_id !== segment.series ||
                old.rule_create_time !== segment.row.rule_create_time ||
                old.rule_update_time !== segment.row.rule_update_time
              );
            }) ||
            [...desired.values()].some(value => {
              const old = overrides.find(
                row => row.series_id === value.series && row.occurrence_date === value.date
              );
              return !old || canonicalJson(json(old.state_json)) !== canonicalJson(value.state);
            }) ||
            overrides.length !== desired.size ||
            schedulePlan.mappingUpdates.length > 0 ||
            schedulePlan.scheduleUpdates.length > 0 ||
            (current &&
              values &&
              taskRecurrenceRuleColumns.some((name, index) => values[index] !== current[name])) ||
            completions.some(
              row =>
                row.scheduled_date !== BigInt(dateTime(day(row.scheduled_date))) ||
                (row.completed_at === null && row.skipped === 0n)
            );
          if (!needsWrite) return saved;
          preserve("recurrence-initial-normalization");
          db.prepare("DELETE FROM todo_occurrence_override WHERE todo_item_id=?").run(id);
          for (const segment of segments) {
            const row = segment.row;
            if (history.some(old => old.effective_date === segment.effective))
              db.prepare(
                "UPDATE todo_recurrence_history SET series_id=?,rule_create_time=?,rule_update_time=? WHERE todo_item_id=? AND todo_created_at=? AND effective_date=?"
              ).run(
                segment.series,
                row.rule_create_time,
                row.rule_update_time,
                id,
                item.create_time,
                segment.effective
              );
            else
              db.prepare(
                "INSERT INTO todo_recurrence_history(series_id,todo_item_id,todo_created_at,effective_date,rule_json,create_time,rule_create_time,rule_update_time)VALUES(?,?,?,?,?,?,?,?)"
              ).run(
                segment.series,
                id,
                item.create_time,
                segment.effective,
                row.rule_json,
                row.create_time,
                row.rule_create_time,
                row.rule_update_time
              );
          }
          for (const value of desired.values())
            db.prepare("INSERT INTO todo_occurrence_override VALUES(?,?,?,?,?,?)").run(
              id,
              item.create_time,
              value.series,
              value.date,
              canonicalJson(value.state),
              value.updated
            );
          for (const update of schedulePlan.scheduleUpdates)
            db.prepare(
              "UPDATE todo_schedule_occurrence SET series_id=? WHERE calendar_event_id=?"
            ).run(update.series, update.event);
          for (const update of schedulePlan.mappingUpdates)
            db.prepare("UPDATE todo_calendar_mapping SET recurrence_date=? WHERE id=?").run(
              update.date,
              update.id
            );
          if (current && values)
            db.prepare(
              `UPDATE todo_recurrence SET ${taskRecurrenceRuleColumns.map(name => `${name}=?`).join(",")} WHERE id=?`
            ).run(...values, current.id);
          for (const row of completions)
            if (row.completed_at === null && row.skipped === 0n)
              db.prepare("DELETE FROM todo_recurrence_completion WHERE id=?").run(row.id);
            else if (row.scheduled_date !== BigInt(dateTime(day(row.scheduled_date))))
              db.prepare("UPDATE todo_recurrence_completion SET scheduled_date=? WHERE id=?").run(
                BigInt(dateTime(day(row.scheduled_date))),
                row.id
              );
          return saved;
        })
        .immediate();
      prepared.push(id);
      recovered.push(...records);
    } catch (error) {
      if (!(error instanceof PreparationIssue)) throw error;
      unresolved.push({ todo: id, reason: error.message });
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
