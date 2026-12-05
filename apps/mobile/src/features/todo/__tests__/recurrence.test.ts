import { describe, expect, it } from "vitest";
import type { TodoRecurrenceDay } from "../../../types";
import { buildRecurringHeatmap, summarizeRecurrenceDays } from "../recurrence";

const day = (date: number) => new Date(2026, 9, date).getTime();
const occurrence = (date: number, patch: Partial<TodoRecurrenceDay> = {}): TodoRecurrenceDay => ({
  recurrenceId: 1,
  scheduledDate: day(date),
  originalScheduledDate: day(date),
  completedAt: null,
  skipped: false,
  ...patch,
});

describe("后端周期实例的显示契约", () => {
  it("跳过的日期仍保留在热力图中，并区分未完成与已完成", () => {
    expect(
      buildRecurringHeatmap(
        [
          occurrence(1, { skipped: true }),
          occurrence(2),
          occurrence(3, { completedAt: 123 }),
          occurrence(4),
        ],
        day(4)
      )
    ).toEqual([
      { date: day(1), status: "skipped" },
      { date: day(2), status: "missed" },
      { date: day(3), status: "completed" },
      { date: day(4), status: "upcoming" },
    ]);
  });

  it("同日多个实例未全部完成时不能把整日标为完成", () => {
    const completed = occurrence(1, { completedAt: 123 });
    expect(summarizeRecurrenceDays([completed, occurrence(1)])?.completedAt).toBeNull();
    expect(
      summarizeRecurrenceDays([completed, occurrence(1, { completedAt: 456 })])?.completedAt
    ).toBe(456);
    expect(summarizeRecurrenceDays([])).toBeNull();
  });
});
