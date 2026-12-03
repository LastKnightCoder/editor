/**
 * AI / MCP 数据表写工具的人类可读值归一化与结构校验。
 * 把模型输出的自然文本（如 "2026-12-03"、单选名称 "进行中"、关联行标题）转为内部存储格式，
 * 避免模型直接拼接内部 UUID 或时间戳结构。
 */
import { v4 as uuidv4 } from "uuid";
import {
  compileFormulaColumn,
  isDerivedFieldType,
  type CellValue,
  type ColumnDef,
  type FieldModelRegistry,
  type RowData,
  type SelectOption,
} from "@tau/database/model";
import type { ApplyDataTableChanges, DataTable } from "@/types";

export const MAX_WRITE_ROWS = 200;
export const MAX_WRITE_COLUMNS = 30;

/** 建表支持的列类型（与主进程 DatabaseItemTable.INITIAL_COLUMN_TYPES 一致） */
export const INITIAL_CREATABLE_TYPES = new Set([
  "text",
  "number",
  "select",
  "multiSelect",
  "date",
  "checkbox",
  "link",
  "star",
]);

/** 增量加列支持的列类型（在建表基础上增加 formula 与 progress） */
export const ADDABLE_COLUMN_TYPES = new Set([...INITIAL_CREATABLE_TYPES, "progress", "formula"]);

const OPTION_COLORS = ["blue", "green", "orange", "purple", "yellow", "red", "gray"] as const;

export interface CreatedOptionNote {
  columnId: string;
  columnTitle: string;
  optionName: string;
}

export interface ColumnSpecInput {
  title: string;
  type: string;
  options?: string[];
  isRange?: boolean;
  showTime?: boolean;
  formula?: string;
}

export interface RowUpsertInput {
  rowId?: string;
  cells: Record<string, unknown>;
}

export interface RowChangeSummary {
  action: "add" | "update";
  rowId: string;
  title: string;
  fields: string[];
}

