import type { ColumnDef, DatabaseData, RowData } from "../types";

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
