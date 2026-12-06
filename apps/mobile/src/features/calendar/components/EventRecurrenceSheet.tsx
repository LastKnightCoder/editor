import { useState } from "react";
import { Check } from "lucide-react";
import { BottomSheet } from "../../../components/BottomSheet";
import { DateTimePickerSheet } from "../../../components/DateTimePickerSheet";
import { mobileI18n } from "../../../services/i18n";
import type { CalendarEventRecurrence } from "../types";
import { calendarTranslator, useCalendarI18n } from "../i18n";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
const weekdayLabel = (day: number) =>
  new Intl.DateTimeFormat(mobileI18n.getSnapshot(), { weekday: "short" }).format(
    new Date(2026, 0, 4 + day)
  );
const nthLabel = (nth: number) =>
  calendarTranslator.t(
    nth === -1
      ? "recurrence.nthLast"
      : nth === 2
        ? "recurrence.nth2"
        : nth === 3
          ? "recurrence.nth3"
          : nth === 4
            ? "recurrence.nth4"
            : "recurrence.nth1"
  );

export function summarizeMobileEventRecurrence(
  rule: CalendarEventRecurrence | null | undefined
): string {
  const t = calendarTranslator.t;
  if (!rule) return t("recurrence.none");
  if (rule.type === "daily") return t("recurrence.daily");
  if (rule.type === "weekdays") return t("recurrence.weekdays");
  if (rule.type === "weekly") {
    const days = (rule.weekdays ?? []).map(weekdayLabel).join(", ");
    return days ? t("recurrence.weeklySummary", { days }) : t("recurrence.weekly");
  }
  if (rule.type === "monthly") {
    return rule.monthNth != null && rule.monthWeekday != null
      ? t("recurrence.monthlyNthSummary", {
          nth: nthLabel(rule.monthNth),
          weekday: weekdayLabel(rule.monthWeekday),
        })
      : t("recurrence.monthlyDaySummary", { day: rule.monthDay ?? 1 });
  }
  return t("recurrence.yearly");
}

