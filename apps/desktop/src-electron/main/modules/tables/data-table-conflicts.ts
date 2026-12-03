import { isDeepStrictEqual } from "node:util";
import type { ApplyDataTableChanges, DataTable, UpdateDataTable } from "@/types";

const conflict = () => {
  throw new Error("DATA_TABLE_CONFLICT: 数据已被其他操作修改，请刷新后重试，当前修改尚未保存");
};

function comparableColumns(columns: DataTable["columns"]) {
  return columns.map(column => {
    if (column.type !== "relation") return column;
    const config = { ...(column.config as Record<string, unknown> | undefined) };
    delete config.reverseColumnId;
    delete config.reverseTitle;
    return { ...column, config };
  });
}

const equal = (a: unknown, b: unknown) =>
  isDeepStrictEqual(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)));

const hasRelations = (columns: DataTable["columns"]) =>
  columns.some(column => column.type === "relation");

export function assertTableReplacement(table: DataTable, input: UpdateDataTable) {
  if (!input.expected) {
    if (hasRelations(table.columns) || hasRelations(input.columns ?? [])) conflict();
    return;
  }
  if (
    !equal(comparableColumns(table.columns), comparableColumns(input.expected.columns)) ||
    !equal(table.rows, input.expected.rows)
  )
    conflict();
}

export function assertTableChanges(table: DataTable, input: ApplyDataTableChanges) {
  const columns = input.columns ?? table.columns;
  if (input.expectedColumns) {
    if (!equal(comparableColumns(table.columns), comparableColumns(input.expectedColumns)))
      conflict();
  } else if (input.columns && (hasRelations(table.columns) || hasRelations(columns))) conflict();
  const expected = new Map(input.rows.expected?.map(row => [row.id, row]));
  const rows = new Map(table.rows.map(row => [row.id, row]));
  for (const patch of input.rows.upsert) {
    const row = rows.get(patch.id);
    if (!row) {
      if (expected.has(patch.id)) conflict();
      continue;
    }
    if (input.rows.inserted?.includes(patch.id)) continue;
    const original = expected.get(row.id);
    for (const field of Object.keys(patch)) {
      if (field === "id" || equal(row[field], patch[field])) continue;
      const relational = [...table.columns, ...columns].some(
        column => column.id === field && column.type === "relation"
      );
      if (original && Object.hasOwn(original, field)) {
        if (!equal(row[field], original[field])) conflict();
      } else if (relational) conflict();
    }
  }
  for (const id of input.rows.remove) {
    const original = expected.get(id);
    if (original && !equal(rows.get(id), original)) conflict();
  }
}

/** 反向列身份由写路径维护，不让尚未收到确认的下一次编辑清掉它。 */
export function retainReverseColumns(
  previous: DataTable["columns"],
  columns: DataTable["columns"]
): DataTable["columns"] {
  return columns.map(column => {
    if (column.type !== "relation") return column;
    const old = previous.find(item => item.id === column.id && item.type === "relation");
    if (!old) return column;
    const before = old.config as { targetTableId?: number; reverseColumnId?: string };
    const config = column.config as { targetTableId?: number; reverseTitle?: string };
    if (before?.targetTableId !== config?.targetTableId)
      throw new Error("已有的关联列不能更换目标数据库");
    if (!before?.reverseColumnId) return column;
    const next = { ...config, reverseColumnId: before.reverseColumnId };
    delete next.reverseTitle;
    return { ...column, config: next };
  });
}
