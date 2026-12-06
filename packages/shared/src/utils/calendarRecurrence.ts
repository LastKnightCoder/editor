export interface CalendarRecurrenceRule {
  type: string;
  interval: number;
  startDate: number;
  endDate?: number | null;
  maxOccurrences?: number | null;
  weekdays?: number[] | null;
  monthDay?: number | null;
  /** 每月第 N 个周几（1..4）或最后一个周几（-1），与 monthWeekday 配合使用 */
  monthNth?: number | null;
  /** 0=周日..6=周六，与 monthNth 配合使用 */
  monthWeekday?: number | null;
  yearMonth?: number | null;
  yearDay?: number | null;
  excludeHolidays?: boolean;
}

const dayOrdinal = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
const lastDay = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();

export function calendarDayDifference(from: number, to: number): number {
  return dayOrdinal(new Date(to)) - dayOrdinal(new Date(from));
}

export function addCalendarDays(timestamp: number, days: number): number {
  const date = new Date(timestamp);
  date.setDate(date.getDate() + days);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

type EventRecurrencePattern = Omit<CalendarRecurrenceRule, "startDate">;

export function sameCalendarRecurrencePattern(
  a: EventRecurrencePattern,
  b: EventRecurrencePattern
): boolean {
  const pattern = (rule: EventRecurrencePattern) =>
    JSON.stringify([
      rule.type,
      [...(rule.weekdays ?? [])].sort((x, y) => x - y),
      rule.monthDay ?? null,
      rule.monthNth ?? null,
      rule.monthWeekday ?? null,
      rule.yearMonth ?? null,
      rule.yearDay ?? null,
    ]);
  return pattern(a) === pattern(b);
}

/** 改期保留频率与间隔，将未手工改变的日期选择条件移到目标实例。 */
export function shiftCalendarRecurrence<T extends EventRecurrencePattern>(
  rule: T,
  from: number,
  to: number
): T {
  const next = { ...rule };
  const date = new Date(to);
  const delta = calendarDayDifference(from, to);
  if (!delta) return next;
  if (rule.type === "weekly") {
    next.weekdays = (rule.weekdays?.length ? rule.weekdays : [new Date(from).getDay()]).map(
      day => (((day + delta) % 7) + 7) % 7
    );
  } else if (rule.type === "monthly") {
    if (rule.monthNth != null && rule.monthWeekday != null) {
      next.monthWeekday = date.getDay();
      next.monthNth =
        rule.monthNth === -1 && date.getDate() + 7 > lastDay(date)
          ? -1
          : Math.ceil(date.getDate() / 7) > 4
            ? -1
            : Math.ceil(date.getDate() / 7);
    } else next.monthDay = date.getDate();
  } else if (rule.type === "yearly") {
    next.yearMonth = date.getMonth() + 1;
    next.yearDay = date.getDate();
  } else if (rule.type === "weekdays" && [0, 6].includes(date.getDay())) {
    throw new Error(
      "CALENDAR_RECURRENCE_DATE_CONFLICT: 工作日规则不能移到周末，请选择仅此日程或修改重复规则"
    );
  }
  return next;
}

function matchesMonthlyNth(date: Date, monthNth: number, monthWeekday: number): boolean {
  if (date.getDay() !== monthWeekday) return false;
  const dom = date.getDate();
  if (monthNth === -1) {
    return dom + 7 > lastDay(date);
  }
  if (monthNth >= 1 && monthNth <= 4) {
    return Math.ceil(dom / 7) === monthNth;
  }
  return false;
}

export interface CalendarOccurrencesOptions {
  /** shift = 顺延到下一工作日（待办周期默认）；skip = 跳过法定节假日（日程重复） */
  holidayBehavior?: "shift" | "skip";
  /** 调休补班日零点时间戳集合（skip 模式下纳入 weekdays 规则） */
  workdays?: Set<number>;
}

/** 规则锚定起始日；shift 模式顺延不改后续节奏，skip 模式直接跳过法定节假日且不计入次数上限。 */
export function calendarOccurrencesInRange(
  rule: CalendarRecurrenceRule,
  rangeStart: number,
  rangeEnd: number,
  holidays: Set<number> = new Set(),
  options?: CalendarOccurrencesOptions
): number[] {
  if (rangeEnd < rangeStart) return [];
  const behavior = options?.holidayBehavior ?? "shift";
  const workdays = options?.workdays;
  const windowStart = new Date(rangeStart);
  windowStart.setHours(0, 0, 0, 0);
  const start = new Date(rule.startDate);
  start.setHours(0, 0, 0, 0);
  const end = new Date(Math.min(rangeEnd, rule.endDate ?? rangeEnd));
  end.setHours(23, 59, 59, 999);
  const interval = Math.max(1, rule.interval || 1);
  const limit = Math.max(0, rule.maxOccurrences ?? Infinity);
  const result: number[] = [];
  let count = 0;
  const first = new Date(start);
  // 无限规则只扫描目标窗口；shift 顺延最多回看一年，skip 不跨日顺延，计次规则仍从锚点计数。
  if (rule.maxOccurrences == null && windowStart > first) {
    first.setTime(windowStart.getTime());
    if (rule.excludeHolidays && behavior === "shift") first.setDate(first.getDate() - 365);
    if (first < start) first.setTime(start.getTime());
  }
  for (const date = first; date <= end; date.setDate(date.getDate() + 1)) {
    const days = dayOrdinal(date) - dayOrdinal(start);
    let matches: boolean;
    switch (rule.type) {
      case "weekly": {
        const weeks = (days - date.getDay() + start.getDay()) / 7;
        matches =
          weeks % interval === 0 &&
          (rule.weekdays?.length ? rule.weekdays : [start.getDay()]).includes(date.getDay());
        break;
      }
      case "monthly": {
        const months =
          (date.getFullYear() - start.getFullYear()) * 12 + date.getMonth() - start.getMonth();
        const dayMatches =
          rule.monthNth != null && rule.monthWeekday != null
            ? matchesMonthlyNth(date, rule.monthNth, rule.monthWeekday)
            : date.getDate() === Math.min(rule.monthDay ?? start.getDate(), lastDay(date));
        matches = months % interval === 0 && dayMatches;
        break;
      }
      case "yearly":
        matches =
          (date.getFullYear() - start.getFullYear()) % interval === 0 &&
          date.getMonth() + 1 === (rule.yearMonth ?? start.getMonth() + 1) &&
          date.getDate() === Math.min(rule.yearDay ?? start.getDate(), lastDay(date));
        break;
      case "weekdays": {
        const ts = date.getTime();
        const dow = date.getDay();
        const isWorkday =
          rule.excludeHolidays && behavior === "skip"
            ? !holidays.has(ts) && (Boolean(workdays?.has(ts)) || (dow !== 0 && dow !== 6))
            : dow !== 0 && dow !== 6;
        matches = days % interval === 0 && isWorkday;
        break;
      }
      default:
        matches = days % interval === 0;
    }
    if (!matches) continue;
    if (rule.excludeHolidays && behavior === "skip" && holidays.has(date.getTime())) continue;
    if (++count > limit) break;
    const occurrence = new Date(date);
    if (rule.excludeHolidays && behavior === "shift") {
      for (let shifted = 0; shifted < 365; shifted++) {
        if (
          occurrence.getDay() !== 0 &&
          occurrence.getDay() !== 6 &&
          !holidays.has(occurrence.getTime())
        )
          break;
        occurrence.setDate(occurrence.getDate() + 1);
      }
    }
    const timestamp = occurrence.getTime();
    if (timestamp >= windowStart.getTime() && occurrence <= end && result.at(-1) !== timestamp) {
      result.push(timestamp);
    }
  }
  return result;
}

export function nextCalendarOccurrence(
  rule: CalendarRecurrenceRule,
  from: number,
  holidays?: Set<number>
): number | null {
  const nextDay = new Date(from);
  nextDay.setHours(0, 0, 0, 0);
  nextDay.setDate(nextDay.getDate() + 1);
  const end = new Date(Math.max(rule.startDate, nextDay.getTime()));
  end.setFullYear(end.getFullYear() + Math.max(1, rule.interval) + 1);
  return calendarOccurrencesInRange(rule, nextDay.getTime(), end.getTime(), holidays)[0] ?? null;
}
