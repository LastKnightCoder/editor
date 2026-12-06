/**
 * 日程页顶部自然语言快速添加：一行输入实时解析（quickAdd.ts），识别结果以 tokens 回显，回车创建。
 * 外观与待办页 QuickAddBar 同构。日历取 `#日历` > 手动选择 > 上次用过 > 第一个可写日历；
 * 没写日期时落在当前选中日。创建后主视图翻到该日，toast 可直接打开详情。
 */

import { useCallback, useMemo, useRef, useState, type Ref } from "react";
import { ChevronDown, Clock, MapPin, Repeat, Sparkles, Sun, TriangleAlert } from "lucide-react";
import { Menu, cn, mergeRefs, toast } from "@tau/ui";
import { useQuickAddI18n } from "@/features/shared/quick-add/i18n";
import { describeEventQuickAdd, describeRecurrenceRule } from "@/features/shared/quick-add/format";
import {
  QuickAddAutocompleteMenu,
  useQuickAddAutocomplete,
  type QuickAddAutocompleteOption,
  type QuickAddTrigger,
} from "@/features/shared/quick-add/QuickAddAutocomplete";
import { getDateStart } from "@/utils/calendar";
import {
  scheduleRange,
  useCalendarCatalog,
  useRecentEventLocations,
  useScheduleMutations,
  useWritableCalendars,
} from "../queries";
import { parseQuickAdd } from "../quickAdd";
import { useScheduleStore } from "../uiStore";
import { usePeekStore } from "../peekStore";
import { TONE, TONE_SOFT_BG, toneStyle } from "../eventTone";

const KBD = "bg-hover text-ink-2 rounded-[5px] px-[5px] py-0.5 font-mono text-[11px]";
const TOKEN = "inline-flex h-[22px] items-center gap-1.5 rounded-[6px] px-2 [&_svg]:size-3";

