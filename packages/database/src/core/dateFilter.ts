import { startOfWeek } from "@tau/shared/calendar-utils";
import type { FilterGroup } from "../types";

export type RelativeDatePreset =
  | "today"
  | "yesterday"
  | "tomorrow"
  | "thisWeek"
  | "lastWeek"
  | "nextWeek"
  | "thisMonth"
  | "lastMonth"
  | "nextMonth"
  | "thisYear";

export type RelativeDateDirection = "past" | "next";
export type RelativeDateUnit = "day" | "week" | "month";

export type RelativeDateFilterValue =
  | { kind: "relative"; preset: RelativeDatePreset }
  | {
      kind: "relative";
      direction: RelativeDateDirection;
      amount: number;
      unit: RelativeDateUnit;
    };

export type DateCompareOp = "is" | "before" | "after" | "onOrAfter" | "onOrBefore";

export const RELATIVE_DATE_PRESETS: readonly RelativeDatePreset[] = [
  "today",
  "yesterday",
  "tomorrow",
  "thisWeek",
  "lastWeek",
  "nextWeek",
  "thisMonth",
  "lastMonth",
  "nextMonth",
  "thisYear",
];

export const QUICK_ROLLING_DATE_OPTIONS: readonly {
  direction: RelativeDateDirection;
  amount: number;
  unit: RelativeDateUnit;
}[] = [
  { direction: "past", amount: 7, unit: "day" },
  { direction: "past", amount: 30, unit: "day" },
  { direction: "next", amount: 7, unit: "day" },
  { direction: "next", amount: 30, unit: "day" },
];

export const DEFAULT_RELATIVE_DATE_VALUE: RelativeDateFilterValue = {
  kind: "relative",
  preset: "today",
};

const PRESET_SET = new Set<string>(RELATIVE_DATE_PRESETS);

export function isRelativeDateFilterValue(value: unknown): value is RelativeDateFilterValue {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind !== "relative") return false;
  if ("preset" in candidate)
    return typeof candidate.preset === "string" && PRESET_SET.has(candidate.preset);
  return (
    (candidate.direction === "past" || candidate.direction === "next") &&
    typeof candidate.amount === "number" &&
    Number.isFinite(candidate.amount) &&
    candidate.amount >= 1 &&
    (candidate.unit === "day" || candidate.unit === "week" || candidate.unit === "month")
  );
}

export function isQuickRollingDateValue(value: RelativeDateFilterValue): boolean {
  if ("preset" in value) return false;
  return QUICK_ROLLING_DATE_OPTIONS.some(
    item =>
      item.direction === value.direction && item.amount === value.amount && item.unit === value.unit
  );
}

/** 本地时区自然日起点 00:00:00.000 */
export function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
}

/** 本地时区自然日终点 23:59:59.999 */
export function endOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime();
}

/** 本地时区自然日键 YYYY-MM-DD */
export function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 距离下一个本地午夜的毫秒数 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 100);
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}

function addLocalDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

function addLocalMonths(base: Date, months: number): Date {
  const targetYear = base.getFullYear();
  const targetMonth = base.getMonth() + months;
  const maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
  return new Date(targetYear, targetMonth, Math.min(base.getDate(), maxDay));
}

