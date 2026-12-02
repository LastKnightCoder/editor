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
import {
  findOption,
  withNamedOptions,
  type OptionsConfig,
} from "../plugins/SelectPlugin/textOptions";

/** 来自文件或外部剪贴板的一格 */
export type RawCell = string | number | boolean | null | { date: number };

/** Tau 内部复制同时携带原值；跨字段类型时仍可使用外部表示 */
export interface CopiedCell {
  kind: "tau-cell";
  fieldType: string;
  config: unknown;
  value: CellValue;
  text: RawCell;
}
export type CellInput = RawCell | CopiedCell;
export const isCopiedCell = (cell: CellInput): cell is CopiedCell =>
  cell !== null && typeof cell === "object" && "kind" in cell && cell.kind === "tau-cell";

export type ConvertResult =
  | { kind: "value"; value: CellValue }
  | { kind: "empty" }
  | { kind: "invalid" }
  | { kind: "skip" };

export interface ConvertContext {
  plugins: PluginManager;
  related: RelatedTables;
  self: { columns: readonly ColumnDef[]; rows: readonly RowData[] };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** 日期为本地 YYYY-MM-DD[ HH:mm]；文本内容原样保留 */
export function rawToText(raw: CellInput): string {
  if (raw === null) return "";
  if (isCopiedCell(raw)) return rawToText(raw.text);
  if (typeof raw === "object") {
    const date = new Date(raw.date);
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    return date.getHours() || date.getMinutes()
      ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`
      : day;
  }
  if (typeof raw === "boolean") return raw ? "TRUE" : "FALSE";
  return String(raw);
}

function relationTable(column: ColumnDef, ctx: ConvertContext) {
  const targetId = relationConfigOf(column).targetTableId;
  return targetId === ctx.related.selfId
    ? ctx.self
    : typeof targetId === "number"
      ? ctx.related.tables.get(targetId)
      : undefined;
}

/** 目标表的标题索引：外部文本同名取第一行，内部复制使用行 id */
function titleIndex(column: ColumnDef, ctx: ConvertContext): Map<string, string> | null {
  const table = relationTable(column, ctx);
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

const optionsOf = (config: unknown) => {
  const options = (config as Partial<OptionsConfig> | null)?.options;
  return Array.isArray(options)
    ? options.filter(option => typeof option?.id === "string" && typeof option.name === "string")
    : [];
};
const copiedNames = (cell: CopiedCell): string[] | undefined => {
  const ids = cell.fieldType === "select" ? [cell.value] : cell.value;
  if (!Array.isArray(ids)) return undefined;
  const options = optionsOf(cell.config);
  const names = ids.map(id => options.find(option => option.id === id)?.name);
  return names.every((name): name is string => typeof name === "string") ? names : undefined;
};
const finiteOrNull = (value: unknown) =>
  value === null ||
  (typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isFinite(new Date(value).getTime()));

/** 按目标字段转换；只读、派生及不接受文本的字段不进入批量写入 */
export function createCellConverter(
  column: ColumnDef,
  ctx: ConvertContext
): (raw: CellInput) => ConvertResult {
  if (!acceptsCellText(column, ctx.plugins)) return () => ({ kind: "skip" });
  const titles = column.type === RELATION_TYPE ? titleIndex(column, ctx) : null;
  const targetRows =
    column.type === RELATION_TYPE
      ? new Set(relationTable(column, ctx)?.rows.map(row => row.id))
      : null;
  const model = ctx.plugins.getModel(column.type);
  const fromRaw = (raw: RawCell): ConvertResult => {
    if (raw === null || (typeof raw === "string" && !raw.trim())) return { kind: "empty" };
    if (column.type === RELATION_TYPE) {
      const ids = splitNames(rawToText(raw)).map(name => titles?.get(name));
      if (!ids.length || ids.some(id => !id)) return { kind: "invalid" };
      const unique = [...new Set(ids as string[])];
      return {
        kind: "value",
        value: relationConfigOf(column).limit === "one" ? unique.slice(0, 1) : unique,
      };
    }
    if (typeof raw === "number" && column.type === "number")
      return Number.isFinite(raw) ? { kind: "value", value: raw } : { kind: "invalid" };
    if (typeof raw === "boolean" && ctx.plugins.getValueType(column) === "boolean")
      return { kind: "value", value: raw };
    if (typeof raw === "object" && column.type === "date") {
      if (!Number.isFinite(raw.date)) return { kind: "invalid" };
      const day = new Date(raw.date);
      const start = (column.config as { showTime?: boolean })?.showTime
        ? raw.date
        : new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
      return { kind: "value", value: { start, end: null } };
    }
    const value = model?.fromText?.(rawToText(raw), column);
    return value === undefined ? { kind: "invalid" } : { kind: "value", value };
  };
  return raw => {
    if (!isCopiedCell(raw)) return fromRaw(raw);
    if (raw.fieldType !== column.type) return fromRaw(raw.text);
    const value = raw.value;
    if (value === null || value === undefined) return { kind: "empty" };
    switch (column.type) {
      case "text":
      case "link":
        return typeof value === "string" ? { kind: "value", value } : fromRaw(raw.text);
      case "date": {
        if (
          !value ||
          typeof value !== "object" ||
          !("start" in value) ||
          !("end" in value) ||
          !finiteOrNull(value.start) ||
          !finiteOrNull(value.end)
        )
          return fromRaw(raw.text);
        const source = raw.config as { showTime?: boolean; isRange?: boolean } | null;
        const target = column.config as { showTime?: boolean; isRange?: boolean } | undefined;
        const normalize = (time: number | null) => {
          if (time === null || !source?.showTime || target?.showTime) return time;
          const day = new Date(time);
          return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
        };
        const start = normalize(value.start as number | null);
        const end =
          source?.isRange && !target?.isRange ? start : normalize(value.end as number | null);
        return { kind: "value", value: { start, end } };
      }
      case "select":
      case "multiSelect": {
        const copiedIds = column.type === "select" ? [value] : value;
        const targetOptions = optionsOf(column.config);
        if (
          Array.isArray(copiedIds) &&
          copiedIds.every(
            id => typeof id === "string" && targetOptions.some(option => option.id === id)
          )
        )
          return { kind: "value", value: column.type === "select" ? copiedIds[0] : copiedIds };
        const names = copiedNames(raw);
        if (!names) return fromRaw(raw.text);
        const ids = names.map(
          name => findOption(column.config as Partial<OptionsConfig>, name)?.id
        );
        if (ids.some(id => !id)) return { kind: "invalid" };
        return {
          kind: "value",
          value: column.type === "select" ? (ids[0] ?? null) : (ids as string[]),
        };
      }
      case RELATION_TYPE: {
        if (
          relationConfigOf(column).targetTableId !==
          relationConfigOf({ ...column, config: raw.config }).targetTableId
        )
          return fromRaw(raw.text);
        if (
          !Array.isArray(value) ||
          value.some(id => typeof id !== "string" || !targetRows?.has(id))
        )
          return { kind: "invalid" };
        return {
          kind: "value",
          value: relationConfigOf(column).limit === "one" ? value.slice(0, 1) : value,
        };
      }
      case "progress":
        if (
          typeof value === "object" &&
          "current" in value &&
          "target" in value &&
          typeof value.current === "number" &&
          Number.isFinite(value.current) &&
          typeof value.target === "number" &&
          Number.isFinite(value.target) &&
          value.target > 0
        )
          return { kind: "value", value: { current: value.current, target: value.target } };
    }
    return fromRaw(raw.text);
  };
}

export function acceptsCellText(column: ColumnDef, plugins: PluginManager): boolean {
  return (
    !column.readonly &&
    !isDerivedFieldType(column.type) &&
    (column.type === RELATION_TYPE || Boolean(plugins.getModel(column.type)?.fromText))
  );
}

/** 清空不依赖文本解析能力；缺失插件的未知字段仍保留原值 */
export function canClearCell(column: ColumnDef, plugins: PluginManager): boolean {
  return !column.readonly && !isDerivedFieldType(column.type) && plugins.hasPlugin(column.type);
}

export function prepareColumnForCells(
  column: ColumnDef,
  cells: readonly CellInput[],
  plugins: PluginManager
): ColumnDef {
  if (!acceptsCellText(column, plugins)) return column;
  const model = plugins.getModel(column.type);
  if (!model?.withTextOptions) return column;
  let prepared = column;
  const texts: string[] = [];
  const names: string[] = [];
  for (const cell of cells) {
    if (
      isCopiedCell(cell) &&
      cell.fieldType === column.type &&
      (column.type === "select" || column.type === "multiSelect")
    ) {
      const copied = copiedNames(cell);
      if (copied) {
        const ids = cell.fieldType === "select" ? [cell.value] : (cell.value as string[]);
        const existing = new Set(optionsOf(column.config).map(option => option.id));
        names.push(...copied.filter((_, index) => !existing.has(ids[index] as string)));
        continue;
      }
    }
    const text = rawToText(cell);
    if (text.trim()) texts.push(text);
  }
  if (names.length)
    prepared = {
      ...column,
      config: withNamedOptions(column.config as Partial<OptionsConfig>, names),
    };
  const config = texts.length ? model.withTextOptions(texts, prepared) : prepared.config;
  return JSON.stringify(config) === JSON.stringify(column.config) ? column : { ...column, config };
}
