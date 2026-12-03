import type PluginManager from "../../PluginManager";
import type { CellValue, ColumnDef, RowData, TimelineZoom } from "../../types";
import type { DatePluginConfig, DateValue } from "../../plugins/DatePlugin";
import { isFormulaCell } from "../../core/formula";

export const DAY_MS = 86_400_000;

export interface ZoomSpec {
  dayWidth: number;
  windowDays: number;
  leadDays: number;
  stepDays: number;
}

export const TIMELINE_ZOOM_SPECS: Record<TimelineZoom, ZoomSpec> = {
  day: { dayWidth: 38, windowDays: 36, leadDays: 6, stepDays: 14 },
  week: { dayWidth: 20, windowDays: 70, leadDays: 14, stepDays: 28 },
  month: { dayWidth: 10, windowDays: 140, leadDays: 21, stepDays: 60 },
  quarter: { dayWidth: 5, windowDays: 240, leadDays: 30, stepDays: 90 },
};

interface TimelineEndpoint {
  column: ColumnDef;
  field: "start" | "end";
  value: DateValue;
  ms: number;
}

export interface TimelineSpan {
  first: TimelineEndpoint;
  last: TimelineEndpoint | null;
  startMs: number;
  endMs: number | null;
  startDayMs: number;
  endDayMs: number;
  durationDays: number;
  isMilestone: boolean;
}

export interface TimelineMonthBand {
  key: string;
  year: number;
  month: number;
  startOffset: number;
  dayCount: number;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

export function addLocalDays(dayStartMs: number, deltaDays: number): number {
  const d = new Date(dayStartMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + deltaDays, 0, 0, 0, 0).getTime();
}

export function diffLocalDays(fromDayMs: number, toDayMs: number): number {
  const a = new Date(fromDayMs);
  const b = new Date(toDayMs);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / DAY_MS);
}