/** 将筛选值（动态相对日期或绝对日期对象/时间戳）解析为本地自然日闭区间 [start, end] */
export function resolveDateFilterBounds(
  filterValue: unknown,
  now: Date = new Date()
): { start: number; end: number } | null {
  if (filterValue === null || filterValue === undefined) return null;

  if (isRelativeDateFilterValue(filterValue)) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if ("preset" in filterValue) {
      switch (filterValue.preset) {
        case "today":
          return { start: startOfLocalDay(today), end: endOfLocalDay(today) };
        case "yesterday": {
          const d = addLocalDays(today, -1);
          return { start: startOfLocalDay(d), end: endOfLocalDay(d) };
        }
        case "tomorrow": {
          const d = addLocalDays(today, 1);
          return { start: startOfLocalDay(d), end: endOfLocalDay(d) };
        }
        case "thisWeek": {
          const mon = startOfWeek(today);
          const sun = addLocalDays(mon, 6);
          return { start: startOfLocalDay(mon), end: endOfLocalDay(sun) };
        }
        case "lastWeek": {
          const mon = addLocalDays(startOfWeek(today), -7);
          const sun = addLocalDays(mon, 6);
          return { start: startOfLocalDay(mon), end: endOfLocalDay(sun) };
        }
        case "nextWeek": {
          const mon = addLocalDays(startOfWeek(today), 7);
          const sun = addLocalDays(mon, 6);
          return { start: startOfLocalDay(mon), end: endOfLocalDay(sun) };
        }
        case "thisMonth": {
          const first = new Date(today.getFullYear(), today.getMonth(), 1);
          const last = new Date(today.getFullYear(), today.getMonth() + 1, 0);
          return { start: startOfLocalDay(first), end: endOfLocalDay(last) };
        }
        case "lastMonth": {
          const first = new Date(today.getFullYear(), today.getMonth() - 1, 1);
          const last = new Date(today.getFullYear(), today.getMonth(), 0);
          return { start: startOfLocalDay(first), end: endOfLocalDay(last) };
        }
        case "nextMonth": {
          const first = new Date(today.getFullYear(), today.getMonth() + 1, 1);
          const last = new Date(today.getFullYear(), today.getMonth() + 2, 0);
          return { start: startOfLocalDay(first), end: endOfLocalDay(last) };
        }
        case "thisYear": {
          const first = new Date(today.getFullYear(), 0, 1);
          const last = new Date(today.getFullYear(), 11, 31);
          return { start: startOfLocalDay(first), end: endOfLocalDay(last) };
        }
      }
    }

    const amount = Math.min(999, Math.max(1, Math.floor(filterValue.amount)));
    if (filterValue.unit === "day") {
      if (filterValue.direction === "past") {
        const start = addLocalDays(today, -(amount - 1));
        return { start: startOfLocalDay(start), end: endOfLocalDay(today) };
      }
      const end = addLocalDays(today, amount - 1);
      return { start: startOfLocalDay(today), end: endOfLocalDay(end) };
    }
    if (filterValue.unit === "week") {
      const days = amount * 7;
      if (filterValue.direction === "past") {
        const start = addLocalDays(today, -(days - 1));
        return { start: startOfLocalDay(start), end: endOfLocalDay(today) };
      }
      const end = addLocalDays(today, days - 1);
      return { start: startOfLocalDay(today), end: endOfLocalDay(end) };
    }
    // unit === "month"：按自然日历月偏移，含今天
    if (filterValue.direction === "past") {
      const start = addLocalDays(addLocalMonths(today, -amount), 1);
      return { start: startOfLocalDay(start), end: endOfLocalDay(today) };
    }
    const end = addLocalDays(addLocalMonths(today, amount), -1);
    return { start: startOfLocalDay(today), end: endOfLocalDay(end) };
  }

  // 兼容旧版绝对日期对象 { start, end } 或裸时间戳
  const ts =
    typeof filterValue === "number"
      ? filterValue
      : typeof filterValue === "object" &&
          filterValue !== null &&
          "start" in filterValue &&
          typeof (filterValue as { start: unknown }).start === "number"
        ? (filterValue as { start: number }).start
        : null;
  if (ts === null || !Number.isFinite(ts)) return null;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return null;
  return { start: startOfLocalDay(date), end: endOfLocalDay(date) };
}

