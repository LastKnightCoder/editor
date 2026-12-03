import { describe, expect, it } from "vitest";
import {
  getIsoWeekNumber,
  layoutTimedEvents,
  getWeekDays,
  partitionWeekEvents,
  type CalendarWeekEvent,
} from "../weekModel";

const day = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h, 0, 0, 0).getTime();

describe("日历周视图日期与事件切分", () => {
  it("按周一/周日两种周起始日生成 7 天并标出今天与周末", () => {
    // 2026-12-03 为周四
    const anchor = day(2026, 12, 3);
    const monWeek = getWeekDays(anchor, 1, anchor);
    expect(monWeek).toHaveLength(7);
    expect(monWeek[0].mdLabel).toBe("11/30");
    expect(monWeek[6].mdLabel).toBe("12/06");
    expect(monWeek[3].isToday).toBe(true);
    expect(monWeek[5].isWeekend).toBe(true);
    expect(monWeek[6].isWeekend).toBe(true);
    expect(getIsoWeekNumber(monWeek[0].date)).toBe(49);

    const sunWeek = getWeekDays(anchor, 0, anchor);
    expect(sunWeek[0].mdLabel).toBe("11/29");
    expect(sunWeek[6].mdLabel).toBe("12/05");
    expect(sunWeek[4].isToday).toBe(true);
  });

  it("重叠事件各占一列，重叠组以外的事件恢复整列宽度", () => {
    const event = (id: string, start: number, end: number): CalendarWeekEvent => ({
      id,
      title: id,
      rowData: { id },
      color: "",
      startDate: day(2026, 12, 3, start),
      endDate: day(2026, 12, 3, end),
    });
    const slots = layoutTimedEvents([
      event("a", 9, 11),
      event("b", 9, 10),
      event("c", 10, 12),
      event("d", 12, 13),
    ]);
    expect(slots.map(slot => [slot.event.id, slot.lane, slot.laneCount])).toEqual([
      ["a", 0, 2],
      ["b", 1, 2],
      ["c", 1, 2],
      ["d", 0, 1],
    ]);
  });

  it("跨天事件裁剪到本周起止并分轨道，单日事件归入对应星期列", () => {
    const anchor = day(2026, 12, 3);
    const weekDays = getWeekDays(anchor, 1, anchor);
    const events: CalendarWeekEvent[] = [
      // 跨出本周前后（11/28 -> 12/08），应裁剪为 0..6 且两端标记延续
      {
        id: "span-all",
        title: "跨两周迭代",
        startDate: day(2026, 11, 28),
        endDate: day(2026, 12, 8),
        color: "var(--tau-accent)",
        rowData: { id: "span-all" },
      },
      // 周二到周四（12/01 -> 12/03），与上一条重叠，应排到 lane 1
      {
        id: "span-mid",
        title: "评审周",
        startDate: day(2026, 12, 1),
        endDate: day(2026, 12, 3),
        color: "var(--tau-accent)",
        rowData: { id: "span-mid" },
      },
      // 周四单日事件，按时间升序归到 col 3
      {
        id: "single-pm",
        title: "下午评审",
        startDate: day(2026, 12, 3, 15),
        endDate: day(2026, 12, 3, 16),
        color: "var(--tau-accent)",
        rowData: { id: "single-pm" },
      },
      {
        id: "single-am",
        title: "上午同步",
        startDate: day(2026, 12, 3, 9),
        endDate: day(2026, 12, 3, 10),
        color: "var(--tau-accent)",
        rowData: { id: "single-am" },
      },
      // 不在本周内应被忽略
      {
        id: "outside",
        title: "下周事项",
        startDate: day(2026, 12, 10),
        endDate: day(2026, 12, 10),
        color: "var(--tau-accent)",
        rowData: { id: "outside" },
      },
    ];

    const { spans, byDay } = partitionWeekEvents(events, weekDays);
    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({
      startCol: 0,
      endCol: 6,
      lane: 0,
      continuesBefore: true,
      continuesAfter: true,
    });
    expect(spans[1]).toMatchObject({
      startCol: 1,
      endCol: 3,
      lane: 1,
      continuesBefore: false,
      continuesAfter: false,
    });
    expect(byDay[3].map(e => e.id)).toEqual(["single-am", "single-pm"]);
    expect(byDay.flat().some(e => e.id === "outside")).toBe(false);
  });
});
