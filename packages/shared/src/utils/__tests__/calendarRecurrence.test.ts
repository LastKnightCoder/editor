import { describe, expect, it } from "vitest";
import { calendarOccurrencesInRange, shiftCalendarRecurrence } from "../calendarRecurrence";

const d = (y: number, m: number, day: number) => new Date(y, m - 1, day).getTime();
const fmt = (ts: number) => {
  const dt = new Date(ts);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
};

describe("calendarOccurrencesInRange", () => {
  it("supports monthly nth weekday (e.g. 2nd Tuesday of every month)", () => {
    const out = calendarOccurrencesInRange(
      { type: "monthly", interval: 1, startDate: d(2026, 1, 1), monthNth: 2, monthWeekday: 2 },
      d(2026, 1, 1),
      d(2026, 4, 30)
    ).map(fmt);
    expect(out).toEqual(["2026-01-13", "2026-02-10", "2026-03-10", "2026-04-14"]);
  });

  it("supports monthly last weekday (monthNth = -1, last Friday)", () => {
    const out = calendarOccurrencesInRange(
      { type: "monthly", interval: 1, startDate: d(2026, 1, 1), monthNth: -1, monthWeekday: 5 },
      d(2026, 1, 1),
      d(2026, 3, 31)
    ).map(fmt);
    expect(out).toEqual(["2026-01-30", "2026-02-27", "2026-03-27"]);
  });

  it("clamps monthDay=31 and yearly Feb 29 on short/non-leap months", () => {
    const monthly = calendarOccurrencesInRange(
      { type: "monthly", interval: 1, startDate: d(2026, 1, 31), monthDay: 31 },
      d(2026, 1, 1),
      d(2026, 4, 30)
    ).map(fmt);
    expect(monthly).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);

    const yearly = calendarOccurrencesInRange(
      { type: "yearly", interval: 1, startDate: d(2024, 2, 29), yearMonth: 2, yearDay: 29 },
      d(2024, 1, 1),
      d(2028, 12, 31)
    ).map(fmt);
    expect(yearly).toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  });

  it("respects maxOccurrences and endDate truncation", () => {
    const out = calendarOccurrencesInRange(
      {
        type: "weekdays",
        interval: 1,
        startDate: d(2026, 11, 30),
        maxOccurrences: 3,
      },
      d(2026, 11, 30),
      d(2026, 12, 10)
    ).map(fmt);
    expect(out).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
  });

  it("skips public holidays without shifting and includes makeup workdays in skip mode", () => {
    const holidays = new Set([1, 2, 3, 4, 5, 6, 7].map(day => d(2026, 10, day)));
    const workdays = new Set([d(2026, 10, 10)]); // 周六补班

    const weekdays = calendarOccurrencesInRange(
      { type: "weekdays", interval: 1, startDate: d(2026, 9, 30), excludeHolidays: true },
      d(2026, 9, 30),
      d(2026, 10, 12),
      holidays,
      { holidayBehavior: "skip", workdays }
    ).map(fmt);
    expect(weekdays).toEqual([
      "2026-09-30",
      "2026-10-08",
      "2026-10-09",
      "2026-10-10",
      "2026-10-12",
    ]);

    const weeklyTue = calendarOccurrencesInRange(
      {
        type: "weekly",
        interval: 1,
        weekdays: [2],
        startDate: d(2026, 9, 29),
        excludeHolidays: true,
        maxOccurrences: 2,
      },
      d(2026, 9, 29),
      d(2026, 10, 25),
      holidays,
      { holidayBehavior: "skip", workdays }
    ).map(fmt);
    // 10/06 落在国庆假期直接跳过且不计入 maxOccurrences，第 2 次正常落在 10/13
    expect(weeklyTue).toEqual(["2026-09-29", "2026-10-13"]);
  });
});

describe("日期改期保持重复选择器与目标一致", () => {
  it.each([
    [
      { type: "weekly", interval: 1, weekdays: [1, 3] },
      d(2026, 6, 1),
      d(2026, 6, 2),
      ["2026-06-02", "2026-06-04"],
    ],
    [
      { type: "monthly", interval: 1, monthDay: 31 },
      d(2026, 1, 31),
      d(2026, 2, 2),
      ["2026-02-02", "2026-03-02"],
    ],
    [
      { type: "monthly", interval: 1, monthNth: -1, monthWeekday: 5 },
      d(2026, 1, 30),
      d(2026, 1, 31),
      ["2026-01-31", "2026-02-28"],
    ],
    [
      { type: "yearly", interval: 1, yearMonth: 2, yearDay: 29 },
      d(2024, 2, 29),
      d(2024, 3, 1),
      ["2024-03-01", "2025-03-01"],
    ],
  ] as const)("%o 的改期实例仍出现在目标日", (rule, from, to, expected) => {
    const moved = shiftCalendarRecurrence(
      { ...rule, weekdays: "weekdays" in rule ? [...rule.weekdays] : undefined },
      from,
      to
    );
    const out = calendarOccurrencesInRange(
      { ...moved, startDate: to, maxOccurrences: 2 },
      to,
      d(2028, 12, 31)
    ).map(fmt);
    expect(out).toEqual(expected);
  });
  it("工作日不能整体移到周末，要求调用方选择单次例外或新规则", () => {
    expect(() =>
      shiftCalendarRecurrence({ type: "weekdays", interval: 1 }, d(2026, 6, 5), d(2026, 6, 6))
    ).toThrow("CALENDAR_RECURRENCE_DATE_CONFLICT");
  });
});
