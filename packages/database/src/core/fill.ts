import type PluginManager from "../PluginManager";
import type { CellCoord, CellValue, ColumnDef, RowData } from "../types";
import type { CellRange } from "./selection";
import {
  emptyCellChanges,
  type CellChanges,
  type TableContext,
  convertContextOf,
} from "./cellChanges";
import { createCellConverter, prepareColumnForCells, type CopiedCell } from "./cells";
import {
  deriveRelatedRows,
  isDerivedFieldType,
  RELATION_TYPE,
  relationConfigOf,
  relationIdsOf,
  relationTitlesOf,
} from "./relations";
import { exportCell } from "./clipboard";
import type { DateValue } from "../plugins/DatePlugin";

export type FillDirection = "down" | "up" | "right" | "left";
export type FillMode = "copy" | "series" | "day" | "week" | "month";

export interface FillTarget {
  direction: FillDirection;
  /** 仅包含将被填充的新格子，不含源选区 */
  range: CellRange;
}

export interface FillPlan {
  changes: CellChanges;
  /** key 为 `${rowId}:${columnId}`，用于拖拽期间淡墨预览 */
  preview: Map<string, CellValue>;
  /** 落在不可写列上被跳过的格子数 */
  skipped: number;
  mode: FillMode;
  modes: FillMode[];
  target: FillTarget;
}

export interface FillOrder {
  rowIds: readonly string[];
  columnIds: readonly string[];
}

export function canFillColumn(column: ColumnDef, plugins: PluginManager): boolean {
  if (column.readonly || isDerivedFieldType(column.type) || !plugins.hasPlugin(column.type))
    return false;
  // 持有正文引用的字段（如富文本）不能直接浅拷贝填充，避免多行共享 contentId
  return !plugins.getModel(column.type)?.contentRefs;
}

export function cloneCellValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") return value;
  return JSON.parse(JSON.stringify(value)) as T;
}

function rangeBounds(order: FillOrder, range: CellRange) {
  if (!range.rowIds.length || !range.columnIds.length) return null;
  const r1 = order.rowIds.indexOf(range.rowIds[0]);
  const r2 = order.rowIds.indexOf(range.rowIds[range.rowIds.length - 1]);
  const c1 = order.columnIds.indexOf(range.columnIds[0]);
  const c2 = order.columnIds.indexOf(range.columnIds[range.columnIds.length - 1]);
  if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return null;
  return { r1, r2, c1, c2 };
}

/** 根据指针所在格计算单轴锁定后的填充目标；指针回到源选区内返回 null（不清空） */
export function resolveFillTarget(
  order: FillOrder,
  source: CellRange,
  pointer: CellCoord
): FillTarget | null {
  const bounds = rangeBounds(order, source);
  if (!bounds) return null;
  const pr = order.rowIds.indexOf(pointer.rowId);
  const pc = order.columnIds.indexOf(pointer.columnId);
  if (pr < 0 || pc < 0) return null;
  const { r1, r2, c1, c2 } = bounds;
  if (pr >= r1 && pr <= r2 && pc >= c1 && pc <= c2) return null;

  const dy = pr > r2 ? pr - r2 : pr < r1 ? r1 - pr : 0;
  const dx = pc > c2 ? pc - c2 : pc < c1 ? c1 - pc : 0;
  if (dy >= dx && dy > 0) {
    if (pr > r2) {
      return {
        direction: "down",
        range: { rowIds: order.rowIds.slice(r2 + 1, pr + 1), columnIds: [...source.columnIds] },
      };
    }
    return {
      direction: "up",
      range: { rowIds: order.rowIds.slice(pr, r1), columnIds: [...source.columnIds] },
    };
  }
  if (dx > 0) {
    if (pc > c2) {
      return {
        direction: "right",
        range: { rowIds: [...source.rowIds], columnIds: order.columnIds.slice(c2 + 1, pc + 1) },
      };
    }
    return {
      direction: "left",
      range: { rowIds: [...source.rowIds], columnIds: order.columnIds.slice(pc, c1) },
    };
  }
  return null;
}

