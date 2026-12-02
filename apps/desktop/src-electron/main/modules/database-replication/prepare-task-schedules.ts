import type Database from "better-sqlite3";
import { dateTime } from "../task-assistant/common";
import {
  readPreparationDay as day,
  readPreparationRows,
  refuseTaskPreparation as refuse,
  type TaskPreparationRow as Row,
} from "./task-preparation-values";

const address = (value: unknown): bigint => {
  if (typeof value !== "bigint") return refuse("旧日程地址不是整数，原资料保留");
  return value;
};
export interface TaskSchedulePreparation {
  readonly mappings: readonly Row[];
  readonly mappingUpdates: readonly { id: bigint; date: bigint }[];
  readonly scheduleUpdates: readonly { event: bigint; series: string }[];
}

/** 自动标记保留映射来源，手动安排保留显式系列；显示日期不能反推原发生日期。 */
export function planLegacyTaskSchedules(
  db: Database.Database,
  owner: bigint,
  schedules: readonly Row[],
  aliases: ReadonlyMap<string, string>,
  seriesAt: (date: string) => string
): TaskSchedulePreparation {
  const read = (sql: string, ...values: (bigint | string | null)[]) =>
    readPreparationRows(db, sql, values);
  const mappings = read("SELECT * FROM todo_calendar_mapping WHERE todo_item_id=?", owner);
  const recurring = mappings.filter(
    row => row.sync_type === "recurring" || row.recurrence_date !== null
  );
  const ids = new Set([...schedules, ...recurring].map(row => address(row.calendar_event_id)));
  if (ids.size > 4096) refuse("单个周期关联的日程超过本批预算，原资料保留");
  if (!ids.size) return { mappings, mappingUpdates: [], scheduleUpdates: [] };
  const placeholders = [...ids].map(() => "?").join(",") || "NULL";
  const events = new Map(
    read(`SELECT id,todo_item_id FROM calendar_event WHERE id IN(${placeholders})`, ...ids).map(
      row => [address(row.id), row]
    )
  );
  const allMappings = new Map<bigint, Row[]>();
  for (const row of read(
    `SELECT * FROM todo_calendar_mapping WHERE calendar_event_id IN(${placeholders})`,
    ...ids
  )) {
    const id = address(row.calendar_event_id),
      rows = allMappings.get(id) ?? [];
    rows.push(row);
    allMappings.set(id, rows);
  }
  if (
    read(
      `SELECT calendar_event_id FROM doc_task_calendar_link WHERE calendar_event_id IN(${placeholders})`,
      ...ids
    ).length
  )
    refuse("日程同时存在正文和独立待办来源，原资料保留");
  for (const id of ids) {
    const event = events.get(id);
    if (!event) refuse("旧周期日程已经不存在，映射原件保留");
    const owners = new Set((allMappings.get(id) ?? []).map(row => address(row.todo_item_id)));
    if (event.todo_item_id !== null) owners.add(address(event.todo_item_id));
    if (owners.size !== 1 || !owners.has(owner)) refuse("日程发生记录的拥有者不唯一，原资料保留");
  }
  const originalByEvent = new Map<bigint, { series: string; date: string }>();
  const eventByDay = new Map<string, bigint>();
  const mappingUpdates: { id: bigint; date: bigint }[] = [],
    scheduleUpdates: { event: bigint; series: string }[] = [];
  for (const row of recurring) {
    const event = address(row.calendar_event_id);
    if (row.sync_type !== "recurring" || row.recurrence_date === null)
      refuse("旧周期映射缺少明确的原发生日期，原资料保留");
    if (typeof row.recurrence_date !== "bigint")
      refuse("旧周期映射的原日期不是毫秒整数，原资料保留");
    if ((allMappings.get(event)?.length ?? 0) !== 1) refuse("同一日程存在多份来源映射，原资料保留");
    const original = day(row.recurrence_date),
      series = seriesAt(original);
    const other = eventByDay.get(original);
    if (other !== undefined && other !== event)
      refuse("同一原发生日期存在多份自动标记，原资料保留");
    eventByDay.set(original, event);
    originalByEvent.set(event, { series, date: original });
    const normalized = BigInt(dateTime(original));
    if (row.recurrence_date !== normalized)
      mappingUpdates.push({ id: address(row.id), date: normalized });
  }
  for (const row of schedules) {
    const event = address(row.calendar_event_id),
      original = day(row.occurrence_date);
    if (typeof row.series_id !== "string") refuse("手动安排的周期系列无效，原资料保留");
    const series = aliases.get(row.series_id) ?? row.series_id;
    if (seriesAt(original) !== series) refuse("日程发生记录没有可证明的原规则归属，原资料保留");
    const mapping = originalByEvent.get(event),
      all = allMappings.get(event) ?? [];
    if (all.length && (!mapping || mapping.date !== original || mapping.series !== series))
      refuse("日程的手动发生身份与自动映射矛盾，原资料保留");
    if (row.series_id !== series) scheduleUpdates.push({ event, series });
  }
  return { mappings, mappingUpdates, scheduleUpdates };
}
