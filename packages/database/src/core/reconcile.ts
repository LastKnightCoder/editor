import type { ColumnDef, DatabaseData, RowData } from "../types";
import { revertImportedOptions } from "../plugins/SelectPlugin/textOptions";

/** 队列重基后的实际提交必须与拒绝回滚使用同一份数据。 */
export class DatabaseSaveError extends Error {
  constructor(
    cause: unknown,
    readonly before: DatabaseData,
    readonly submitted: DatabaseData
  ) {
    super(cause instanceof Error ? cause.message : "Database save failed", { cause });
    this.name = "DatabaseSaveError";
  }
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function mergeItems<T extends { id: string }>(base: T[], current: T[], incoming: T[]): T[] {
  const original = new Map(base.map(item => [item.id, item]));
  const remote = new Map(incoming.map(item => [item.id, item]));
  const local = new Set(current.map(item => item.id));
  const merged = current.flatMap(item => {
    const before = original.get(item.id);
    const after = remote.get(item.id);
    if (!after) return before && equal(before, item) ? [] : [item];
    const next = { ...item };
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
      const field = key as keyof T;
      if (key === "id" || equal(before?.[field], after[field])) continue;
      if (!equal(item[field], before?.[field])) continue;
      if (Object.hasOwn(after, field)) next[field] = after[field];
      else delete next[field];
    }
    return [equal(next, item) ? item : next];
  });
  for (const item of incoming) if (!local.has(item.id) && !original.has(item.id)) merged.push(item);
  return merged.length === current.length && merged.every((item, index) => item === current[index])
    ? current
    : merged;
}

/** 只接收相对确认基线的远端变化；读取期间的新本地修改留在原位。 */
export function reconcileDataset(
  base: DatabaseData,
  current: DatabaseData,
  incoming: DatabaseData
): DatabaseData {
  return {
    columns: mergeItems<ColumnDef>(base.columns, current.columns, incoming.columns),
    rows: mergeItems<RowData>(base.rows, current.rows, incoming.rows),
  };
}

/** 回退被宿主拒绝的差量，保留后续独立编辑，并移除从未创建成功的实体。 */
export function revertRejectedData(
  submitted: DatabaseData,
  current: DatabaseData,
  before: DatabaseData
): DatabaseData {
  const merged = reconcileDataset(submitted, current, before);
  const oldRows = new Set(before.rows.map(row => row.id));
  const rejectedRows = new Set(
    submitted.rows.filter(row => !oldRows.has(row.id)).map(row => row.id)
  );
  const oldColumns = new Set(before.columns.map(column => column.id));
  const rejectedColumns = new Set(
    submitted.columns.filter(column => !oldColumns.has(column.id)).map(column => column.id)
  );
  const rows = merged.rows
    .filter(row => !rejectedRows.has(row.id))
    .map(row => {
      const next = { ...row };
      for (const id of rejectedColumns) delete next[id];
      return next;
    });
  const previous = new Map(before.columns.map(column => [column.id, column]));
  const failed = new Map(submitted.columns.map(column => [column.id, column]));
  const local = new Map(current.columns.map(column => [column.id, column]));
  const columns = merged.columns
    .filter(column => !rejectedColumns.has(column.id))
    .map(column => {
      if (column.type !== "select" && column.type !== "multiSelect") return column;
      const old = previous.get(column.id);
      const rejected = failed.get(column.id);
      if (!old || !rejected || equal(old.config, rejected.config)) return column;
      const usedIds = new Set<string>();
      for (const row of rows) {
        const value = row[column.id];
        if (typeof value === "string") usedIds.add(value);
        else if (Array.isArray(value))
          for (const id of value) if (typeof id === "string") usedIds.add(id);
      }
      const config = revertImportedOptions(
        local.get(column.id)?.config,
        old.config,
        rejected.config,
        usedIds
      );
      return equal(config, column.config) ? column : { ...column, config };
    });
  return { columns, rows };
}
