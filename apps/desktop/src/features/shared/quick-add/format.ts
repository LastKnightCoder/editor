import type { Translator } from "@tau/i18n";
import type { QuickAddResult as TodoQuickAdd } from "@/features/todos/quickAdd";
import type { QuickAddResult as EventQuickAdd } from "@/features/schedule/quickAdd";
import { isDateOnlyTs, mondayFirstWeekdays } from "@/utils/dayWords";
import { dayWord } from "@/utils/date-format";
import type { QuickAddMessageKey } from "./i18n";

type Language = { locale: string; t: Translator<QuickAddMessageKey>["t"] };
const clock = (ts: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    ts
  );

function dateTime(ts: number, now: number, { t, locale }: Language): string {
  const date = dayWord(ts, now, locale);
  return isDateOnlyTs(ts) ? date : t("date.time", { date, time: clock(ts, locale) });
}
export function describeRecurrenceRule(
  recurrence: {
    type: string;
    weekdays?: number[] | null;
    monthDay?: number | null;
  },
  now: number,
  language: Language
): string {
  const { t, locale } = language;
  const start = new Date(now);
  switch (recurrence.type) {
    case "weekdays":
      return t("recurrence.weekdays");
    case "weekly": {
      const days = recurrence.weekdays?.length ? recurrence.weekdays : [start.getDay()];
      const sorted = mondayFirstWeekdays(days);
      const formatter = new Intl.DateTimeFormat(locale, {
        weekday: locale.startsWith("zh") ? "narrow" : "long",
      });
      const names = sorted.map(day => formatter.format(new Date(2026, 0, 4 + day)));
      return t("recurrence.weekly", {
        days: new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names),
      });
    }
    case "monthly":
      return t("recurrence.monthly", {
        day: (recurrence.monthDay ?? start.getDate()).toLocaleString(locale),
      });
    case "yearly":
      return t("recurrence.yearly", {
        date: new Intl.DateTimeFormat(locale, { month: "long", day: "numeric" }).format(now),
      });
    default:
      return t("recurrence.daily");
  }
}

export function describeTodoQuickAdd(
  parsed: TodoQuickAdd,
  now: number,
  language: Language
): string {
  const { t, locale } = language;
  if (parsed.schedule) {
    const { startDate, startTime, endTime } = parsed.schedule;
    return t("todo.scheduled", {
      start: dateTime(startDate + startTime * 60_000, now, language),
      end: clock(startDate + endTime * 60_000, locale),
    });
  }
  if (parsed.type === "deadline" && parsed.dueAt !== null)
    return t("todo.deadline", { when: dateTime(parsed.dueAt, now, language) });
  if (parsed.type !== "recurring" || parsed.recurrence === null) return t("todo.normal");
  return t("todo.recurring", { rule: describeRecurrenceRule(parsed.recurrence, now, language) });
}
export function describeEventQuickAdd(
  parsed: EventQuickAdd,
  now: number,
  language: Language,
  showDate = true
): string {
  const { t, locale } = language;
  const minuteTime = (minutes: number) =>
    `${Math.floor(minutes / 60).toLocaleString(locale, { minimumIntegerDigits: 2, useGrouping: false })}:${(minutes % 60).toLocaleString(locale, { minimumIntegerDigits: 2, useGrouping: false })}`;
  const time =
    parsed.startTime !== null && parsed.endTime !== null
      ? t("event.range", { start: minuteTime(parsed.startTime), end: minuteTime(parsed.endTime) })
      : t("event.allDay");
  return showDate ? t("event.when", { date: dayWord(parsed.date, now, locale), time }) : time;
}
