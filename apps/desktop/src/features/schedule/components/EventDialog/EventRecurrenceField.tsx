import dayjs from "dayjs";
import { ChevronDown, Repeat } from "lucide-react";
import {
  Button,
  DatePicker,
  Dialog,
  NumberInput,
  Popover,
  Select,
  Switch,
  cn,
  type SelectOption,
} from "@tau/ui";
import type { CalendarEventRecurrence, CalendarRecurrenceScope } from "@/types/calendar";
import { scheduleText, scheduleFormat, useScheduleI18n } from "../../i18n";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const weekdayLabel = (day: number) => scheduleFormat.weekday(new Date(2026, 0, 4 + day).getTime());

type ModeKey = "none" | "daily" | "weekdays" | "weekly" | "monthly_day" | "monthly_nth" | "yearly";
type EndMode = "never" | "date" | "count";

function modeOf(rule: CalendarEventRecurrence | null): ModeKey {
  if (!rule) return "none";
  if (rule.type === "monthly") {
    return rule.monthNth != null && rule.monthWeekday != null ? "monthly_nth" : "monthly_day";
  }
  return rule.type;
}

export function describeEventRecurrence(rule: CalendarEventRecurrence | null): string {
  if (!rule) return scheduleText("recurrence.none");
  const mode = modeOf(rule);
  if (mode === "daily") return scheduleText("recurrence.daily");
  if (mode === "weekdays") return scheduleText("recurrence.weekdays");
  if (mode === "weekly") {
    const days = (rule.weekdays ?? []).map(d => weekdayLabel(d)).join("、");
    return days
      ? scheduleText("recurrence.weeklySummary", { days })
      : scheduleText("recurrence.weekly");
  }
  if (mode === "monthly_nth") {
    const nthMap: Record<number, string> = {
      1: scheduleText("recurrence.nth1"),
      2: scheduleText("recurrence.nth2"),
      3: scheduleText("recurrence.nth3"),
      4: scheduleText("recurrence.nth4"),
      [-1]: scheduleText("recurrence.nthLast"),
    };
    const nth = nthMap[rule.monthNth ?? 1] ?? scheduleText("recurrence.nth1");
    const wd = weekdayLabel(rule.monthWeekday ?? 1);
    return scheduleText("recurrence.monthlyNthSummary", { nth, weekday: wd });
  }
  if (mode === "monthly_day") {
    return scheduleText("recurrence.monthlyDaySummary", { day: rule.monthDay ?? 1 });
  }
  return scheduleText("recurrence.yearly");
}