/** 双击填充柄：向下填充到当前视图或当前分组的最后一行 */
export function resolveAutoFillDown(
  order: FillOrder,
  source: CellRange,
  groups?: readonly { rows: readonly RowData[] }[]
): FillTarget | null {
  const bounds = rangeBounds(order, source);
  if (!bounds) return null;
  const lastSourceRowId = source.rowIds[source.rowIds.length - 1];
  let endIndex = order.rowIds.length - 1;
  if (groups && groups.length > 1) {
    const group = groups.find(item => item.rows.some(row => row.id === lastSourceRowId));
    if (group && group.rows.length) {
      const groupEndId = group.rows[group.rows.length - 1].id;
      const idx = order.rowIds.indexOf(groupEndId);
      if (idx >= 0) endIndex = idx;
    }
  }
  if (endIndex <= bounds.r2) return null;
  return {
    direction: "down",
    range: {
      rowIds: order.rowIds.slice(bounds.r2 + 1, endIndex + 1),
      columnIds: [...source.columnIds],
    },
  };
}

/** 合并源选区与填充目标为扩展后的总选区 */
export function combinedFillRange(
  order: FillOrder,
  source: CellRange,
  target: FillTarget
): CellRange {
  const rowSet = new Set([...source.rowIds, ...target.range.rowIds]);
  const colSet = new Set([...source.columnIds, ...target.range.columnIds]);
  return {
    rowIds: order.rowIds.filter(id => rowSet.has(id)),
    columnIds: order.columnIds.filter(id => colSet.has(id)),
  };
}

const cleanFloat = (value: number): number => Math.round(value * 1e10) / 1e10;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isDateValue = (value: unknown): value is DateValue & { start: number } =>
  Boolean(
    value &&
    typeof value === "object" &&
    "start" in value &&
    typeof (value as DateValue).start === "number" &&
    Number.isFinite((value as DateValue).start)
  );

function calendarDayDiff(aMs: number, bMs: number): number {
  const a = new Date(aMs);
  const b = new Date(bMs);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86_400_000);
}

/** 本地日历偏移：按天/按周避开夏令时漂移；按月以锚点日夹紧月末（如 1/31 → 2/28 → 3/31） */
function shiftTimestamp(
  ms: number,
  mode: "day" | "week" | "month",
  steps: number,
  dayDelta = 1,
  monthEnd = false
): number {
  const base = new Date(ms);
  if (mode === "day") {
    return new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + steps * dayDelta,
      base.getHours(),
      base.getMinutes(),
      base.getSeconds(),
      base.getMilliseconds()
    ).getTime();
  }
  if (mode === "week") {
    return new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + steps * 7,
      base.getHours(),
      base.getMinutes(),
      base.getSeconds(),
      base.getMilliseconds()
    ).getTime();
  }
  const totalMonths = base.getFullYear() * 12 + base.getMonth() + steps;
  const year = Math.floor(totalMonths / 12);
  const month = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(year, month + 1, 0).getDate();
  const day = monthEnd ? maxDay : Math.min(base.getDate(), maxDay);
  return new Date(
    year,
    month,
    day,
    base.getHours(),
    base.getMinutes(),
    base.getSeconds(),
    base.getMilliseconds()
  ).getTime();
}

function shiftDateValue(
  source: DateValue & { start: number },
  mode: "day" | "week" | "month",
  steps: number,
  dayDelta = 1,
  monthEnd = false
): DateValue {
  const start = shiftTimestamp(source.start, mode, steps, dayDelta, monthEnd);
  const end =
    typeof source.end === "number" && Number.isFinite(source.end)
      ? shiftTimestamp(source.end, mode, steps, dayDelta, monthEnd && isMonthEnd(source.end))
      : source.end;
  return { start, end };
}

interface NumberAnalysis {
  kind: "single" | "arithmetic" | "other";
  step: number;
}

function analyzeNumbers(values: readonly CellValue[]): NumberAnalysis {
  if (!values.length || !values.every(isFiniteNumber)) return { kind: "other", step: 0 };
  if (values.length === 1) return { kind: "single", step: 1 };
  const step = values[1] - values[0];
  for (let i = 2; i < values.length; i++) {
    if (Math.abs(values[i] - values[i - 1] - step) > 1e-9) return { kind: "other", step: 0 };
  }
  return { kind: "arithmetic", step };
}