export function EventRecurrenceSheet({
  open,
  value,
  anchorDate,
  onChange,
  onClose,
}: {
  open: boolean;
  value: CalendarEventRecurrence | null;
  anchorDate: number;
  onChange: (next: CalendarEventRecurrence | null) => void;
  onClose: () => void;
}) {
  const { t, locale } = useCalendarI18n();
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const anchor = new Date(anchorDate);
  const presets: Array<{ key: string; rule: CalendarEventRecurrence | null }> = [
    { key: "none", rule: null },
    { key: "daily", rule: { type: "daily", interval: 1 } },
    { key: "weekdays", rule: { type: "weekdays", interval: 1 } },
    { key: "weekly", rule: { type: "weekly", interval: 1, weekdays: [anchor.getDay()] } },
    { key: "monthly_day", rule: { type: "monthly", interval: 1, monthDay: anchor.getDate() } },
    {
      key: "monthly_nth",
      rule: {
        type: "monthly",
        interval: 1,
        monthNth: Math.min(4, Math.ceil(anchor.getDate() / 7)),
        monthWeekday: anchor.getDay(),
      },
    },
    {
      key: "monthly_last",
      rule: { type: "monthly", interval: 1, monthNth: -1, monthWeekday: anchor.getDay() },
    },
    {
      key: "yearly",
      rule: {
        type: "yearly",
        interval: 1,
        yearMonth: anchor.getMonth() + 1,
        yearDay: anchor.getDate(),
      },
    },
  ];
  const activeKey = !value
    ? "none"
    : value.type !== "monthly"
      ? value.type
      : value.monthNth === -1
        ? "monthly_last"
        : value.monthNth != null
          ? "monthly_nth"
          : "monthly_day";
  const endMode =
    value?.endDate != null ? "date" : value?.maxOccurrences != null ? "count" : "never";
  const toggleWeekday = (day: number) => {
    if (!value) return;
    const previous = value.weekdays ?? [anchor.getDay()];
    const next = previous.includes(day)
      ? previous.filter(item => item !== day)
      : [...previous, day];
    if (next.length) onChange({ ...value, weekdays: next });
  };
  return (
    <>
      <BottomSheet open={open} title={t("event.recurrence")} onClose={onClose}>
        <div className="flex flex-col gap-2 pb-2">
          {presets.map(preset => (
            <button
              key={preset.key}
              type="button"
              aria-pressed={preset.key === activeKey}
              onClick={() => {
                if (!preset.rule) {
                  onChange(null);
                  onClose();
                  return;
                }
                if (preset.key === activeKey) return;
                onChange({
                  ...preset.rule,
                  interval: value?.interval ?? 1,
                  endDate: value?.endDate ?? null,
                  maxOccurrences: value?.maxOccurrences ?? null,
                  excludeHolidays: value?.excludeHolidays ?? false,
                });
              }}
              className={`flex items-center justify-between rounded-[12px] border px-3.5 py-3 text-left text-[13.5px] font-semibold ${preset.key === activeKey ? "border-accent bg-accent-soft text-accent-text" : "border-line-2 bg-surface text-ink-1"}`}
            >
              <span>
                {summarizeMobileEventRecurrence(preset.key === activeKey ? value : preset.rule)}
              </span>
              {preset.key === activeKey && <Check size={14} aria-hidden />}
            </button>
          ))}
          {value && (
            <div className="border-line-2 mt-2 flex flex-col gap-3 border-t pt-3">
              <label className="text-ink-2 flex items-center justify-between gap-3 text-sm">
                {t("recurrence.interval")}
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={99}
                  value={value.interval}
                  onChange={event =>
                    onChange({
                      ...value,
                      interval: Math.max(1, Math.min(99, Number(event.target.value) || 1)),
                    })
                  }
                  className="border-line-1 bg-surface w-20 rounded-lg border px-2 py-1.5"
                />
              </label>
              {value.type === "weekly" && (
                <div className="flex flex-wrap gap-1.5">
                  {WEEKDAYS.map(day => (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={(value.weekdays ?? [anchor.getDay()]).includes(day)}
                      onClick={() => toggleWeekday(day)}
                      className="border-line-1 aria-pressed:bg-accent-soft rounded-lg border px-2 py-2"
                    >
                      {weekdayLabel(day)}
                    </button>
                  ))}
                </div>
              )}
              {value.type === "monthly" && value.monthNth == null && (
                <label className="text-ink-2 flex items-center justify-between text-sm">
                  {t("recurrence.monthDay")}
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={31}
                    value={value.monthDay ?? anchor.getDate()}
                    onChange={event =>
                      onChange({
                        ...value,
                        monthDay: Math.max(1, Math.min(31, Number(event.target.value) || 1)),
                      })
                    }
                    className="border-line-1 bg-surface w-20 rounded-lg border px-2 py-1.5"
                  />
                </label>
              )}
              {value.type === "monthly" && value.monthNth != null && (
                <>
                  <div aria-label={t("recurrence.nth")} className="flex flex-wrap gap-1.5">
                    {[1, 2, 3, 4, -1].map(nth => (
                      <button
                        key={nth}
                        type="button"
                        aria-pressed={value.monthNth === nth}
                        onClick={() => onChange({ ...value, monthNth: nth })}
                        className="border-line-1 aria-pressed:bg-accent-soft rounded-lg border px-2 py-2"
                      >
                        {nthLabel(nth)}
                      </button>
                    ))}
                  </div>
                  <div aria-label={t("recurrence.weekday")} className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map(day => (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={value.monthWeekday === day}
                        onClick={() => onChange({ ...value, monthWeekday: day })}
                        className="border-line-1 aria-pressed:bg-accent-soft rounded-lg border px-2 py-2"
                      >
                        {weekdayLabel(day)}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(value.excludeHolidays)}
                onClick={() => onChange({ ...value, excludeHolidays: !value.excludeHolidays })}
                className="border-line-2 bg-surface flex items-center justify-between rounded-[12px] border px-3 py-2.5 text-sm"
              >
                <span className="text-ink-1">{t("recurrence.excludeHolidays")}</span>
                <span
                  aria-hidden
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    value.excludeHolidays ? "bg-accent" : "bg-line-1"
                  }`}
                >
                  <span
                    className={`bg-surface h-4 w-4 rounded-full shadow transition-transform ${
                      value.excludeHolidays ? "translate-x-[18px]" : "translate-x-[2px]"
                    }`}
                  />
                </span>
              </button>
              <div aria-label={t("recurrence.end")} className="flex flex-wrap gap-1.5">
                {(["never", "date", "count"] as const).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={endMode === mode}
                    onClick={() => {
                      onChange({
                        ...value,
                        endDate: mode === "date" ? (value.endDate ?? anchorDate) : null,
                        maxOccurrences: mode === "count" ? (value.maxOccurrences ?? 10) : null,
                      });
                      if (mode === "date") setDatePickerOpen(true);
                    }}
                    className="border-line-1 aria-pressed:bg-accent-soft rounded-lg border px-2 py-2"
                  >
                    {t(
                      mode === "never"
                        ? "recurrence.endNever"
                        : mode === "date"
                          ? "recurrence.endDate"
                          : "recurrence.endCount"
                    )}
                  </button>
                ))}
              </div>
              {endMode === "date" && (
                <button
                  type="button"
                  onClick={() => setDatePickerOpen(true)}
                  className="text-accent-text text-left text-sm"
                >
                  {new Intl.DateTimeFormat(locale).format(value.endDate ?? anchorDate)}
                </button>
              )}
              {endMode === "count" && (
                <label className="text-ink-2 flex items-center justify-between text-sm">
                  {t("recurrence.endCount")}
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={999}
                    value={value.maxOccurrences ?? 10}
                    onChange={event =>
                      onChange({
                        ...value,
                        maxOccurrences: Math.max(1, Math.min(999, Number(event.target.value) || 1)),
                      })
                    }
                    className="border-line-1 bg-surface w-20 rounded-lg border px-2 py-1.5"
                  />
                </label>
              )}
            </div>
          )}
        </div>
      </BottomSheet>
      <DateTimePickerSheet
        open={datePickerOpen}
        title={t("recurrence.endDate")}
        value={value?.endDate ?? null}
        dateOnly
        onConfirm={date => {
          if (value) onChange({ ...value, endDate: date, maxOccurrences: null });
          setDatePickerOpen(false);
        }}
        onClose={() => setDatePickerOpen(false)}
      />
    </>
  );
}
