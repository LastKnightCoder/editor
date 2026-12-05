import type { TodoRecurrenceDay } from "../../types";

export function getStartOfDayTimestamp(value: number | Date): number {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function getTodayNormalized(): number {
  return getStartOfDayTimestamp(Date.now());
}

export function summarizeRecurrenceDays(days: TodoRecurrenceDay[]): TodoRecurrenceDay | null {
  if (days.length === 0) return null;
  return {
    ...days[0],
    completedAt: days.every(day => day.completedAt != null)
      ? Math.max(...days.map(day => day.completedAt ?? 0))
      : null,
    skipped: days.every(day => day.skipped),
  };
}

export type HeatmapCell = {
  date: number;
  status: "completed" | "skipped" | "missed" | "upcoming";
};

export function buildRecurringHeatmap(days: TodoRecurrenceDay[], today: number): HeatmapCell[] {
  const byDate = new Map<number, TodoRecurrenceDay[]>();
  for (const day of days) {
    const entries = byDate.get(day.scheduledDate) ?? [];
    entries.push(day);
    byDate.set(day.scheduledDate, entries);
  }
  return [...byDate]
    .sort(([left], [right]) => left - right)
    .map(([date, entries]) => {
      const state = summarizeRecurrenceDays(entries);
      return {
        date,
        status:
          state?.completedAt != null
            ? "completed"
            : state?.skipped
              ? "skipped"
              : date < today
                ? "missed"
                : "upcoming",
      };
    });
}