export function ScheduleQuickAdd({ inputRef }: { inputRef?: Ref<HTMLInputElement> }) {
  const language = useQuickAddI18n();
  const { t, locale } = language;
  const { loading } = useCalendarCatalog();
  const writable = useWritableCalendars();
  const { createEvent } = useScheduleMutations();
  const currentDate = useScheduleStore(s => s.currentDate);
  const currentView = useScheduleStore(s => s.currentView);
  const lastCalendarId = useScheduleStore(s => s.lastQuickAddCalendarId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [manualCalendarId, setManualCalendarId] = useState<number | null>(null);
  const [manualLocation, setManualLocation] = useState<string | null>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const recentLocations = useRecentEventLocations(/(?:^|\s)[@＠]/.test(text));

  const getAutocompleteOptions = useCallback(
    (trigger: QuickAddTrigger, query: string): QuickAddAutocompleteOption[] => {
      const kw = query.toLowerCase();
      if (trigger === "#") {
        return writable
          .filter(c => !kw || c.title.toLowerCase().includes(kw))
          .slice(0, 8)
          .map(c => ({
            key: `cal-${c.id}`,
            label: c.title,
            insertValue: c.title,
            onSelect: () => setManualCalendarId(c.id),
            icon: (
              <span
                style={toneStyle(c.color)}
                className={cn("size-2 rounded-full bg-[var(--cal)]", TONE)}
              />
            ),
          }));
      }
      return (recentLocations.data ?? [])
        .filter(item => !kw || item.location.toLowerCase().includes(kw))
        .slice(0, 6)
        .map(item => ({
          key: `loc-${item.location}`,
          label: item.location,
          insertValue: item.location,
          onSelect: () => setManualLocation(item.location),
          icon: <MapPin className="text-ink-3 size-3" strokeWidth={1.75} />,
          meta: item.count > 1 ? String(item.count) : undefined,
        }));
    },
    [recentLocations.data, writable]
  );

  const ac = useQuickAddAutocomplete({
    inputRef: localInputRef,
    value: text,
    onChange: setText,
    getOptions: getAutocompleteOptions,
  });

  const day = getDateStart(currentDate);
  const parsed = useMemo(() => {
    if (!text.trim()) return null;
    const result = parseQuickAdd(text, { baseDate: day, calendars: writable });
    return { ...result, location: result.location ?? manualLocation };
  }, [text, day, writable, manualLocation]);

  const byId = (id: number | null) => (id == null ? undefined : writable.find(c => c.id === id));
  const explicit = byId(parsed?.calendarId ?? null) ?? byId(manualCalendarId);
  const calendar = explicit ?? byId(lastCalendarId) ?? writable[0];
  const disabled = !loading && writable.length === 0;

  const range = scheduleRange(currentView, currentDate);
  const outOfView = parsed != null && (parsed.date < range.start || parsed.date > range.end);
  const dateLabel = (ts: number) =>
    new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric" }).format(ts);

  const submit = async () => {
    if (!parsed || busy) return;
    if (!parsed.title) {
      toast.warning(t("event.titleRequired"));
      return;
    }
    if (!calendar) {
      toast.warning(t("event.calendarRequired"));
      return;
    }
    const timed = parsed.startTime !== null;
    setBusy(true);
    try {
      const created = await createEvent({
        title: parsed.title,
        calendarId: calendar.id,
        detailContentId: 0,
        startDate: parsed.date,
        endDate: timed ? parsed.date : null,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
        color: null,
        allDay: !timed,
        location: parsed.location,
        recurrence: parsed.recurrence ?? undefined,
      });
      const { setCurrentDate, setLastQuickAddCalendarId } = useScheduleStore.getState();
      setLastQuickAddCalendarId(calendar.id);
      if (outOfView) setCurrentDate(parsed.date);
      toast.success(t("event.added", { date: dateLabel(parsed.date), calendar: calendar.title }), {
        action: { label: t("event.open"), onClick: () => usePeekStore.getState().peek(created) },
      });
      setText("");
      setManualCalendarId(null);
      setManualLocation(null);
    } catch (error) {
      console.error("Failed to quick add event:", error);
      toast.error(t("event.failed"));
    } finally {
      setBusy(false);
    }
  };

  const whenLabel = parsed ? describeEventQuickAdd(parsed, Date.now(), language) : "";
  const recurrenceLabel = parsed?.recurrence
    ? describeRecurrenceRule(parsed.recurrence, parsed.date, language)
    : null;

  return (
    <div
      ref={setAnchorEl}
      className="border-line-1 focus-within:shadow-lift ease-tau-out mb-2.5 flex flex-none flex-col rounded-[14px] border transition-[box-shadow,border-color] duration-150 focus-within:border-transparent"
    >
      <div className="flex h-[42px] items-center gap-2 pr-2 pl-3.5">
        <Sparkles className="text-accent size-4 shrink-0" strokeWidth={1.75} />
        <input
          ref={mergeRefs(inputRef, localInputRef)}
          value={text}
          disabled={disabled || busy}
          aria-expanded={ac.open}
          aria-controls={ac.open ? ac.listId : undefined}
          aria-activedescendant={ac.open ? `${ac.listId}-${ac.activeIndex}` : undefined}
          onFocus={e => ac.onFocus(e.currentTarget)}
          onBlur={ac.onBlur}
          onSelect={e => ac.syncCaret(e.currentTarget)}
          onClick={e => ac.syncCaret(e.currentTarget)}
          onKeyUp={e => ac.syncCaret(e.currentTarget)}
          onChange={e => {
            setText(e.target.value);
            ac.syncCaret(e.currentTarget);
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (ac.handleKeyDown(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            } else if (e.key === "Escape" && text) {
              e.preventDefault();
              e.stopPropagation();
              setText("");
            }
          }}
          placeholder={disabled ? t("event.noCalendar") : t("event.placeholder")}
          className="text-tau-body-lg placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none"
        />

        {!disabled && calendar && (
          <Menu
            align="end"
            trigger={
              <button
                type="button"
                aria-label={t("event.calendar")}
                title={t("event.calendar")}
                style={toneStyle(calendar.color)}
                className={cn(
                  "text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out inline-flex h-7 max-w-[160px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] px-2 text-[12px] outline-none transition-[background-color,color] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]",
                  TONE
                )}
              >
                <span className="size-[7px] shrink-0 rounded-full bg-[var(--cal)]" />
                <span className="truncate">{calendar.title}</span>
                <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} />
              </button>
            }
          >
            <Menu.RadioGroup
              value={String(calendar.id)}
              onValueChange={value => setManualCalendarId(Number(value))}
            >
              {writable.map(item => (
                <Menu.RadioItem
                  key={item.id}
                  value={String(item.id)}
                  icon={
                    <span
                      style={toneStyle(item.color)}
                      className={cn("size-2 rounded-full bg-[var(--cal)]", TONE)}
                    />
                  }
                >
                  {item.title}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu>
        )}

        <span className="text-ink-3 flex shrink-0 items-center gap-1.5 pl-0.5 text-[11px]">
          {parsed ? (
            <>
              {t("todo.enter")}
              <kbd className={KBD}>⏎</kbd>
            </>
          ) : (
            <kbd className={KBD}>⌘/</kbd>
          )}
        </span>
      </div>

      <QuickAddAutocompleteMenu
        anchor={anchorEl}
        open={ac.open}
        listId={ac.listId}
        options={ac.options}
        activeIndex={ac.activeIndex}
        onSelect={ac.selectOption}
      />

      {parsed && (
        <div className="text-ink-3 flex flex-wrap items-center gap-1.5 pr-3.5 pb-2.5 pl-10 text-[11.5px]">
          {t("todo.parsed")}
          <span
            className={cn(
              TOKEN,
              "text-ink-1",
              parsed.startTime === null
                ? "bg-ok-soft [&_svg]:text-ok"
                : "bg-info-soft [&_svg]:text-info"
            )}
          >
            {parsed.startTime === null ? <Sun strokeWidth={1.75} /> : <Clock strokeWidth={1.75} />}
            <span className={cn(outOfView && "text-accent-text")}>{whenLabel}</span>
          </span>
          {recurrenceLabel && (
            <span className={cn(TOKEN, "bg-ok-soft text-ink-1 [&_svg]:text-ok")}>
              <Repeat strokeWidth={1.75} />
              {recurrenceLabel}
            </span>
          )}
          {calendar && (
            <span
              style={toneStyle(calendar.color)}
              className={cn(TOKEN, TONE, TONE_SOFT_BG, "text-ink-1", !explicit && "opacity-70")}
            >
              <span className="size-[7px] rounded-full bg-[var(--cal)]" />
              {calendar.title}
            </span>
          )}
          {parsed.location && (
            <span className={cn(TOKEN, "bg-hover text-ink-1 [&_svg]:text-ink-3")}>
              <MapPin strokeWidth={1.75} />
              {parsed.location}
            </span>
          )}
          <span className="ml-1.5">
            {t("todo.title", { title: "￼" })
              .split("￼")
              .map((part, index) => (
                <span key={index}>
                  {index > 0 && (
                    <b className="text-ink-1 font-medium">{parsed.title || t("todo.empty")}</b>
                  )}
                  {part}
                </span>
              ))}
          </span>
          {!parsed.title && (
            <span className={cn(TOKEN, "bg-warn-soft text-ink-1 [&_svg]:text-warn")}>
              <TriangleAlert strokeWidth={1.75} />
              {t("event.titleMissing")}
            </span>
          )}
          {outOfView && parsed.title && (
            <span className="ml-1">{t("event.jump", { date: dateLabel(parsed.date) })}</span>
          )}
        </div>
      )}
    </div>
  );
}
