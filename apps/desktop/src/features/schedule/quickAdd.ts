/**
 * 快速添加的自然语言解析（纯函数，右栏输入框用）。
 *
 * 识别并从标题中摘除：
 * - 日历：`#工作`（按日历名精确匹配，其次前缀匹配）
 * - 地点：`@市图书馆`（`@` 须在开头或空格后，到下一个空格为止）
 * - 日期 / 时间：见 utils/quickDateTime（未写日期时用当前选中日）；
 *   只有开始时间时默认 1 小时，结束早于开始按 1 小时
 * 没有时间 = 全天日程。
 */

import { dayStart, extractDateTime } from "@/utils/quickDateTime";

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
  /** 解析命中的片段（输入框下方回显） */
  hints: { date?: string; time?: string; calendar?: string };
}

/** 摘出 `#日历` 标签（按日历名精确匹配，其次前缀匹配）；匹配不到的标签原样留在文本里 */
export function extractCalendarTag(
  input: string,
  calendars: QuickAddCalendar[]
): { rest: string; calendarId: number | null; hint?: string } {
  const tag = input.match(/[#＃](\S+)/);
  if (!tag) return { rest: input, calendarId: null };
  const name = tag[1];
  const found =
    calendars.find(c => c.title === name) ?? calendars.find(c => c.title.startsWith(name));
  if (!found) return { rest: input, calendarId: null };
  return { rest: input.replace(tag[0], " "), calendarId: found.id, hint: found.title };
}

/** 摘出 `@地点`；邮箱里的 @ 前面不是空白，不会被误认 */
export function extractLocationTag(input: string): { rest: string; location: string | null } {
  const tag = input.match(/(^|\s)[@＠](\S+)/);
  if (!tag) return { rest: input, location: null };
  return { rest: input.replace(tag[0], tag[1] || " "), location: tag[2] };
}

export function parseQuickAdd(
  input: string,
  options: { baseDate: number; now?: Date; calendars: QuickAddCalendar[] }
): QuickAddResult {
  const { rest: withoutLocation, location } = extractLocationTag(input);
  const {
    rest,
    calendarId,
    hint: calendarHint,
  } = extractCalendarTag(` ${withoutLocation} `, options.calendars);

  const dt = extractDateTime(rest, options.now ?? new Date());
  const { startTime } = dt;
  const endTime =
    startTime === null
      ? null
      : dt.endTime !== null && dt.endTime > startTime
        ? dt.endTime
        : Math.min(startTime + 60, 24 * 60 - 1);

  return {
    title: dt.rest.replace(/\s+/g, " ").trim(),
    date: dt.date ?? dayStart(new Date(options.baseDate)),
    startTime,
    endTime,
    calendarId,
    location,
    hints: { ...dt.hints, ...(calendarHint ? { calendar: calendarHint } : {}) },
  };
}
