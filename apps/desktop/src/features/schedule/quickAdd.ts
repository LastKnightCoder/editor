/**
 * 快速添加的自然语言解析（纯函数，顶部输入框用）。
 *
 * 识别并从标题中摘除：
 * - 地点：`@市图书馆`（`@` 须在开头或空格后，到下一个空格为止）
 * - 日历：`#工作`（按日历名精确匹配，其次前缀匹配）
 * - 重复：每天 / 工作日 / 每周一、三 / 每月 15 号 / every day / weekdays / every mon,wed / monthly 15
 * - 日期 / 时间：见 utils/quickDateTime（未写日期时用当前选中日，重复规则未写日期时顺延到最近匹配日）；
 *   只有开始时间时默认 1 小时，结束早于开始按 1 小时
 * 没有时间 = 全天日程。
 */

import type { CalendarEventRecurrence } from "@/types";
import {
  dayStart,
  extractDateTime,
  extractRecurrence,
  matchQuickText,
  removeQuickText,
  type QuickRecurrenceMatch,
} from "@/utils/quickDateTime";

export interface QuickAddCalendar {
  id: number;
  title: string;
}

export interface QuickAddResult {
  title: string;
  /** 日期（本地 0 点时间戳） */
  date: number;
  /** 分钟数；null = 全天 */
  startTime: number | null;
  endTime: number | null;
  calendarId: number | null;
  location: string | null;
  recurrence: CalendarEventRecurrence | null;
  /** 解析命中的片段（输入框下方回显） */
  hints: { date?: string; time?: string; calendar?: string; recurrence?: string };
}

/** 摘出 `#日历` 标签（按日历名精确匹配，其次前缀匹配）；匹配不到的标签原样留在文本里 */
export function extractCalendarTag(
  input: string,
  calendars: QuickAddCalendar[]
): { rest: string; calendarId: number | null; hint?: string } {
  const tag = matchQuickText(input, /[#＃](\S+)/);
  if (!tag) return { rest: input, calendarId: null };
  const name = tag[1];
  const found =
    calendars.find(c => c.title === name) ?? calendars.find(c => c.title.startsWith(name));
  if (!found) return { rest: input, calendarId: null };
  return { rest: removeQuickText(input, tag), calendarId: found.id, hint: found.title };
}

/** 摘出 `@地点`；邮箱里的 @ 前面不是空白，不会被误认 */
export function extractLocationTag(input: string): { rest: string; location: string | null } {
  const tag = input.match(/(^|\s)[@＠](\S+)/);
  if (!tag) return { rest: input, location: null };
  return { rest: input.replace(tag[0], tag[1] || " "), location: tag[2] };
}

function alignStartDateToRecurrence(baseTs: number, rec: QuickRecurrenceMatch): number {
  const base = new Date(baseTs);
  base.setHours(0, 0, 0, 0);
  if (rec.type === "weekdays") {
    const dow = base.getDay();
    if (dow === 6) base.setDate(base.getDate() + 2);
    else if (dow === 0) base.setDate(base.getDate() + 1);
    return base.getTime();
  }
  if (rec.type === "weekly" && rec.weekdays?.length) {
    const allowed = new Set(rec.weekdays);
    for (let offset = 0; offset < 7; offset++) {
      const candidate = new Date(base);
      candidate.setDate(candidate.getDate() + offset);
      if (allowed.has(candidate.getDay())) return candidate.getTime();
    }
  }
  if (rec.type === "monthly" && rec.monthDay != null) {
    const clampDay = (y: number, m: number) =>
      Math.min(rec.monthDay!, new Date(y, m + 1, 0).getDate());
    const thisMonthDay = clampDay(base.getFullYear(), base.getMonth());
    if (base.getDate() <= thisMonthDay) {
      return new Date(base.getFullYear(), base.getMonth(), thisMonthDay).getTime();
    }
    const nextMonth = new Date(base.getFullYear(), base.getMonth() + 1, 1);
    return new Date(
      nextMonth.getFullYear(),
      nextMonth.getMonth(),
      clampDay(nextMonth.getFullYear(), nextMonth.getMonth())
    ).getTime();
  }
  return base.getTime();
}

export function parseQuickAdd(
  input: string,
  options: { baseDate: number; now?: Date; calendars: QuickAddCalendar[] }
): QuickAddResult {
  const { rest: withoutLocation, location } = extractLocationTag(input);
  const {
    rest: withoutCalendar,
    calendarId,
    hint: calendarHint,
  } = extractCalendarTag(` ${withoutLocation} `, options.calendars);
  const rec = extractRecurrence(withoutCalendar);

  const dt = extractDateTime(rec.rest, options.now ?? new Date());
  const { startTime } = dt;
  const endTime =
    startTime === null
      ? null
      : dt.endTime !== null && dt.endTime > startTime
        ? dt.endTime
        : Math.min(startTime + 60, 24 * 60 - 1);

  const baseDay = dayStart(new Date(options.baseDate));
  const date =
    dt.date ?? (rec.recurrence ? alignStartDateToRecurrence(baseDay, rec.recurrence) : baseDay);

  const recurrence: CalendarEventRecurrence | null = rec.recurrence
    ? {
        type: rec.recurrence.type,
        interval: 1,
        ...(rec.recurrence.weekdays ? { weekdays: rec.recurrence.weekdays } : {}),
        ...(rec.recurrence.monthDay != null ? { monthDay: rec.recurrence.monthDay } : {}),
      }
    : null;

  return {
    title: dt.rest.replace(/\s+/g, " ").trim(),
    date,
    startTime,
    endTime,
    calendarId,
    location,
    recurrence,
    hints: {
      ...dt.hints,
      ...(calendarHint ? { calendar: calendarHint } : {}),
      ...(rec.hint ? { recurrence: rec.hint } : {}),
    },
  };
}
