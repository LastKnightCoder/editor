import type Database from "better-sqlite3";
import { occurrenceRecordReplicaCodec } from "@tau/collaboration/replication";
import { readTaskRecurrenceRule, type TaskRecurrenceRule } from "@tau/shared/task-assistant";
import { localDate } from "../task-assistant/common";

export type TaskPreparationRow = Record<string, string | bigint | null>;
export class TaskPreparationIssue extends Error {}
export function refuseTaskPreparation(message: string): never {
  throw new TaskPreparationIssue(message);
}
export function readPreparationNumber(value: unknown): number {
  if (typeof value !== "bigint" || !Number.isSafeInteger(Number(value)))
    return refuseTaskPreparation("数值超过业务可解释范围，原资料保留");
  return Number(value);
}
export function readPreparationDay(value: unknown): string {
  if (typeof value === "bigint") {
    const time = readPreparationNumber(value);
    if (!Number.isFinite(new Date(time).getTime()))
      return refuseTaskPreparation("日期超出范围，原资料保留");
    return readPreparationDay(localDate(time));
  }
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  )
    return refuseTaskPreparation("发生日期无效，原资料保留");
  return value;
}
export function readPreparationRule(value: unknown): TaskRecurrenceRule | null {
  try {
    return readTaskRecurrenceRule(value);
  } catch {
    return refuseTaskPreparation("周期规则无法解释，原资料保留");
  }
}
export function readPreparationJson(value: unknown): unknown {
  if (typeof value !== "string") return refuseTaskPreparation("周期 JSON 无效，原资料保留");
  try {
    return JSON.parse(value);
  } catch {
    return refuseTaskPreparation("周期 JSON 无效，原资料保留");
  }
}
export function readPreparationState(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return refuseTaskPreparation("周期发生状态无效，原资料保留");
  try {
    occurrenceRecordReplicaCodec.normalizeSql?.([{ kind: "text", value }]);
  } catch {
    return refuseTaskPreparation("周期发生状态无效，原资料保留");
  }
  const result = readPreparationJson(value) as Record<string, unknown>;
  if (result.scheduledAt != null) {
    const scheduled = result.scheduledAt;
    if (typeof scheduled !== "string") return refuseTaskPreparation("改期状态无效，原资料保留");
    if (scheduled.length === 10) readPreparationDay(scheduled);
    else if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
        scheduled
      ) ||
      !Number.isFinite(Date.parse(scheduled))
    )
      return refuseTaskPreparation("改期状态无效，原资料保留");
    else readPreparationDay(scheduled.slice(0, 10));
  }
  return result;
}
export function readPreparationRows(
  db: Database.Database,
  sql: string,
  values: readonly (bigint | string | null)[]
): TaskPreparationRow[] {
  const rows = db
    .prepare(`${sql} LIMIT 4097`)
    .safeIntegers(true)
    .all(...values) as TaskPreparationRow[];
  if (rows.length > 4096)
    refuseTaskPreparation("单个周期资料超过本批预算，需要流式整理，原资料保留");
  return rows;
}