export function formatMonthDay(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

/** 从日期列或返回日期时间戳的公式列读取本地时间戳 */
function extractDateMs(
  raw: CellValue,
  field: "start" | "end",
  column: ColumnDef,
  pluginManager: PluginManager
): number | null {
  if (raw == null) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (isFormulaCell(raw)) {
    return typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : null;
  }
  if (typeof raw === "object" && ("start" in raw || "end" in raw)) {
    const dv = raw as DateValue;
    const picked = field === "end" ? dv.end : dv.start;
    return typeof picked === "number" && Number.isFinite(picked) ? picked : null;
  }
  const scalar = pluginManager.getPlugin(column.type)?.toScalar?.(raw, column);
  return typeof scalar === "number" && Number.isFinite(scalar) ? scalar : null;
}

/** 解析单行在时间轴上的区间或里程碑；无有效日期返回 null */
export function resolveTimelineSpan(
  row: RowData,
  startColumn: ColumnDef,
  endColumn: ColumnDef | undefined,
  pluginManager: PluginManager
): TimelineSpan | null {
  const endpoint = (column: ColumnDef, field: "start" | "end"): TimelineEndpoint | null => {
    const raw = row[column.id];
    const ms = extractDateMs(raw, field, column, pluginManager);
    if (ms === null) return null;
    const value =
      raw && typeof raw === "object" && "start" in raw
        ? (raw as DateValue)
        : { start: ms, end: ms };
    return { column, field, value, ms };
  };

  let start = endpoint(startColumn, "start");
  let end: TimelineEndpoint | null = null;
  if (endColumn && endColumn.id !== startColumn.id) {
    if (!start && (startColumn.config as DatePluginConfig)?.isRange)
      start = endpoint(startColumn, "end");
    end = (endColumn.config as DatePluginConfig)?.isRange
      ? (endpoint(endColumn, "end") ?? endpoint(endColumn, "start"))
      : endpoint(endColumn, "start");
  } else if ((startColumn.config as DatePluginConfig)?.isRange) {
    end = endpoint(startColumn, "end");
  }
  const first = start && end && start.ms > end.ms ? end : (start ?? end);
  if (!first) return null;
  const last = start && end ? (first === start ? end : start) : null;
  const startDayMs = startOfLocalDay(first.ms);
  const endDayMs = last ? startOfLocalDay(last.ms) : startDayMs;
  return {
    first,
    last,
    startMs: first.ms,
    endMs: last?.ms ?? null,
    startDayMs,
    endDayMs,
    durationDays: diffLocalDays(startDayMs, endDayMs) + 1,
    isMilestone: !last,
  };
}

export function isTimelineDateColumn(column: ColumnDef, plugins: PluginManager): boolean {
  return (
    plugins.hasCapability(column.type, "date") ||
    (column.type === "formula" && plugins.getValueType(column) === "date")
  );
}

export function canWriteTimelineColumn(column: ColumnDef): boolean {
  return column.type === "date" && !column.readonly;
}

export function canDragSpan(span: TimelineSpan, edge: TimelineDragEdge): boolean {
  return (
    (edge === "r" || canWriteTimelineColumn(span.first.column)) &&
    (edge === "l" || !span.last || canWriteTimelineColumn(span.last.column))
  );
}

/** 按锚点与缩放刻度构建时间窗口 */
export function buildTimelineWindow(anchorMs: number, zoom: TimelineZoom) {
  const spec = TIMELINE_ZOOM_SPECS[zoom];
  const anchorDay = startOfLocalDay(anchorMs);
  const windowStartMs = addLocalDays(anchorDay, -spec.leadDays);
  const totalDays = spec.windowDays;
  const windowEndMs = addLocalDays(windowStartMs, totalDays - 1);
  return { windowStartMs, windowEndMs, totalDays, dayWidth: spec.dayWidth };
}

/** 把连续天数归组为月份表头色带 */
export function buildMonthBands(windowStartMs: number, totalDays: number): TimelineMonthBand[] {
  const bands: TimelineMonthBand[] = [];
  for (let offset = 0; offset < totalDays; offset += 1) {
    const d = new Date(addLocalDays(windowStartMs, offset));
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const key = `${year}-${pad2(month)}`;
    const last = bands[bands.length - 1];
    if (last && last.key === key) {
      last.dayCount += 1;
    } else {
      bands.push({ key, year, month, startOffset: offset, dayCount: 1 });
    }
  }
  return bands;
}

export type TimelineDragEdge = "move" | "l" | "r";

/** 拖拽/缩放时的起止自然日计算（保证 startDayMs <= endDayMs） */
export function computeDraggedDays(
  orig: TimelineSpan,
  edge: TimelineDragEdge,
  deltaDays: number
): { startDayMs: number; endDayMs: number; durationDays: number } {
  // 双列中的范围各自保留另一端，预览与提交都必须停在该端点以内。
  if (orig.first.column.id !== orig.last?.column.id) {
    const boundDelta = (endpoint: TimelineEndpoint, delta: number) => {
      if (!(endpoint.column.config as DatePluginConfig)?.isRange) return delta;
      const opposite = endpoint.field === "start" ? endpoint.value.end : endpoint.value.start;
      if (opposite == null) return delta;
      const limit = diffLocalDays(endpoint.ms, opposite);
      return endpoint.field === "start" ? Math.min(delta, limit) : Math.max(delta, limit);
    };
    if (edge !== "r") deltaDays = boundDelta(orig.first, deltaDays);
    if (edge !== "l" && orig.last) deltaDays = boundDelta(orig.last, deltaDays);
  }
  if (orig.isMilestone || edge === "move") {
    const nextStart = addLocalDays(orig.startDayMs, deltaDays);
    const nextEnd = orig.isMilestone ? nextStart : addLocalDays(orig.endDayMs, deltaDays);
    return {
      startDayMs: nextStart,
      endDayMs: nextEnd,
      durationDays: orig.isMilestone ? 1 : Math.max(1, diffLocalDays(nextStart, nextEnd) + 1),
    };
  }
  if (edge === "l") {
    const candidate = addLocalDays(orig.startDayMs, deltaDays);
    const nextStart = Math.min(candidate, orig.endDayMs);
    return {
      startDayMs: nextStart,
      endDayMs: orig.endDayMs,
      durationDays: Math.max(1, diffLocalDays(nextStart, orig.endDayMs) + 1),
    };
  }
  const candidate = addLocalDays(orig.endDayMs, deltaDays);
  const nextEnd = Math.max(candidate, orig.startDayMs);
  return {
    startDayMs: orig.startDayMs,
    endDayMs: nextEnd,
    durationDays: Math.max(1, diffLocalDays(orig.startDayMs, nextEnd) + 1),
  };
}

/** 构造拖拽提交或「排入今天」时的单元格更新补丁 */
export function buildTimelineDateUpdates(
  orig: TimelineSpan | null,
  nextStartDayMs: number,
  nextEndDayMs: number,
  startColumn: ColumnDef,
  endColumn: ColumnDef | undefined,
  edge: TimelineDragEdge = "move"
): Array<{ columnId: string; value: DateValue }> {
  if (!orig) {
    if (!canWriteTimelineColumn(startColumn) || (endColumn && !canWriteTimelineColumn(endColumn)))
      return [];
    if (endColumn && endColumn.id !== startColumn.id) {
      return [
        { columnId: startColumn.id, value: { start: nextStartDayMs, end: nextStartDayMs } },
        { columnId: endColumn.id, value: { start: nextEndDayMs, end: nextEndDayMs } },
      ];
    }
    return [
      {
        columnId: startColumn.id,
        value: {
          start: nextStartDayMs,
          end: (startColumn.config as DatePluginConfig)?.isRange ? nextEndDayMs : nextStartDayMs,
        },
      },
    ];
  }

  if (!canDragSpan(orig, edge)) return [];
  const atDay = (dayMs: number, original: number) => {
    if (startOfLocalDay(original) === dayMs) return original;
    const date = new Date(original);
    const day = new Date(dayMs);
    return date.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
  };
  let first = atDay(nextStartDayMs, orig.first.ms);
  let last = orig.last ? atDay(nextEndDayMs, orig.last.ms) : first;
  if (edge === "l") first = Math.min(first, last);
  else last = Math.max(first, last);

  const updates = new Map<string, DateValue>();
  const write = (endpoint: TimelineEndpoint, ms: number) => {
    if (endpoint.ms === ms) return;
    const { column, field } = endpoint;
    if (!(column.config as DatePluginConfig)?.isRange) {
      updates.set(column.id, { start: ms, end: ms });
      return;
    }
    if (orig.first.column.id !== orig.last?.column.id) {
      if (field === "start" && endpoint.value.end !== null) ms = Math.min(ms, endpoint.value.end);
      if (field === "end" && endpoint.value.start !== null) ms = Math.max(ms, endpoint.value.start);
    }
    const value = { ...(updates.get(column.id) ?? endpoint.value), [field]: ms };
    updates.set(column.id, value);
  };
  if (edge !== "r") write(orig.first, first);
  if (orig.last && edge !== "l") write(orig.last, last);
  // 两列各自仍是独立日期范围，越过未参与绘图的端点时不能提交反向区间。
  for (const value of updates.values()) {
    if (value.start !== null && value.end !== null && value.start > value.end) return [];
  }
  return Array.from(updates, ([columnId, value]) => ({ columnId, value }));
}
