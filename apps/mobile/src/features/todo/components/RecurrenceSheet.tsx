import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { BottomSheet } from "../../../components/BottomSheet";
import { DateTimePickerSheet } from "../../../components/DateTimePickerSheet";
import type { RecurrenceType, TodoRecurrence } from "../../../types";
import { useTodoI18n } from "../i18n";
import { getTodayNormalized } from "../recurrence";

type EditableRecurrenceType = Exclude<RecurrenceType, "custom">;
const FREQUENCIES: readonly EditableRecurrenceType[] = [
  "daily",
  "weekdays",
  "weekly",
  "monthly",
  "yearly",
];
// 周一到周日排列（与月历视图一致，值沿用 JS getDay: 0=日..6=六）
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

type EndMode = "never" | "date" | "count";

export type RecurrenceFormValue = {
  type: EditableRecurrenceType;
  interval: number;
  weekdays: number[] | null;
  monthDay: number | null;
  yearMonth: number | null;
  yearDay: number | null;
  excludeHolidays: boolean;
  startDate: number;
  endDate: number | null;
  maxOccurrences: number | null;
};

type RecurrenceSheetProps = {
  open: boolean;
  recurrence: TodoRecurrence | null;
  onSave: (value: RecurrenceFormValue) => Promise<void>;
  onRemove?: () => Promise<void>;
  onClose: () => void;
};