const isMonthEnd = (ms: number) => {
  const date = new Date(ms);
  return date.getDate() === new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
};

interface DateAnalysis {
  kind: "single" | "day" | "week" | "month" | "other";
  dayDelta: number;
  monthDelta: number;
  monthEnd?: boolean;
}

function analyzeDates(values: readonly CellValue[]): DateAnalysis {
  if (!values.length || !values.every(isDateValue))
    return { kind: "other", dayDelta: 1, monthDelta: 1 };
  if (values.length === 1) return { kind: "single", dayDelta: 1, monthDelta: 1 };

  const dayDiffs: number[] = [];
  for (let i = 1; i < values.length; i++) {
    dayDiffs.push(calendarDayDiff(values[i - 1].start, values[i].start));
  }
  // 检测等月间隔（每月同日或均落在各自月末）
  const first = new Date(values[0].start);
  const second = new Date(values[1].start);
  const monthDelta =
    (second.getFullYear() - first.getFullYear()) * 12 + (second.getMonth() - first.getMonth());
  if (monthDelta !== 0) {
    const monthEnd = values.every(item => isMonthEnd(item.start));
    const matchesMonths = values.every((item, idx) => {
      const expected = shiftTimestamp(values[0].start, "month", idx * monthDelta, 1, monthEnd);
      return calendarDayDiff(expected, item.start) === 0;
    });
    if (matchesMonths) return { kind: "month", dayDelta: 0, monthDelta, monthEnd };
  }
  if (dayDiffs.every(diff => diff === dayDiffs[0])) {
    if (dayDiffs[0] === 7 || dayDiffs[0] === -7)
      return { kind: "week", dayDelta: dayDiffs[0], monthDelta: 0 };
    return { kind: "day", dayDelta: dayDiffs[0], monthDelta: 0 };
  }
  return { kind: "other", dayDelta: 1, monthDelta: 1 };
}

/** 填充一列纵向序列，返回与 targetCount 等长的新值数组 */
function fillVerticalSeries(
  column: ColumnDef,
  sourceValues: readonly CellValue[],
  targetCount: number,
  direction: "down" | "up",
  mode: FillMode
): CellValue[] {
  const len = sourceValues.length;
  const reverse = direction === "up";
  const repeat = (): CellValue[] =>
    Array.from({ length: targetCount }, (_, index) => {
      const sourceIndex = reverse
        ? (((len - ((targetCount - index) % len)) % len) + len) % len
        : index % len;
      return normalizeForColumn(column, cloneCellValue(sourceValues[sourceIndex]));
    });

  if (mode === "copy") return repeat();

  if (column.type === "number") {
    const info = analyzeNumbers(sourceValues);
    if (info.kind === "other") return repeat();
    const step = info.kind === "single" ? 1 : info.step;
    const anchor = reverse ? (sourceValues[0] as number) : (sourceValues[len - 1] as number);
    return Array.from({ length: targetCount }, (_, index) => {
      const offset = reverse ? -(targetCount - index) : index + 1;
      return cleanFloat(anchor + step * offset);
    });
  }

  if (column.type === "date") {
    const info = analyzeDates(sourceValues);
    if (info.kind === "other") return repeat();
    const dateMode: "day" | "week" | "month" = mode === "week" || mode === "month" ? mode : "day";
    const continuesSource = dateMode === "month" && info.kind === "month";
    const anchor = (
      reverse || continuesSource ? sourceValues[0] : sourceValues[len - 1]
    ) as DateValue & { start: number };
    const delta =
      dateMode === "day"
        ? info.kind === "day"
          ? info.dayDelta
          : info.kind === "week"
            ? Math.sign(info.dayDelta)
            : info.kind === "month"
              ? Math.sign(info.monthDelta)
              : 1
        : dateMode === "month"
          ? info.kind === "month"
            ? info.monthDelta
            : Math.sign(info.dayDelta) || 1
          : info.kind === "week"
            ? info.dayDelta / 7
            : Math.sign(info.dayDelta || info.monthDelta) || 1;
    return Array.from({ length: targetCount }, (_, index) => {
      const offset = reverse ? -(targetCount - index) : (continuesSource ? len : 1) + index;
      const steps = dateMode === "day" ? offset : offset * delta;
      return shiftDateValue(
        anchor,
        dateMode,
        steps,
        dateMode === "day" ? delta : 1,
        dateMode === "month" && Boolean(info.monthEnd)
      );
    });
  }

  return repeat();
}