function parseDateMs(raw: unknown, columnTitle: string): number {
  if (typeof raw === "number" && Number.isFinite(new Date(raw).getTime())) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const ymd =
      /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
        trimmed
      );
    if (ymd) {
      const year = Number(ymd[1]);
      const month = Number(ymd[2]);
      const day = Number(ymd[3]);
      const hour = Number(ymd[4] ?? 0);
      const minute = Number(ymd[5] ?? 0);
      const second = Number(ymd[6] ?? 0);
      const millisecond = Number((ymd[7] ?? "").slice(0, 3).padEnd(3, "0"));
      const zone = ymd[8];
      const calendarDate = new Date(Date.UTC(year, month - 1, day));
      if (
        year >= 1000 &&
        calendarDate.getUTCFullYear() === year &&
        calendarDate.getUTCMonth() === month - 1 &&
        calendarDate.getUTCDate() === day &&
        hour <= 23 &&
        minute <= 59 &&
        second <= 59
      ) {
        if (zone) {
          const date = `${ymd[1]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const time = `${String(hour).padStart(2, "0")}:${ymd[5]}:${String(second).padStart(2, "0")}.${String(millisecond).padStart(3, "0")}`;
          const parsed = Date.parse(`${date}T${time}${zone}`);
          if (Number.isFinite(parsed)) return parsed;
        } else {
          const date = new Date(year, month - 1, day, hour, minute, second, millisecond);
          if (date.getHours() === hour && date.getMinutes() === minute) return date.getTime();
        }
      }
    }
  }
  throw new Error(`列「${columnTitle}」的日期值无法解析：${String(raw)}（请使用 YYYY-MM-DD 格式）`);
}

function normalizeDateCell(
  raw: unknown,
  column: ColumnDef
): { start: number; end: number | null } | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const config = column.config as { isRange?: boolean; showTime?: boolean } | undefined;
  const dateValue = (value: unknown) => {
    const ms = parseDateMs(value, column.title);
    if (config?.showTime) return ms;
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  let startRaw: unknown = raw;
  let endRaw: unknown;
  if (Array.isArray(raw)) {
    if (!config?.isRange || raw.length < 1 || raw.length > 2) {
      throw new Error(`列「${column.title}」只接受日期区间列的 [开始日期, 结束日期] 数组`);
    }
    [startRaw, endRaw] = raw;
  } else if (typeof raw === "object") {
    const obj = raw as { start?: unknown; end?: unknown };
    startRaw = obj.start;
    endRaw = obj.end;
  }
  const start = dateValue(startRaw);
  if (endRaw == null || endRaw === "") return { start, end: null };
  if (!config?.isRange) throw new Error(`列「${column.title}」未开启日期区间，不能写入结束日期`);
  const end = dateValue(endRaw);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

function ensureOptionId(
  column: ColumnDef,
  rawNameOrId: string,
  mutatedColumns: Map<string, ColumnDef>,
  createdOptions: CreatedOptionNote[]
): string {
  const token = rawNameOrId.trim();
  const currentCol = mutatedColumns.get(column.id) ?? column;
  const config = (currentCol.config as { options?: SelectOption[] } | undefined) ?? {};
  const options = Array.isArray(config.options) ? config.options : [];

  const byId = options.find(opt => opt.id === token);
  if (byId) return byId.id;
  const exactName = options.find(opt => opt.name === token);
  if (exactName) return exactName.id;
  const ciName = options.find(opt => opt.name.toLowerCase() === token.toLowerCase());
  if (ciName) return ciName.id;

  // 自动新建选项（与表格粘贴行为一致）
  const nextOption: SelectOption = {
    id: uuidv4(),
    name: token,
    color: OPTION_COLORS[options.length % OPTION_COLORS.length],
  };
  const nextCol: ColumnDef = {
    ...currentCol,
    config: { ...config, options: [...options, nextOption] },
  };
  mutatedColumns.set(column.id, nextCol);
  createdOptions.push({
    columnId: column.id,
    columnTitle: column.title,
    optionName: token,
  });
  return nextOption.id;
}

export function normalizeCellInput(
  column: ColumnDef,
  raw: unknown,
  options: {
    mutatedColumns: Map<string, ColumnDef>;
    createdOptions: CreatedOptionNote[];
    relationTargets?: Map<string, Map<string, string>>; // columnId -> (id -> title)
  }
): CellValue {
  if (isDerivedFieldType(column.type)) {
    throw new Error(
      `列「${column.title}」是${column.type === "formula" ? "公式" : "引用"}列，值为自动计算不可直接写入`
    );
  }
  if (column.readonly) {
    throw new Error(`列「${column.title}」为只读列，不可写入`);
  }

  switch (column.type) {
    case "text":
    case "link": {
      if (raw === null || raw === undefined) return "";
      if (typeof raw === "string") return raw;
      if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
      throw new Error(`列「${column.title}」需要文本值`);
    }

    case "number": {
      if (raw === null || raw === undefined || raw === "") return null;
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n))
        throw new Error(`列「${column.title}」需要有效数字，收到：${String(raw)}`);
      return n;
    }

    case "star": {
      if (raw === null || raw === undefined || raw === "") return null;
      const n = typeof raw === "number" ? raw : Number(String(raw).trim());
      if (!Number.isFinite(n)) throw new Error(`列「${column.title}」评分需要 0~5 的数字`);
      return Math.max(0, Math.min(5, Math.round(n)));
    }

    case "checkbox": {
      if (typeof raw === "boolean") return raw;
      if (raw === null || raw === undefined || raw === "") return false;
      if (typeof raw === "number") return raw !== 0;
      if (typeof raw === "string") {
        const lower = raw.trim().toLowerCase();
        if (["true", "1", "yes", "是", "已完成", "勾选"].includes(lower)) return true;
        if (["false", "0", "no", "否", "未完成", "未勾选"].includes(lower)) return false;
      }
      throw new Error(`列「${column.title}」复选框需要布尔值（true / false）`);
    }

    case "date":
      return normalizeDateCell(raw, column);

    case "select": {
      if (raw === null || raw === undefined || raw === "") return null;
      if (typeof raw !== "string") throw new Error(`列「${column.title}」单选值需要文本`);
      return ensureOptionId(column, raw, options.mutatedColumns, options.createdOptions);
    }

    case "multiSelect": {
      if (raw === null || raw === undefined || raw === "") return [];
      const tokens = Array.isArray(raw)
        ? raw.map(v => String(v ?? "").trim()).filter(Boolean)
        : typeof raw === "string"
          ? raw
              .split(/[,，、]/)
              .map(s => s.trim())
              .filter(Boolean)
          : null;
      if (!tokens) throw new Error(`列「${column.title}」多选值需要文本数组`);
      return [
        ...new Set(
          tokens.map(token =>
            ensureOptionId(column, token, options.mutatedColumns, options.createdOptions)
          )
        ),
      ];
    }

    case "progress": {
      if (raw === null || raw === undefined || raw === "") return null;
      const value = typeof raw === "number" ? { current: raw, target: 100 } : raw;
      if (typeof value === "object" && "current" in value && "target" in value) {
        const { current, target } = value;
        if (
          typeof current === "number" &&
          Number.isFinite(current) &&
          current >= 0 &&
          typeof target === "number" &&
          Number.isFinite(target) &&
          target > 0
        )
          return { current, target };
      }
      throw new Error(
        `列「${column.title}」进度值需要非负数字或 { current, target }（target 必须大于 0）`
      );
    }

    case "relation": {
      if (raw === null || raw === undefined || raw === "") return [];
      const tokens = Array.isArray(raw)
        ? raw.map(v => String(v ?? "").trim()).filter(Boolean)
        : typeof raw === "string"
          ? [raw.trim()].filter(Boolean)
          : null;
      if (!tokens) throw new Error(`列「${column.title}」关联值需要目标行 ID 或标题数组`);
      const idToTitle = options.relationTargets?.get(column.id);
      const resolved: string[] = [];
      for (const token of tokens) {
        if (!idToTitle) throw new Error(`列「${column.title}」的目标数据库不可用，无法写入关联`);
        if (idToTitle.has(token)) {
          resolved.push(token);
          continue;
        }
        let matchedId: string | undefined;
        for (const [id, title] of idToTitle.entries()) {
          if (title === token) {
            if (matchedId)
              throw new Error(
                `列「${column.title}」存在多个标题为「${token}」的目标行，请使用行 ID`
              );
            matchedId = id;
          }
        }
        if (!matchedId) {
          throw new Error(`列「${column.title}」找不到目标关联行「${token}」`);
        }
        resolved.push(matchedId);
      }
      const unique = [...new Set(resolved)];
      const limit = (column.config as { limit?: "one" | "many" } | undefined)?.limit;
      if (limit === "one" && unique.length > 1) {
        throw new Error(`列「${column.title}」只允许关联 1 行`);
      }
      return unique;
    }

    default:
      throw new Error(`暂不支持通过工具写入「${column.type}」类型的列「${column.title}」`);
  }
}

function buildColumnDef(spec: ColumnSpecInput, isPrimary: boolean): ColumnDef {
  const title = typeof spec.title === "string" ? spec.title.trim() : "";
  if (!title) throw new Error("列标题不能为空");
  const type = typeof spec.type === "string" ? spec.type.trim() : "";
  const id = uuidv4();
  let config: Record<string, unknown> | undefined;

  if (type === "select" || type === "multiSelect") {
    const names = Array.isArray(spec.options)
      ? [...new Set(spec.options.map(item => String(item ?? "").trim()).filter(Boolean))]
      : [];
    config = {
      options: names.map((name, idx) => ({
        id: uuidv4(),
        name,
        color: OPTION_COLORS[idx % OPTION_COLORS.length],
      })),
    };
  } else if (type === "date") {
    config = {
      ...(spec.isRange ? { isRange: true } : {}),
      ...(spec.showTime ? { showTime: true } : {}),
    };
  }

  return {
    id,
    title,
    type,
    width: isPrimary ? 220 : 160,
    ...(isPrimary ? { isPrimary: true } : {}),
    ...(config && Object.keys(config).length ? { config } : {}),
  };
}

function resolveColumnRef(columns: readonly ColumnDef[], key: string): ColumnDef {
  const byId = columns.find(col => col.id === key);
  if (byId) return byId;
  const byTitle = columns.filter(col => col.title === key);
  if (byTitle.length === 1) return byTitle[0];
  if (byTitle.length > 1) {
    throw new Error(`存在多个同名列「${key}」，请使用列 ID 消除歧义`);
  }
  throw new Error(`未找到列「${key}」`);
}

/** 构造新建数据表（create_data_table）的 initialData */
export function buildCreateTableData(
  columnSpecs: ColumnSpecInput[],
  rawRows: Record<string, unknown>[] = []
): {
  columns: ColumnDef[];
  rows: RowData[];
  createdOptions: CreatedOptionNote[];
} {
  if (!Array.isArray(columnSpecs) || columnSpecs.length === 0) {
    throw new Error("至少需要提供 1 个列定义");
  }
  if (columnSpecs.length > MAX_WRITE_COLUMNS) {
    throw new Error(`单次最多创建 ${MAX_WRITE_COLUMNS} 列`);
  }
  if (rawRows.length > MAX_WRITE_ROWS) {
    throw new Error(`单次最多写入 ${MAX_WRITE_ROWS} 行`);
  }

  const columns = columnSpecs.map((spec, idx) => {
    if (!INITIAL_CREATABLE_TYPES.has(spec.type)) {
      throw new Error(
        `建表不支持「${spec.type}」列（支持：${[...INITIAL_CREATABLE_TYPES].join(" / ")}）；公式列请在建表后调用 add_data_table_columns 添加`
      );
    }
    return buildColumnDef(spec, idx === 0);
  });

  const mutatedColumns = new Map<string, ColumnDef>();
  const createdOptions: CreatedOptionNote[] = [];

  const rows: RowData[] = rawRows.map((cells, rowIdx) => {
    if (!cells || typeof cells !== "object" || Array.isArray(cells)) {
      throw new Error(`第 ${rowIdx + 1} 行必须是键值对对象`);
    }
    const row: RowData = { id: uuidv4() };
    for (const [key, rawVal] of Object.entries(cells)) {
      const col = resolveColumnRef(columns, key);
      row[col.id] = normalizeCellInput(col, rawVal, { mutatedColumns, createdOptions });
    }
    return row;
  });

  const finalColumns = columns.map(col => mutatedColumns.get(col.id) ?? col);
  return { columns: finalColumns, rows, createdOptions };
}

/** 构造增量新增/更新行（upsert_data_table_rows）的差量载荷 */
export function buildRowUpserts(
  table: Pick<DataTable, "columns" | "rows">,
  inputs: RowUpsertInput[],
  relationTargets?: Map<string, Map<string, string>>
): {
  upsert: RowData[];
  inserted: string[];
  expected: RowData[];
  nextColumns?: ColumnDef[];
  requiredRelationTargets: NonNullable<ApplyDataTableChanges["requiredRelationTargets"]>;
  createdOptions: CreatedOptionNote[];
  summaries: RowChangeSummary[];
  addedCount: number;
  updatedCount: number;
} {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error("rows 不能为空");
  }
  if (inputs.length > MAX_WRITE_ROWS) {
    throw new Error(`单次最多写入 ${MAX_WRITE_ROWS} 行`);
  }

  const existingById = new Map(table.rows.map(row => [row.id, row]));
  const primaryCol = table.columns.find(col => col.isPrimary) ?? table.columns[0];
  const mutatedColumns = new Map<string, ColumnDef>();
  const createdOptions: CreatedOptionNote[] = [];

  const upsert: RowData[] = [];
  const inserted: string[] = [];
  const expected: RowData[] = [];
  const summaries: RowChangeSummary[] = [];
  let addedCount = 0;
  let updatedCount = 0;
  const updatedIds = new Set<string>();
  const relationTargetsByTable = new Map<number, Set<string>>();

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i];
    if (
      !item ||
      typeof item !== "object" ||
      !item.cells ||
      typeof item.cells !== "object" ||
      Array.isArray(item.cells)
    ) {
      throw new Error(`第 ${i + 1} 项缺少有效的 cells 对象`);
    }

    const rowId = typeof item.rowId === "string" && item.rowId.trim() ? item.rowId.trim() : null;
    const prev = rowId ? existingById.get(rowId) : undefined;
    if (rowId && !prev) {
      throw new Error(`未找到要更新的行 rowId=${rowId}`);
    }
    if (rowId && updatedIds.has(rowId)) throw new Error(`同一批次不能重复更新行 rowId=${rowId}`);
    if (rowId) updatedIds.add(rowId);

    const targetId = prev ? prev.id : uuidv4();
    const nextRow: RowData = { id: targetId };
    const expectedRow: RowData = { id: targetId };
    const touchedFields: string[] = [];

    for (const [key, rawVal] of Object.entries(item.cells)) {
      const col = resolveColumnRef(table.columns, key);
      const value = normalizeCellInput(col, rawVal, {
        mutatedColumns,
        createdOptions,
        relationTargets,
      });
      nextRow[col.id] = value;
      if (prev) expectedRow[col.id] = prev[col.id] ?? null;
      if (col.type === "relation" && Array.isArray(value) && value.length > 0) {
        const targetId = (col.config as { targetTableId: number }).targetTableId;
        const required = relationTargetsByTable.get(targetId) ?? new Set<string>();
        for (const id of value) {
          if (typeof id === "string") required.add(id);
        }
        if (required.size) relationTargetsByTable.set(targetId, required);
      }
      touchedFields.push(col.title);
    }

    upsert.push(nextRow);
    if (prev) {
      expected.push(expectedRow);
      updatedCount += 1;
    } else {
      inserted.push(targetId);
      addedCount += 1;
    }

    const titleVal = primaryCol
      ? Object.hasOwn(nextRow, primaryCol.id)
        ? nextRow[primaryCol.id]
        : prev?.[primaryCol.id]
      : "";
    const rowTitle =
      typeof titleVal === "string" && titleVal.trim()
        ? titleVal.trim()
        : titleVal != null && String(titleVal).trim()
          ? String(titleVal)
          : targetId;

    summaries.push({
      action: prev ? "update" : "add",
      rowId: targetId,
      title: rowTitle,
      fields: touchedFields,
    });
  }

  const nextColumns =
    mutatedColumns.size > 0
      ? table.columns.map(col => mutatedColumns.get(col.id) ?? col)
      : undefined;

  return {
    upsert,
    inserted,
    expected,
    nextColumns,
    requiredRelationTargets: [...relationTargetsByTable].map(([tableId, rowIds]) => ({
      tableId,
      rowIds: [...rowIds],
    })),
    createdOptions,
    summaries,
    addedCount,
    updatedCount,
  };
}

/** 构造增量加列（add_data_table_columns，支持公式列编译校验） */
export function buildAddedColumns(
  existingColumns: readonly ColumnDef[],
  specs: ColumnSpecInput[],
  models: FieldModelRegistry
): {
  added: ColumnDef[];
  nextColumns: ColumnDef[];
} {
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error("columns 不能为空");
  }
  if (specs.length > MAX_WRITE_COLUMNS) {
    throw new Error(`单次最多新增 ${MAX_WRITE_COLUMNS} 列`);
  }

  const nextColumns = [...existingColumns];
  const added: ColumnDef[] = [];

  for (const spec of specs) {
    if (!ADDABLE_COLUMN_TYPES.has(spec.type)) {
      throw new Error(
        `不支持通过工具新增「${spec.type}」列（支持：${[...ADDABLE_COLUMN_TYPES].join(" / ")}）`
      );
    }

    if (spec.type === "formula") {
      const title = typeof spec.title === "string" ? spec.title.trim() : "";
      if (!title) throw new Error("公式列标题不能为空");
      const formulaSource = typeof spec.formula === "string" ? spec.formula.trim() : "";
      if (!formulaSource) throw new Error(`公式列「${title}」缺少 formula 表达式`);
      const id = uuidv4();
      const compiled = compileFormulaColumn(formulaSource, nextColumns, models, id);
      if (!compiled.ok) {
        throw new Error(`公式列「${title}」校验失败：${compiled.message}`);
      }
      const col: ColumnDef = {
        id,
        title,
        type: "formula",
        width: 160,
        config: { expr: compiled.expr, output: compiled.output },
      };
      nextColumns.push(col);
      added.push(col);
      continue;
    }

    const col = buildColumnDef(spec, false);
    nextColumns.push(col);
    added.push(col);
  }

  return { added, nextColumns };
}