export function RecurrenceSheet({
  open,
  recurrence,
  onSave,
  onRemove,
  onClose,
}: RecurrenceSheetProps) {
  const { t, locale } = useTodoI18n();
  const [freq, setFreq] = useState<EditableRecurrenceType>("daily");
  const [interval, setInterval] = useState(1);
  const [weekdays, setWeekdays] = useState<number[]>([1]);
  const [monthDay, setMonthDay] = useState(1);
  const [excludeHolidays, setExcludeHolidays] = useState(false);
  const [endMode, setEndMode] = useState<EndMode>("never");
  const [endDate, setEndDate] = useState<number | null>(null);
  const [maxOccurrences, setMaxOccurrences] = useState(10);
  const [endDatePickerOpen, setEndDatePickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const wasOpen = useRef(false);

  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    const anchor = new Date(recurrence?.startDate ?? getTodayNormalized());
    const initialFreq: EditableRecurrenceType =
      recurrence && recurrence.type !== "custom" ? recurrence.type : "daily";
    setFreq(initialFreq);
    setInterval(Math.max(1, recurrence?.interval ?? 1));
    setWeekdays(
      recurrence?.weekdays && recurrence.weekdays.length > 0
        ? [...recurrence.weekdays]
        : [anchor.getDay()]
    );
    setMonthDay(recurrence?.monthDay ?? anchor.getDate());
    setExcludeHolidays(recurrence?.excludeHolidays ?? false);
    if (recurrence?.endDate != null) {
      setEndMode("date");
      setEndDate(recurrence.endDate);
      setMaxOccurrences(10);
    } else if (recurrence?.maxOccurrences != null) {
      setEndMode("count");
      setEndDate(null);
      setMaxOccurrences(Math.max(1, recurrence.maxOccurrences));
    } else {
      setEndMode("never");
      setEndDate(null);
      setMaxOccurrences(10);
    }
  }, [open, recurrence]);

  const toggleWeekday = (day: number) => {
    setWeekdays(prev => {
      if (prev.includes(day)) {
        return prev.length > 1 ? prev.filter(d => d !== day) : prev;
      }
      return [...prev, day];
    });
  };

  const weekdayLabel = (day: number) =>
    new Intl.DateTimeFormat(locale, { weekday: "narrow" }).format(new Date(2023, 0, 1 + day));

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const anchor = new Date(recurrence?.startDate ?? getTodayNormalized());
      const resolvedEndDate =
        endMode === "date" ? (endDate ?? getTodayNormalized() + 30 * 86_400_000) : null;
      const resolvedMax = endMode === "count" ? Math.max(1, maxOccurrences) : null;
      await onSave({
        type: freq,
        interval: Math.max(1, Math.min(99, interval)),
        weekdays: freq === "weekly" ? weekdays : null,
        monthDay: freq === "monthly" ? monthDay : null,
        yearMonth: freq === "yearly" ? (recurrence?.yearMonth ?? anchor.getMonth() + 1) : null,
        yearDay: freq === "yearly" ? (recurrence?.yearDay ?? anchor.getDate()) : null,
        excludeHolidays,
        startDate: recurrence?.startDate ?? getTodayNormalized(),
        endDate: resolvedEndDate,
        maxOccurrences: resolvedMax,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (!onRemove || saving) return;
    setSaving(true);
    try {
      await onRemove();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const endDateFormatted = endDate
    ? new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(new Date(endDate))
    : t("recurrence.endDatePick");

  return (
    <>
      <BottomSheet open={open} title={t("recurrence.editorTitle")} onClose={onClose}>
        {/* 频率 */}
        <div className="text-ink-3 mb-2 text-[11.5px] font-extrabold">
          {t("recurrence.frequency")}
        </div>
        <div className="flex flex-wrap gap-2">
          {FREQUENCIES.map(item => {
            const active = freq === item;
            return (
              <button
                key={item}
                type="button"
                aria-pressed={active}
                onClick={() => setFreq(item)}
                className={`rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-accent-text"
                    : "border-line-1 bg-page text-ink-2"
                }`}
              >
                {t(`recurrence.${item}`)}
              </button>
            );
          })}
        </div>

        {/* 间隔 */}
        <div className="mt-4 flex items-center justify-between">
          <span className="text-ink-3 text-[11.5px] font-extrabold">
            {t("recurrence.interval")}
          </span>
          <div className="border-line-1 bg-page flex items-center gap-2 rounded-xl border px-1.5 py-1">
            <button
              type="button"
              aria-label={t("recurrence.decrease", { field: t("recurrence.interval") })}
              onClick={() => setInterval(v => Math.max(1, v - 1))}
              className="bg-surface text-ink-1 grid h-7 w-7 place-items-center rounded-lg"
            >
              <Minus size={14} />
            </button>
            <span className="text-ink-1 min-w-[68px] text-center text-xs font-bold tabular-nums">
              {t(`recurrence.intervalUnit.${freq}`, { amount: interval.toLocaleString(locale) })}
            </span>
            <button
              type="button"
              aria-label={t("recurrence.increase", { field: t("recurrence.interval") })}
              onClick={() => setInterval(v => Math.min(99, v + 1))}
              className="bg-surface text-ink-1 grid h-7 w-7 place-items-center rounded-lg"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {/* 每周：周几多选 */}
        {freq === "weekly" ? (
          <div className="mt-4">
            <div className="text-ink-3 mb-2 text-[11.5px] font-extrabold">
              {t("recurrence.weekdaysLabel")}
            </div>
            <div className="grid grid-cols-7 gap-1.5">
              {WEEKDAY_ORDER.map(day => {
                const active = weekdays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleWeekday(day)}
                    className={`h-9 rounded-xl border text-xs font-bold transition-colors ${
                      active
                        ? "border-accent bg-accent text-ink-inverse"
                        : "border-line-1 bg-page text-ink-2"
                    }`}
                  >
                    {weekdayLabel(day)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* 每月：几号 */}
        {freq === "monthly" ? (
          <div className="mt-4 flex items-center justify-between">
            <span className="text-ink-3 text-[11.5px] font-extrabold">
              {t("recurrence.monthDayLabel")}
            </span>
            <div className="border-line-1 bg-page flex items-center gap-2 rounded-xl border px-1.5 py-1">
              <button
                type="button"
                aria-label={t("recurrence.decrease", { field: t("recurrence.monthDayLabel") })}
                onClick={() => setMonthDay(v => Math.max(1, v - 1))}
                className="bg-surface text-ink-1 grid h-7 w-7 place-items-center rounded-lg"
              >
                <Minus size={14} />
              </button>
              <span className="text-ink-1 min-w-[56px] text-center text-xs font-bold tabular-nums">
                {t("recurrence.monthDayValue", { day: monthDay.toLocaleString(locale) })}
              </span>
              <button
                type="button"
                aria-label={t("recurrence.increase", { field: t("recurrence.monthDayLabel") })}
                onClick={() => setMonthDay(v => Math.min(31, v + 1))}
                className="bg-surface text-ink-1 grid h-7 w-7 place-items-center rounded-lg"
              >
                <Plus size={14} />
              </button>
            </div>
          </div>
        ) : null}

        {/* 跳过法定节假日 */}
        <div className="mt-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-ink-1 text-[13px] font-bold">
              {t("recurrence.excludeHolidays")}
            </div>
            <div className="text-ink-3 text-[11px]">{t("recurrence.excludeHolidaysDesc")}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={excludeHolidays}
            aria-label={t("recurrence.excludeHolidays")}
            onClick={() => setExcludeHolidays(v => !v)}
            className={`flex h-[26px] w-[44px] shrink-0 items-center rounded-full p-[3px] transition-colors ${
              excludeHolidays ? "bg-accent justify-end" : "bg-track justify-start"
            }`}
          >
            <span className="bg-surface block h-5 w-5 rounded-full shadow-sm" />
          </button>
        </div>

        {/* 结束条件 */}
        <div className="mt-4">
          <div className="text-ink-3 mb-2 text-[11.5px] font-extrabold">
            {t("recurrence.endCondition")}
          </div>
          <div className="flex gap-2">
            {(["never", "date", "count"] as const).map(mode => (
              <button
                key={mode}
                type="button"
                aria-pressed={endMode === mode}
                onClick={() => {
                  setEndMode(mode);
                  if (mode === "date" && endDate == null) {
                    setEndDatePickerOpen(true);
                  }
                }}
                className={`flex-1 rounded-xl border px-2.5 py-2 text-xs font-bold transition-colors ${
                  endMode === mode
                    ? "border-accent bg-accent-soft text-accent-text"
                    : "border-line-1 bg-page text-ink-2"
                }`}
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

          {endMode === "date" ? (
            <button
              type="button"
              onClick={() => setEndDatePickerOpen(true)}
              className="border-line-1 bg-page text-accent-text mt-2.5 flex h-10 w-full items-center justify-between rounded-xl border px-3.5 text-xs font-bold"
            >
              <span className="text-ink-2">{t("recurrence.endDate")}</span>
              <span>{endDateFormatted}</span>
            </button>
          ) : null}

          {endMode === "count" ? (
            <div className="mt-2.5 flex items-center justify-between">
              <span className="text-ink-2 text-xs font-bold">{t("recurrence.endCount")}</span>
              <div className="border-line-1 bg-page flex items-center gap-2 rounded-xl border px-1.5 py-1">
                <button
                  type="button"
                  aria-label={t("recurrence.decrease", { field: t("recurrence.endCount") })}
                  onClick={() => setMaxOccurrences(v => Math.max(1, v - 1))}
                  className="bg-surface text-ink-1 grid h-7 w-7 place-items-center rounded-lg"
                >
                  <Minus size={14} />
                </button>
                <span className="text-ink-1 min-w-[56px] text-center text-xs font-bold tabular-nums">
                  {t("recurrence.endCountValue", { amount: maxOccurrences.toLocaleString(locale) })}
                </span>
                <button
                  type="button"
                  aria-label={t("recurrence.increase", { field: t("recurrence.endCount") })}
                  onClick={() => setMaxOccurrences(v => Math.min(999, v + 1))}
                  className="bg-surface text-ink-1 grid h-7 w-7 place-items-center rounded-lg"
                >
                  <Plus size={14} />
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* 操作按钮 */}
        <div className="mt-5 flex gap-2.5">
          {recurrence && onRemove ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleRemove()}
              className="bg-danger-soft text-danger h-11 rounded-full px-4 text-sm font-bold disabled:opacity-50"
            >
              {t("recurrence.remove")}
            </button>
          ) : null}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="bg-accent text-ink-inverse shadow-lift h-11 flex-1 rounded-full text-sm font-bold disabled:opacity-50"
          >
            {t("recurrence.save")}
          </button>
        </div>
      </BottomSheet>

      <DateTimePickerSheet
        open={endDatePickerOpen}
        title={t("recurrence.endDatePick")}
        value={endDate}
        dateOnly
        onConfirm={ts => {
          setEndDate(ts);
          setEndDatePickerOpen(false);
        }}
        onClose={() => setEndDatePickerOpen(false)}
      />
    </>
  );
}
