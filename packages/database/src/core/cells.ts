import type PluginManager from "../PluginManager";
import type { CellValue, ColumnDef, RowData } from "../types";
import {
  RELATION_TYPE,
  isDerivedFieldType,
  primaryColumnOf,
  relationConfigOf,
  type RelatedTables,
} from "./relations";
import { splitNames } from "./textValues";

/** 来自剪贴板或文件的一格：文本，或表格文件里已带类型的数字、布尔与日期 */
export type RawCell = string | number | boolean | null | { date: number };

export type ConvertResult =
  | { kind: "value"; value: CellValue }
  /** 空格：调用方决定写空还是保留原值 */
  | { kind: "empty" }
  /** 有内容但转不成这一列的值 */
  | { kind: "invalid" }
  /** 这一列不接受写入（公式、引用或不支持文本的字段） */
  | { kind: "skip" };

export interface ConvertContext {
  plugins: PluginManager;
  related: RelatedTables;
  /** 本表的列与行：自关联时按本表标题匹配 */
  self: { columns: readonly ColumnDef[]; rows: readonly RowData[] };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** 带类型的格子在需要按文本解析时的写法：日期为本地 YYYY-MM-DD[ HH:mm] */
export function rawToText(raw: RawCell): string {
  if (raw === null) return "";
  if (typeof raw === "object") {
    const date = new Date(raw.date);
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return date.getHours() || date.getMinutes()
      ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
      : day;
  }
  if (typeof raw === "boolean") return raw ? "TRUE" : "FALSE";
  return String(raw).trim();
}

/** 目标表的「标题 → 行 id」：同名取第一行 */
function titleIndex(column: ColumnDef, ctx: ConvertContext): Map<string, string> | null {
  const targetId = relationConfigOf(column).targetTableId;
  if (typeof targetId !== "number") return null;
  const table =
    targetId === ctx.related.selfId
      ? { columns: ctx.self.columns, rows: ctx.self.rows }
      : ctx.related.tables.get(targetId);
  if (!table) return null;
  const primary = primaryColumnOf(table.columns);
  if (!primary) return null;
  const index = new Map<string, string>();
  for (const row of table.rows) {
    const title = ctx.plugins.getCellText(row[primary.id], primary).trim();
    if (title && !index.has(title)) index.set(title, row.id);
  }
  return index;
}

/**
 * 为一列建立转换函数：关联按目标行标题匹配（匹配不到的名字不新建行），
 * 其余字段走字段 model 的 fromText；表格文件里带类型的数字、日期、布尔先按类型直取。
 */
export function createCellConverter(
  column: ColumnDef,
  ctx: ConvertContext
): (raw: RawCell) => ConvertResult {
  if (isDerivedFieldType(column.type)) return () => ({ kind: "skip" });
  const isEmpty = (raw: RawCell) => raw === null || (typeof raw === "string" && !raw.trim());
  if (column.type === RELATION_TYPE) {
    const titles = titleIndex(column, ctx);
    const single = relationConfigOf(column).limit === "one";
    return raw => {
      if (isEmpty(raw)) return { kind: "empty" };
      if (!titles) return { kind: "invalid" };
      const names = splitNames(rawToText(raw));
      const ids = names.map(name => titles.get(name));
      if (!ids.length || ids.some(id => !id)) return { kind: "invalid" };
      const unique = [...new Set(ids as string[])];
      return { kind: "value", value: single ? unique.slice(0, 1) : unique };
    };
  }
  const model = ctx.plugins.getModel(column.type);
  if (!model?.fromText) return () => ({ kind: "skip" });
  const fromText = model.fromText;
  const valueType = ctx.plugins.getValueType(column);
  return raw => {
    if (isEmpty(raw)) return { kind: "empty" };
    if (typeof raw === "number" && column.type === "number") return { kind: "value", value: raw };
    if (typeof raw === "boolean" && valueType === "boolean") return { kind: "value", value: raw };
    if (typeof raw === "object" && raw !== null && column.type === "date")
      return { kind: "value", value: { start: raw.date, end: null } };
    const value = fromText(rawToText(raw), column);
    return value === undefined ? { kind: "invalid" } : { kind: "value", value };
  };
}

/** 这一列能否经粘贴或导入写入：公式、引用与不支持文本的字段不能 */
export function acceptsCellText(column: ColumnDef, plugins: PluginManager): boolean {
  if (isDerivedFieldType(column.type)) return false;
  return column.type === RELATION_TYPE || Boolean(plugins.getModel(column.type)?.fromText);
}

/** 写入前按将要写入的格子补齐列配置（单选新建选项）；没有变化返回原列 */
export function prepareColumnForCells(
  column: ColumnDef,
  cells: readonly RawCell[],
  plugins: PluginManager
): ColumnDef {
  const model = plugins.getModel(column.type);
  if (!model?.withTextOptions) return column;
  const texts = cells.map(rawToText).filter(Boolean);
  if (!texts.length) return column;
  const config = model.withTextOptions(texts, column);
  return JSON.stringify(config) === JSON.stringify(column.config) ? column : { ...column, config };
}