function normalizeForColumn(column: ColumnDef, value: CellValue): CellValue {
  if (column.type === RELATION_TYPE && Array.isArray(value)) {
    const ids = value.filter((item): item is string => typeof item === "string");
    return relationConfigOf(column).limit === "one" ? ids.slice(0, 1) : ids;
  }
  return value;
}

/** 推断源选区在当前拖动方向下的默认填充模式与可切换选项 */
export function inferFillModes(
  columns: readonly ColumnDef[],
  sourceValuesByColumn: Map<string, CellValue[]>,
  direction: FillDirection,
  altSeries = false
): { defaultMode: FillMode; modes: FillMode[] } {
  if (direction === "left" || direction === "right") {
    return { defaultMode: "copy", modes: ["copy"] };
  }
  // 只有全部可写源列类型一致（全为数字或全为日期）时才开放模式切换，避免混合列歧义
  const types = new Set(columns.map(col => col.type));
  if (types.size === 1 && types.has("number")) {
    const analyses = columns.map(col => analyzeNumbers(sourceValuesByColumn.get(col.id) ?? []));
    const hasSeriesCapable = analyses.some(a => a.kind === "single" || a.kind === "arithmetic");
    if (!hasSeriesCapable) return { defaultMode: "copy", modes: ["copy"] };
    const allArithmetic = analyses.every(a => a.kind === "arithmetic");
    if (allArithmetic) return { defaultMode: "series", modes: ["series", "copy"] };
    const defaultMode: FillMode = altSeries ? "series" : "copy";
    return { defaultMode, modes: ["copy", "series"] };
  }
  if (types.size === 1 && types.has("date")) {
    const analyses = columns.map(col => analyzeDates(sourceValuesByColumn.get(col.id) ?? []));
    const hasDate = analyses.some(a => a.kind !== "other");
    if (!hasDate) return { defaultMode: "copy", modes: ["copy"] };
    const firstKind = analyses[0]?.kind;
    const defaultMode: FillMode =
      firstKind === "week" ? "week" : firstKind === "month" ? "month" : "day";
    const allModes: FillMode[] = ["day", "copy", "week", "month"];
    const ordered = [defaultMode, ...allModes.filter(m => m !== defaultMode)];
    return { defaultMode, modes: ordered };
  }
  return { defaultMode: "copy", modes: ["copy"] };
}

export interface PlanFillOptions {
  /** 显式指定模式（用于「填充选项」原地重算）；缺省时按内容推断 */
  mode?: FillMode;
  /** 按住 Option 拖动时把单格数字默认切为递增 */
  altSeries?: boolean;
  /** 可选：显式传入源选区快照（重算时避免被已写入的目标值干扰） */
  sourceSnapshot?: Map<string, CellValue>;
}