/** 单时间戳与日期筛选条件的自然日比较 */
export function matchDateTimestamp(
  cellTs: number | null | undefined,
  op: DateCompareOp,
  filterValue: unknown,
  now: Date = new Date()
): boolean {
  if (typeof cellTs !== "number" || !Number.isFinite(cellTs)) return false;
  const bounds = resolveDateFilterBounds(filterValue, now);
  if (!bounds) return false;
  const cellDate = new Date(cellTs);
  if (Number.isNaN(cellDate.getTime())) return false;
  const cellDayStart = startOfLocalDay(cellDate);
  const cellDayEnd = endOfLocalDay(cellDate);

  switch (op) {
    case "is":
      return cellDayStart <= bounds.end && cellDayEnd >= bounds.start;
    case "before":
      return cellDayEnd < bounds.start;
    case "onOrBefore":
      return cellDayStart <= bounds.end;
    case "after":
      return cellDayStart > bounds.end;
    case "onOrAfter":
      return cellDayEnd >= bounds.start;
  }
}

/** 区间日期单元格（start/end）与日期筛选条件的自然日比较；is 采用区间重叠判定 */
export function matchDateRange(
  cellStart: number | null | undefined,
  cellEnd: number | null | undefined,
  op: DateCompareOp,
  filterValue: unknown,
  now: Date = new Date()
): boolean {
  const validStart = typeof cellStart === "number" && Number.isFinite(cellStart) ? cellStart : null;
  const validEnd = typeof cellEnd === "number" && Number.isFinite(cellEnd) ? cellEnd : null;
  if (validStart === null && validEnd === null) return false;
  const rawStart = validStart ?? validEnd!;
  const rawEnd = validEnd ?? validStart!;
  const lo = Math.min(rawStart, rawEnd);
  const hi = Math.max(rawStart, rawEnd);

  const bounds = resolveDateFilterBounds(filterValue, now);
  if (!bounds) return false;

  const cellLo = startOfLocalDay(new Date(lo));
  const cellHi = endOfLocalDay(new Date(hi));

  switch (op) {
    case "is":
      return cellLo <= bounds.end && cellHi >= bounds.start;
    case "before":
      return cellHi < bounds.start;
    case "onOrBefore":
      return cellHi <= bounds.end;
    case "after":
      return cellLo > bounds.end;
    case "onOrAfter":
      return cellLo >= bounds.start;
  }
}

function formatShortMD(ts: number): string {
  const date = new Date(ts);
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${m}/${d}`;
}

/** 紧凑预览文本（收进值控件右侧或下拉项右侧），例如 "11/30–12/06"、"12/02"、"2026" */
export function formatDateFilterPreview(
  filterValue: unknown,
  operator?: string | null,
  now: Date = new Date()
): string {
  const bounds = resolveDateFilterBounds(filterValue, now);
  if (!bounds) return "";

  if (
    operator === "早于" ||
    operator === "不早于" ||
    operator === "开始日期早于" ||
    operator === "开始日期不早于" ||
    operator === "结束日期早于" ||
    operator === "结束日期不早于"
  ) {
    return formatShortMD(bounds.start);
  }
  if (
    operator === "晚于" ||
    operator === "不晚于" ||
    operator === "开始日期晚于" ||
    operator === "开始日期不晚于" ||
    operator === "结束日期晚于" ||
    operator === "结束日期不晚于"
  ) {
    return formatShortMD(bounds.end);
  }

  if (
    isRelativeDateFilterValue(filterValue) &&
    "preset" in filterValue &&
    filterValue.preset === "thisYear"
  ) {
    return String(new Date(bounds.start).getFullYear());
  }

  const startKey = localDayKey(new Date(bounds.start));
  const endKey = localDayKey(new Date(bounds.end));
  if (startKey === endKey) return formatShortMD(bounds.start);
  return `${formatShortMD(bounds.start)}–${formatShortMD(bounds.end)}`;
}

/** 递归检测筛选树中是否包含动态相对日期条件 */
export function hasRelativeDateFilter(group: FilterGroup | null | undefined): boolean {
  if (!group) return false;
  for (const child of group.children) {
    if (child.type === "group") {
      if (hasRelativeDateFilter(child)) return true;
    } else if (isRelativeDateFilterValue(child.value)) {
      return true;
    }
  }
  return false;
}
