import type { RowData } from "../../types";

export interface CalendarWeekEvent {
  id: string;
  title: string;
  startDate: number;
  endDate: number | null;
  color: string;
  rowData: RowData;
}

export interface WeekDayCell {
  colIndex: number;
  date: Date;
  startMs: number;
  endMs: number;
  /** 1=周一 .. 7=周日，与 calendar.weekday.short.* 词条序号一致 */
  isoWeekday: number;
  dateNum: number;
  mdLabel: string;
  isWeekend: boolean;
  isToday: boolean;
}

interface WeekSpanItem {
  event: CalendarWeekEvent;
  startCol: number;
  endCol: number;
  lane: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

const DAY_MS = 86_400_000;
const pad2 = (n: number) => String(n).padStart(2, "0");

export function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

export function getIsoWeekNumber(date: Date): number {
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  return Math.ceil(((utc.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
}

/** 根据锚点日期与周起始日（1=周一, 0=周日）生成 7 天网格 */
export function getWeekDays(
  anchorMs: number,
  weekStartsOn: 0 | 1 = 1,
  nowMs: number = Date.now()
): WeekDayCell[] {
  const anchor = new Date(anchorMs);
  const dow = anchor.getDay(); // 0=Sun..6=Sat
  const diff = weekStartsOn === 1 ? (dow === 0 ? -6 : 1 - dow) : -dow;
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + diff);
  const todayStart = startOfLocalDay(nowMs);

  return Array.from({ length: 7 }, (_, colIndex) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + colIndex);
    const startMs = d.getTime();
    const endMs = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1;
    const jsDow = d.getDay();
    const isoWeekday = jsDow === 0 ? 7 : jsDow;
    return {
      colIndex,
      date: d,
      startMs,
      endMs,
      isoWeekday,
      dateNum: d.getDate(),
      mdLabel: `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`,
      isWeekend: jsDow === 0 || jsDow === 6,
      isToday: startMs === todayStart,
    };
  });
}

/** 把本周重叠事件拆分为顶部跨天条带（spans）与各天单日列表（byDay） */
export function partitionWeekEvents(
  events: CalendarWeekEvent[],
  weekDays: WeekDayCell[]
): { spans: WeekSpanItem[]; byDay: CalendarWeekEvent[][] } {
  const weekStart = weekDays[0].startMs;
  const weekEnd = weekDays[6].endMs;
  const byDay: CalendarWeekEvent[][] = Array.from({ length: 7 }, () => []);
  const rawSpans: Omit<WeekSpanItem, "lane">[] = [];

  for (const event of events) {
    const rawStart = event.startDate;
    const rawEnd = event.endDate ?? event.startDate;
    const startMs = Math.min(rawStart, rawEnd);
    const endMs = Math.max(rawStart, rawEnd);
    if (endMs < weekStart || startMs > weekEnd) continue;

    const startDayMs = startOfLocalDay(startMs);
    const endDayMs = startOfLocalDay(endMs);
    const isMultiDay = endDayMs > startDayMs;

    if (!isMultiDay) {
      const col = weekDays.findIndex(day => startDayMs === day.startMs);
      if (col >= 0) byDay[col].push(event);
      continue;
    }

    const startCol = Math.max(
      0,
      weekDays.findIndex(day => day.endMs >= startMs)
    );
    let endCol = 6;
    for (let i = 6; i >= 0; i -= 1) {
      if (weekDays[i].startMs <= endMs) {
        endCol = i;
        break;
      }
    }
    rawSpans.push({
      event,
      startCol,
      endCol,
      continuesBefore: startMs < weekStart,
      continuesAfter: endMs > weekEnd,
    });
  }

  for (const list of byDay) {
    list.sort((a, b) => a.startDate - b.startDate);
  }

  // 跨天条带按起点排序后贪心分配行轨道
  rawSpans.sort((a, b) => a.startCol - b.startCol || b.endCol - a.endCol);
  const laneEnds: number[] = [];
  const spans: WeekSpanItem[] = rawSpans.map(item => {
    let lane = laneEnds.findIndex(end => end < item.startCol);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(item.endCol);
    } else {
      laneEnds[lane] = item.endCol;
    }
    return { ...item, lane };
  });

  return { spans, byDay };
}

interface TimedEventSlot {
  event: CalendarWeekEvent;
  start: number;
  end: number;
  lane: number;
  laneCount: number;
}

const clockMinutes = (ms: number) => {
  const date = new Date(ms);
  return date.getHours() * 60 + date.getMinutes();
};

/** 相互重叠的一组时段共享列宽，相邻但不重叠的时段可以复用轨道。 */
export function layoutTimedEvents(events: CalendarWeekEvent[]): TimedEventSlot[] {
  const slots = events
    .map(event => {
      const start = clockMinutes(event.startDate);
      const end =
        event.endDate != null && event.endDate > event.startDate
          ? clockMinutes(event.endDate)
          : start + 60;
      return {
        event,
        start,
        end: Math.min(1440, Math.max(start + 30, end)),
        lane: 0,
        laneCount: 1,
      };
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let clusterStart = 0;
  let clusterEnd = 0;
  const laneEnds: number[] = [];
  const finishCluster = (end: number) => {
    for (let index = clusterStart; index < end; index++) slots[index].laneCount = laneEnds.length;
    clusterStart = end;
    laneEnds.length = 0;
  };
  slots.forEach((slot, index) => {
    if (slot.start >= clusterEnd) finishCluster(index);
    let lane = laneEnds.findIndex(end => end <= slot.start);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = slot.end;
    slot.lane = lane;
    clusterEnd = Math.max(clusterEnd, slot.end);
  });
  finishCluster(slots.length);
  return slots;
}