/** 规划一次拖拽填充的补丁与淡墨预览 */
export function planFill(
  table: TableContext,
  source: CellRange,
  target: FillTarget,
  options: PlanFillOptions = {}
): FillPlan {
  const changes = emptyCellChanges();
  const preview = new Map<string, CellValue>();
  let skipped = 0;

  const rowMap = new Map(table.rows.map(row => [row.id, row]));
  const colMap = new Map(table.columns.map(col => [col.id, col]));
  const readSource = (rowId: string, columnId: string): CellValue => {
    const key = `${rowId}:${columnId}`;
    if (options.sourceSnapshot?.has(key)) return options.sourceSnapshot.get(key) ?? null;
    return rowMap.get(rowId)?.[columnId] ?? null;
  };

  if (target.direction === "down" || target.direction === "up") {
    const fillableCols: ColumnDef[] = [];
    const sourceValuesByCol = new Map<string, CellValue[]>();
    for (const columnId of target.range.columnIds) {
      const column = colMap.get(columnId);
      if (!column || !canFillColumn(column, table.plugins)) {
        skipped += target.range.rowIds.length;
        continue;
      }
      fillableCols.push(column);
      sourceValuesByCol.set(
        columnId,
        source.rowIds.map(rowId => readSource(rowId, columnId))
      );
    }

    const inferred = inferFillModes(
      fillableCols,
      sourceValuesByCol,
      target.direction,
      options.altSeries
    );
    const mode =
      options.mode && inferred.modes.includes(options.mode) ? options.mode : inferred.defaultMode;

    for (const column of fillableCols) {
      const sourceValues = sourceValuesByCol.get(column.id) ?? [];
      const filled = fillVerticalSeries(
        column,
        sourceValues,
        target.range.rowIds.length,
        target.direction,
        mode
      );
      target.range.rowIds.forEach((rowId, index) => {
        const value = filled[index] ?? null;
        changes.patches.push({ rowId, columnId: column.id, value });
        preview.set(`${rowId}:${column.id}`, value);
      });
    }

    return { changes, preview, skipped, mode, modes: inferred.modes, target };
  }

  // 跨列时即使类型相同，也要按目标列的选项、日期与关联配置转换。
  const ctx = convertContextOf(table);
  const sourceTextRows = new Map(
    deriveRelatedRows([...table.rows], table.columns, table.related, table.plugins).map(row => [
      row.id,
      row,
    ])
  );
  const srcCols = source.columnIds;
  const reverse = target.direction === "left";
  const targetLen = target.range.columnIds.length;

  target.range.columnIds.forEach((targetColId, colIdx) => {
    const targetCol = colMap.get(targetColId);
    if (!targetCol || !canFillColumn(targetCol, table.plugins)) {
      skipped += target.range.rowIds.length;
      return;
    }
    const srcIdx = reverse
      ? (((srcCols.length - ((targetLen - colIdx) % srcCols.length)) % srcCols.length) +
          srcCols.length) %
        srcCols.length
      : colIdx % srcCols.length;
    const sourceCol = colMap.get(srcCols[srcIdx]);
    if (!sourceCol) {
      skipped += target.range.rowIds.length;
      return;
    }
    const copiedCells: CopiedCell[] = target.range.rowIds.map(rowId => {
      const rawValue = readSource(rowId, sourceCol.id);
      return {
        kind: "tau-cell",
        fieldType: sourceCol.type,
        config: sourceCol.config,
        value: cloneCellValue(rawValue),
        text: exportCell(
          { ...sourceTextRows.get(rowId), id: rowId, [sourceCol.id]: rawValue },
          sourceCol,
          table.plugins
        ),
      };
    });
    const prepared = prepareColumnForCells(targetCol, copiedCells, table.plugins);
    if (prepared !== targetCol) changes.columnConfigs[targetCol.id] = prepared.config;
    const converter = createCellConverter(prepared, ctx);

    for (const [index, rowId] of target.range.rowIds.entries()) {
      const copied = copiedCells[index];
      const sourceRow = sourceTextRows.get(rowId);
      if (sourceCol.type === RELATION_TYPE && sourceRow) {
        const ids = relationIdsOf(copied.value);
        if (
          ids.length &&
          (relationTitlesOf(sourceRow, sourceCol.id).length !== ids.length ||
            (copied.text === null &&
              relationConfigOf(sourceCol).targetTableId !==
                relationConfigOf(targetCol).targetTableId))
        ) {
          skipped++;
          continue;
        }
      }
      const converted = converter(copied);
      if (converted.kind === "skip" || converted.kind === "invalid") {
        skipped++;
        continue;
      }
      const nextValue = converted.kind === "value" ? converted.value : null;
      changes.patches.push({ rowId, columnId: targetCol.id, value: nextValue });
      preview.set(`${rowId}:${targetCol.id}`, nextValue);
    }
  });

  return { changes, preview, skipped, mode: "copy", modes: ["copy"], target };
}

/** 采集源选区当前值快照，用于填充完成后原地切换模式时重算 */
export function snapshotRangeValues(
  rows: readonly RowData[],
  range: CellRange
): Map<string, CellValue> {
  const rowMap = new Map(rows.map(row => [row.id, row]));
  const snap = new Map<string, CellValue>();
  for (const rowId of range.rowIds) {
    const row = rowMap.get(rowId);
    for (const columnId of range.columnIds) {
      snap.set(`${rowId}:${columnId}`, cloneCellValue(row?.[columnId] ?? null));
    }
  }
  return snap;
}
