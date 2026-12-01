import type { RelationColumnConfig } from "@tau/shared/database-types";
import type { ColumnDef, RowData } from "../types";

const idsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === "string" && id !== ""))]
    : [];
const configOf = (column: ColumnDef) => column.config as RelationColumnConfig;

/** 从固定的源快照计算差量，避免自关联遍历读到本轮刚写出的反向值。 */
export function applyRelationDelta(
  before: readonly RowData[],
  source: readonly RowData[],
  column: ColumnDef,
  reverse: ColumnDef,
  target: RowData[],
  enforceLimit = true
): RowData[] {
  const previous = new Map(before.map(row => [row.id, row]));
  const additions = new Map<string, Set<string>>();
  const removals = new Map<string, Set<string>>();
  const record = (map: Map<string, Set<string>>, targetId: string, id: string) => {
    const ids = map.get(targetId) ?? new Set<string>();
    ids.add(id);
    map.set(targetId, ids);
  };
  for (const row of source) {
    const old = idsOf(previous.get(row.id)?.[column.id]);
    const next = idsOf(row[column.id]);
    for (const id of next) if (!old.includes(id)) record(additions, id, row.id);
    for (const id of old) if (!next.includes(id)) record(removals, id, row.id);
  }
  let changed = false;
  const rows = target.map(row => {
    if (!additions.has(row.id) && !removals.has(row.id)) return row;
    const current = idsOf(row[reverse.id]);
    const next = current.filter(id => !removals.get(row.id)?.has(id));
    for (const id of additions.get(row.id) ?? []) if (!next.includes(id)) next.push(id);
    if (enforceLimit && configOf(reverse)?.limit === "one" && next.length > 1)
      throw new Error("RELATION_LIMIT: 目标关联字段只允许关联一行，请先移除已有的关联");
    if (JSON.stringify(next) === JSON.stringify(current)) return row;
    changed = true;
    return { ...row, [reverse.id]: next };
  });
  return changed ? rows : target;
}

export function syncSelfRelationRows(
  before: readonly RowData[],
  rows: RowData[],
  columns: readonly ColumnDef[],
  selfId: number | undefined,
  enforceLimit = false
): RowData[] {
  if (selfId === undefined) return rows;
  const relations = columns.filter(
    column => column.type === "relation" && configOf(column)?.targetTableId === selfId
  );
  if (!relations.length) return rows;
  const valid = new Set(rows.map(row => row.id));
  let normalized = rows;
  for (const column of relations) {
    let changed = false;
    const nextRows = normalized.map(row => {
      if (row[column.id] == null) return row;
      const ids = idsOf(row[column.id]).filter(id => valid.has(id));
      const next = configOf(column).limit === "one" ? ids.slice(0, 1) : ids;
      if (JSON.stringify(next) === JSON.stringify(row[column.id])) return row;
      changed = true;
      return { ...row, [column.id]: next };
    });
    if (changed) normalized = nextRows;
  }
  let result = normalized;
  for (const column of relations) {
    const reverse = relations.find(item => item.id === configOf(column).reverseColumnId);
    if (reverse && configOf(reverse).reverseColumnId === column.id)
      result = applyRelationDelta(before, normalized, column, reverse, result, enforceLimit);
  }
  return result;
}