export function EventRecurrenceField({
  value,
  anchorDate,
  disabled,
  onChange,
}: {
  value: CalendarEventRecurrence | null;
  anchorDate: string;
  disabled?: boolean;
  onChange: (next: CalendarEventRecurrence | null) => void;
}) {
  useScheduleI18n();
  const anchor = anchorDate ? dayjs(anchorDate) : dayjs();
  const mode = modeOf(value);
  const endMode: EndMode =
    value?.endDate != null ? "date" : value?.maxOccurrences != null ? "count" : "never";

  const freqOptions: SelectOption<ModeKey>[] = [
    { value: "none", label: scheduleText("recurrence.none") },
    { value: "daily", label: scheduleText("recurrence.daily") },
    { value: "weekdays", label: scheduleText("recurrence.weekdays") },
    { value: "weekly", label: scheduleText("recurrence.weekly") },
    { value: "monthly_day", label: scheduleText("recurrence.monthlyDay") },
    { value: "monthly_nth", label: scheduleText("recurrence.monthlyNth") },
    { value: "yearly", label: scheduleText("recurrence.yearly") },
  ];

  const nthOptions: SelectOption<number>[] = [
    { value: 1, label: scheduleText("recurrence.nth1") },
    { value: 2, label: scheduleText("recurrence.nth2") },
    { value: 3, label: scheduleText("recurrence.nth3") },
    { value: 4, label: scheduleText("recurrence.nth4") },
    { value: -1, label: scheduleText("recurrence.nthLast") },
  ];

  const weekdayOptions: SelectOption<number>[] = WEEKDAY_ORDER.map(d => ({
    value: d,
    label: weekdayLabel(d),
  }));

  const endOptions: SelectOption<EndMode>[] = [
    { value: "never", label: scheduleText("recurrence.endNever") },
    { value: "date", label: scheduleText("recurrence.endDate") },
    { value: "count", label: scheduleText("recurrence.endCount") },
  ];

  const switchMode = (nextMode: ModeKey) => {
    if (nextMode === "none") {
      onChange(null);
      return;
    }
    const base: CalendarEventRecurrence = {
      type: nextMode === "monthly_day" || nextMode === "monthly_nth" ? "monthly" : nextMode,
      interval: value?.interval ?? 1,
      endDate: value?.endDate ?? null,
      maxOccurrences: value?.maxOccurrences ?? null,
      excludeHolidays: value?.excludeHolidays ?? false,
    };
    if (nextMode === "weekly") {
      base.weekdays = value?.weekdays?.length ? value.weekdays : [anchor.day()];
    } else if (nextMode === "monthly_day") {
      base.monthDay = anchor.date();
      base.monthNth = null;
      base.monthWeekday = null;
    } else if (nextMode === "monthly_nth") {
      base.monthDay = null;
      base.monthNth = Math.min(4, Math.ceil(anchor.date() / 7));
      base.monthWeekday = anchor.day();
    } else if (nextMode === "yearly") {
      base.yearMonth = anchor.month() + 1;
      base.yearDay = anchor.date();
    }
    onChange(base);
  };

  return (
    <Popover
      placement="bottom-start"
      className="w-[300px] p-3"
      trigger={
        <Button variant="secondary" size="sm" disabled={disabled}>
          <Repeat className="text-ink-3 size-[13px]" strokeWidth={1.75} />
          <span className={cn(!value && "text-ink-3")}>{describeEventRecurrence(value)}</span>
          <ChevronDown className="text-ink-3 size-[13px]" strokeWidth={1.75} />
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <span className="text-ink-2 w-10 shrink-0 text-[12px]">
            {scheduleText("recurrence.frequency")}
          </span>
          <Select
            size="sm"
            className="flex-1"
            options={freqOptions}
            value={mode}
            onValueChange={switchMode}
          />
        </div>

        {value && mode !== "weekdays" && (
          <div className="flex items-center gap-2">
            <span className="text-ink-2 w-10 shrink-0 text-[12px]">
              {scheduleText("recurrence.interval")}
            </span>
            <NumberInput
              size="sm"
              min={1}
              max={99}
              value={value.interval}
              onValueChange={n => onChange({ ...value, interval: Math.max(1, n ?? 1) })}
              className="w-[84px]"
            />
          </div>
        )}

        {value && mode === "weekly" && (
          <div className="flex flex-col gap-1.5">
            <span className="text-ink-2 text-[12px]">
              {scheduleText("recurrence.weekdaysLabel")}
            </span>
            <div className="flex gap-1">
              {WEEKDAY_ORDER.map(day => {
                const active = (value.weekdays ?? []).includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => {
                      const prev = value.weekdays ?? [];
                      const next = active ? prev.filter(d => d !== day) : [...prev, day];
                      if (next.length === 0) return;
                      onChange({ ...value, weekdays: next });
                    }}
                    className={cn(
                      "h-7 w-8 rounded-[7px] border text-[12px] font-medium transition-colors",
                      active
                        ? "border-accent bg-accent text-ink-inverse"
                        : "border-line-1 bg-surface text-ink-2 hover:bg-hover"
                    )}
                  >
                    {weekdayLabel(day)}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {value && mode === "monthly_nth" && (
          <div className="flex items-center gap-2">
            <Select
              size="sm"
              className="flex-1"
              options={nthOptions}
              value={value.monthNth ?? 1}
              onValueChange={n => onChange({ ...value, monthNth: n })}
            />
            <Select
              size="sm"
              className="flex-1"
              options={weekdayOptions}
              value={value.monthWeekday ?? anchor.day()}
              onValueChange={w => onChange({ ...value, monthWeekday: w })}
            />
          </div>
        )}

        {value && (
          <div className="border-line-2 flex items-center justify-between gap-2 border-t pt-2.5">
            <span className="text-ink-2 text-[12px]">
              {scheduleText("recurrence.excludeHolidays")}
            </span>
            <Switch
              size="sm"
              checked={Boolean(value.excludeHolidays)}
              onCheckedChange={checked => onChange({ ...value, excludeHolidays: checked })}
              aria-label={scheduleText("recurrence.excludeHolidays")}
            />
          </div>
        )}

        {value && (
          <div className="border-line-2 flex flex-col gap-2 border-t pt-2.5">
            <div className="flex items-center gap-2">
              <span className="text-ink-2 w-10 shrink-0 text-[12px]">
                {scheduleText("recurrence.end")}
              </span>
              <Select
                size="sm"
                className="flex-1"
                options={endOptions}
                value={endMode}
                onValueChange={nextEnd => {
                  if (nextEnd === "never") {
                    onChange({ ...value, endDate: null, maxOccurrences: null });
                  } else if (nextEnd === "date") {
                    onChange({
                      ...value,
                      endDate: anchor.add(3, "month").startOf("day").valueOf(),
                      maxOccurrences: null,
                    });
                  } else {
                    onChange({ ...value, endDate: null, maxOccurrences: 10 });
                  }
                }}
              />
            </div>
            {endMode === "date" && (
              <DatePicker
                size="sm"
                precision="day"
                value={value.endDate ? dayjs(value.endDate).format("YYYY-MM-DD") : null}
                onValueChange={v =>
                  onChange({
                    ...value,
                    endDate: v ? dayjs(v).startOf("day").valueOf() : null,
                  })
                }
              />
            )}
            {endMode === "count" && (
              <NumberInput
                size="sm"
                min={1}
                max={999}
                value={value.maxOccurrences ?? 10}
                onValueChange={n => onChange({ ...value, maxOccurrences: Math.max(1, n ?? 1) })}
                className="w-[100px]"
              />
            )}
          </div>
        )}
      </div>
    </Popover>
  );
}

export function RecurrenceScopeDialog({
  open,
  mode,
  title,
  onClose,
  onSelect,
}: {
  open: boolean;
  mode: "edit" | "delete";
  title?: string;
  onClose: () => void;
  onSelect: (scope: CalendarRecurrenceScope) => void;
}) {
  useScheduleI18n();
  const options: Array<{ scope: CalendarRecurrenceScope; label: string; desc: string }> = [
    {
      scope: "this",
      label: scheduleText("recurrence.scopeThis"),
      desc: scheduleText("recurrence.scopeThisDesc"),
    },
    {
      scope: "following",
      label: scheduleText("recurrence.scopeFollowing"),
      desc: scheduleText("recurrence.scopeFollowingDesc"),
    },
    {
      scope: "all",
      label: scheduleText("recurrence.scopeAll"),
      desc: scheduleText("recurrence.scopeAllDesc"),
    },
  ];
  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={
        mode === "edit"
          ? scheduleText("recurrence.scopeEditTitle")
          : scheduleText("recurrence.scopeDeleteTitle")
      }
      subtitle={
        title
          ? `「${title}」· ${scheduleText("recurrence.scopeDesc")}`
          : scheduleText("recurrence.scopeDesc")
      }
      size="sm"
    >
      <div className="flex flex-col gap-2">
        {options.map(opt => (
          <button
            key={opt.scope}
            type="button"
            onClick={() => onSelect(opt.scope)}
            className="border-line-1 bg-page hover:border-accent hover:bg-surface flex flex-col gap-0.5 rounded-[10px] border px-3 py-2.5 text-left transition-colors"
          >
            <span className="text-ink-1 text-[13px] font-medium">{opt.label}</span>
            <span className="text-ink-3 text-[11.5px]">{opt.desc}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
