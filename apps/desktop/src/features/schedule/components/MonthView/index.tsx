/**
 * 月视图（整块大面板 + 格内细线，含邻月日期）。
 *
 * 交互：单击格子 = 选中这一天（右栏当日时间线跟随）；双击 = 新建全天日程；
 * 拖过多天 = 新建跨天日程；待办拖入日期 = 新建全天安排；点日程 = 速览浮层。
 * 布局：所有日程参与 assignMonthViewLevels 统一分层（legacy 算法原样复用），
 * 全天 / 跨天画软底条，单日定时画色点行；放不下的收进「还有 N 项」。
 */

import { scheduleText, scheduleValue, scheduleFormat, useScheduleI18n } from "../../i18n";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Dialog, DialogBody, cn, toast } from "@tau/ui";
import { addCalendarDays, calendarDayDifference } from "@tau/shared/calendar-utils";
import { promptAppUpgradeFromError } from "@/app/upgradePromptStore";
import type { CalendarEvent, UpdateCalendarEvent } from "@/types";
import { useScheduleStore } from "../../uiStore";
import { useCalendarCatalog, useCalendarEvents, useScheduleMutations } from "../../queries";
import { isEditableEvent } from "../../eventTone";
import { useDateRangeDrag } from "@/hooks/useDateRangeDrag";
import { getDateStart, getMonthGridRange, isToday } from "@/utils/calendar";
import { assignMonthViewLevels, type MonthEventSpan } from "@/utils/eventLayoutAlgorithm";
import { usePeekStore } from "../../peekStore";
import {
  holidayDateKey,
  resolveShowHolidayBadges,
  useCalendarHolidays,
} from "../../useCalendarHolidays";
import { RecurrenceScopeDialog } from "../EventDialog/EventRecurrenceField";
import { AllDayBar, TimedChip } from "../EventChips";
import { EventContextMenu } from "../EventContextMenu";
import { useEventDecor } from "../EventTitle";
import { AgendaRow } from "../AgendaRow";
import { isTodoDrag, readTodoDrag, useScheduleTodo } from "../../todoDrop";

const EVENT_DRAG_TYPE = "application/x-tau-calendar-event";

interface EventDragPayload {
  eventId: number;
  anchorDay: number;
}

const isEventDrag = (e: DragEvent) =>
  Array.from(e.dataTransfer?.types ?? []).includes(EVENT_DRAG_TYPE);

function readEventDrag(e: DragEvent): EventDragPayload | null {
  try {
    const raw = e.dataTransfer.getData(EVENT_DRAG_TYPE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EventDragPayload>;
    if (
      typeof parsed.eventId === "number" &&
      Number.isInteger(parsed.eventId) &&
      parsed.eventId > 0 &&
      typeof parsed.anchorDay === "number" &&
      Number.isFinite(parsed.anchorDay)
    ) {
      return { eventId: parsed.eventId, anchorDay: parsed.anchorDay };
    }
  } catch {
    /* 忽略无效拖拽数据 */
  }
  return null;
}

/** 日期行高度（事件条从这里往下排） */
const DATE_AREA = 32;
/** 每层事件占位：20px 条 + 2px 间距 */
const LEVEL_HEIGHT = 22;
/** 「还有 N 项」行高 */
const MORE_HEIGHT = 20;
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

type SpanType = MonthEventSpan["spanType"];
type GridSpan = Omit<MonthEventSpan, "eventId">;

/** 按网格下标切成逐行的条 */
function spansBetween(startIndex: number, endIndex: number) {
  const spans: GridSpan[] = [];
  const startRow = Math.floor(startIndex / 7);
  const endRow = Math.floor(endIndex / 7);
  for (let row = startRow; row <= endRow; row++) {
    const startCol = row === startRow ? startIndex % 7 : 0;
    const endCol = row === endRow ? endIndex % 7 : 6;
    const spanType: SpanType =
      startRow === endRow
        ? "single"
        : row === startRow
          ? "start"
          : row === endRow
            ? "end"
            : "middle";
    spans.push({ startCol, endCol, row, width: endCol - startCol + 1, spanType });
  }
  return spans;
}

const MonthView = () => {
  const { locale } = useScheduleI18n();

  const currentDate = useScheduleStore(s => s.currentDate);
  const showHolidayPref = useScheduleStore(s => s.showHolidayBadges);
  const { calendars } = useCalendarCatalog();
  const editingEvent = useScheduleStore(s => s.editingEvent);
  const { setEditingEvent, setCurrentDate } = useScheduleStore.getState();
  const peek = usePeekStore(s => s.peek);
  const { events } = useCalendarEvents();
  const { updateEvent, updateRecurringEvent } = useScheduleMutations();
  const decorOf = useEventDecor(events);
  const scheduleTodo = useScheduleTodo();

  const [dropDay, setDropDay] = useState<number | null>(null);
  const [moreDay, setMoreDay] = useState<number | null>(null);
  const [pending, setPending] = useState<{ start: number; end: number } | null>(null);
  const [recurringDrag, setRecurringDrag] = useState<{
    event: CalendarEvent;
    next: UpdateCalendarEvent;
  } | null>(null);
  const draggingEventRef = useRef<EventDragPayload | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState(0);

  // 当编辑对话框关闭时，清除待创建占位
  useEffect(() => {
    if (!editingEvent) setPending(null);
  }, [editingEvent]);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) setContainerHeight(entry.contentRect.height);
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const date = new Date(currentDate);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const selectedDay = getDateStart(currentDate);

  // 网格：首周周一起，含邻月日期，每格一个自然日时间戳
  const { grid, totalRows } = useMemo(() => {
    const range = getMonthGridRange(year, month);
    const first = new Date(range.start);
    const cells = Array.from({ length: range.rows * 7 }, (_, i) =>
      new Date(first.getFullYear(), first.getMonth(), first.getDate() + i).getTime()
    );
    return { grid: cells, totalRows: range.rows };
  }, [year, month]);
  const showHolidayBadges = resolveShowHolidayBadges(showHolidayPref, locale);
  const holidayBadges = useCalendarHolidays(
    [new Date(grid[0]).getFullYear(), new Date(grid[grid.length - 1]).getFullYear()],
    showHolidayBadges
  );
  const gridIndex = (ts: number) => grid.indexOf(getDateStart(ts));

  useEffect(() => {
    const clearDrop = () => {
      setDropDay(null);
      draggingEventRef.current = null;
    };
    clearDrop();
    document.addEventListener("dragend", clearDrop);
    return () => document.removeEventListener("dragend", clearDrop);
  }, [year, month]);

  const dayAtClientPoint = (clientX: number, clientY: number): number | null => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      x < 0 ||
      y < 0 ||
      x >= rect.width ||
      y >= rect.height
    )
      return null;
    const col = Math.floor((x / rect.width) * 7);
    const row = Math.floor((y / rect.height) * totalRows);
    return grid[row * 7 + col] ?? null;
  };

  // 日程条覆盖日期格，落点按整个网格坐标计算，避免依赖事件目标。
  const dayAtDrop = (e: DragEvent<HTMLDivElement>): number | null =>
    dayAtClientPoint(e.clientX, e.clientY);

  const commitEventMove = (payload: EventDragPayload, targetDay: number) => {
    const event = (events ?? []).find(ev => ev.id === payload.eventId);
    if (!event || !isEditableEvent(event, calendars)) return;
    const deltaDays = calendarDayDifference(payload.anchorDay, targetDay);
    if (!deltaDays) return;
    const nextStartDate = addCalendarDays(getDateStart(event.startDate), deltaDays);
    const nextEndDate =
      event.endDate != null ? addCalendarDays(getDateStart(event.endDate), deltaDays) : null;
    const nextEvent: UpdateCalendarEvent = {
      ...event,
      startDate: nextStartDate,
      endDate: nextEndDate,
    };
    if (event.recurrence && !event.isRecurringOverride) {
      setRecurringDrag({ event, next: nextEvent });
      return;
    }
    void updateEvent(nextEvent).catch(error => {
      if (
        promptAppUpgradeFromError(error, {
          reason: "calendar-timezone-drag",
          context: event.title,
        })
      ) {
        return;
      }
      toast.error(scheduleText("feedback.adjustFailed"));
    });
  };

  const eventsOfDay = (day: number) =>
    (events ?? []).filter(event => {
      const start = getDateStart(event.startDate);
      const end = event.endDate ? getDateStart(event.endDate) : start;
      return day >= start && day <= end;
    });

  // 所有日程裁到网格范围内切段，参与统一分层
  const layoutInput = useMemo(() => {
    const first = grid[0];
    const last = grid[grid.length - 1];
    return (events ?? []).flatMap(event => {
      const start = Math.max(getDateStart(event.startDate), first);
      const end = Math.min(event.endDate ? getDateStart(event.endDate) : start, last);
      if (end < first || start > last) return [];
      const spans = spansBetween(gridIndex(start), gridIndex(end)).map(span => ({
        ...span,
        eventId: event.id,
      }));
      return [{ event, spans }];
    });
    // gridIndex 依赖 grid
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, grid]);

  const rowLayout = useMemo(() => {
    const rowHeight = containerHeight / totalRows;
    // 可用于事件的高度（预留「还有 N 项」的空间）
    const maxLevels = Math.max(1, Math.floor((rowHeight - DATE_AREA - MORE_HEIGHT) / LEVEL_HEIGHT));
    const result = assignMonthViewLevels(layoutInput, maxLevels, "durationFirst");
    const byId = new Map(layoutInput.map(item => [item.event.id, item.event]));
    return Array.from(result.values()).flatMap(items =>
      items.flatMap(item => {
        const event = byId.get(item.eventId);
        return event ? [{ event, span: item.span, level: item.level }] : [];
      })
    );
  }, [layoutInput, containerHeight, totalRows]);

  const createAllDay = (start: number, end: number) => {
    const target = calendars.find(c => !c.isInSystemGroup && !c.archived);
    if (!target) {
      toast.warning(scheduleText("feedback.createCalendarFirst"));
      return;
    }
    setPending({ start, end });
    setEditingEvent({
      id: 0,
      createTime: Date.now(),
      updateTime: Date.now(),
      calendarId: target.id,
      title: "",
      detailContentId: 0,
      startDate: start,
      endDate: start === end ? null : end,
      startTime: null,
      endTime: null,
      color: null,
      allDay: true,
    });
  };

  // 拖过两天及以上才建跨天日程；原地按下抬起交给 click / dblclick
  const { isDragging, selectedRange, handleMouseDown, handleMouseEnter, handleMouseUp } =
    useDateRangeDrag({
      onSelect: (a, b) => {
        if (a !== b) createAllDay(grid[a], grid[b]);
      },
    });

  useEffect(() => {
    if (!isDragging) return;
    document.addEventListener("mouseup", handleMouseUp);
    return () => document.removeEventListener("mouseup", handleMouseUp);
  }, [isDragging, handleMouseUp]);

  const cellWidth = 100 / 7;
  const rowPercent = 100 / totalRows;
  const lastRowStart = (totalRows - 1) * 7;
  const barPosition = (span: GridSpan, level: number) => ({
    left: `calc(${span.startCol * cellWidth}% + 4px)`,
    width: `calc(${span.width * cellWidth}% - 8px)`,
    top: `calc(${span.row * rowPercent}% + ${DATE_AREA + level * LEVEL_HEIGHT}px)`,
  });

  const previewSpans =
    isDragging && selectedRange && selectedRange.start !== selectedRange.end
      ? spansBetween(selectedRange.start, selectedRange.end)
      : pending && gridIndex(pending.start) >= 0
        ? spansBetween(
            gridIndex(pending.start),
            Math.max(gridIndex(pending.start), gridIndex(pending.end))
          )
        : [];

  const moreList =
    moreDay !== null
      ? eventsOfDay(moreDay).sort((a, b) => {
          if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
          return (a.startTime ?? Infinity) - (b.startTime ?? Infinity);
        })
      : [];

  return (
    <div className="flex h-full flex-col pt-1 pr-[18px] pb-4 pl-1.5">
      <RecurrenceScopeDialog
        open={recurringDrag !== null}
        mode="edit"
        title={recurringDrag?.event.title}
        onClose={() => setRecurringDrag(null)}
        onSelect={scope => {
          const pendingMove = recurringDrag;
          setRecurringDrag(null);
          if (!pendingMove) return;
          void updateRecurringEvent({
            masterId: pendingMove.event.recurringMasterId ?? pendingMove.event.id,
            occurrenceDate: pendingMove.event.occurrenceDate ?? pendingMove.event.startDate,
            expectedUpdateTime: pendingMove.event.updateTime,
            scope,
            event: pendingMove.next,
          }).catch(() => toast.error(scheduleText("feedback.adjustFailed")));
        }}
      />
      <div className="grid flex-none grid-cols-7 pt-2 pb-1.5">
        {WEEKDAYS.map(day => (
          <span key={day} className="text-ink-3 pl-2.5 text-[12px]">
            {scheduleFormat.weekdayFromMonday(day)}
          </span>
        ))}
      </div>

      <div
        ref={containerRef}
        data-month-grid
        className="relative grid min-h-0 flex-1 grid-cols-7"
        style={{ gridTemplateRows: `repeat(${totalRows}, minmax(0, 1fr))` }}
        onDragOver={e => {
          const todoDrag = isTodoDrag(e);
          const eventDrag = !todoDrag && (isEventDrag(e) || draggingEventRef.current !== null);
          if (!todoDrag && !eventDrag) return;
          const day = dayAtDrop(e);
          setDropDay(day);
          if (day === null) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = todoDrag ? "copy" : "move";
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropDay(null);
        }}
        onDrop={e => {
          setDropDay(null);
          if (isTodoDrag(e)) {
            e.preventDefault();
            e.stopPropagation();
            const todoId = readTodoDrag(e);
            const day = dayAtDrop(e);
            if (todoId !== null && day !== null) void scheduleTodo(todoId, day, null);
            return;
          }
          if (isEventDrag(e) || draggingEventRef.current !== null) {
            e.preventDefault();
            e.stopPropagation();
            const payload = readEventDrag(e) ?? draggingEventRef.current;
            draggingEventRef.current = null;
            const day = dayAtDrop(e);
            if (payload !== null && day !== null) commitEventMove(payload, day);
          }
        }}
      >
        {grid.map((day, index) => {
          const outside = new Date(day).getMonth() !== month - 1;
          const selected = day === selectedDay;
          const col = index % 7;
          const shown = new Set(
            rowLayout
              .filter(
                item =>
                  item.span.row === Math.floor(index / 7) &&
                  col >= item.span.startCol &&
                  col <= item.span.endCol
              )
              .map(item => item.event.id)
          ).size;
          const moreCount = eventsOfDay(day).length - shown;

          const holidayKind = showHolidayBadges ? holidayBadges[holidayDateKey(day)] : undefined;

          return (
            <div
              key={day}
              data-month-day={day}
              onClick={() => {
                if (!isDragging && day !== selectedDay) setCurrentDate(day);
              }}
              onDoubleClick={() => createAllDay(day, day)}
              onMouseDown={handleMouseDown(index)}
              onMouseEnter={() => handleMouseEnter(index)}
              className={cn(
                "border-line-2 relative flex cursor-pointer select-none flex-col transition-colors duration-[160ms]",
                col !== 6 && "border-r",
                index < lastRowStart && "border-b",
                dropDay === day ? "bg-accent-soft" : selected ? "bg-selected" : "hover:bg-hover"
              )}
            >
              <div className="flex h-[30px] items-center justify-between px-2 pt-1">
                <span
                  className={cn(
                    "font-tau-mono grid h-[22px] min-w-[22px] place-items-center rounded-full px-[5px] text-[12px] tabular-nums",
                    outside ? "text-ink-3" : "text-ink-2",
                    isToday(day) && "bg-accent text-ink-inverse font-semibold"
                  )}
                >
                  {new Date(day).getDate()}
                </span>
                {holidayKind && (
                  <span
                    className={cn(
                      "inline-flex h-[16px] items-center rounded-[4px] px-1 text-[10px] leading-none font-medium",
                      holidayKind === "off" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn",
                      outside && "opacity-55"
                    )}
                  >
                    {scheduleText(holidayKind === "off" ? "holiday.off" : "holiday.work")}
                  </span>
                )}
              </div>
              <div className="flex-1" />
              {moreCount > 0 && (
                <button
                  type="button"
                  className="text-ink-2 hover:text-ink-1 flex h-5 shrink-0 items-center px-[11px] text-[11.5px]"
                  onClick={e => {
                    e.stopPropagation();
                    setMoreDay(day);
                  }}
                  onMouseDown={e => e.stopPropagation()}
                >
                  {scheduleText("more.items", { count: moreCount })}
                </button>
              )}
            </div>
          );
        })}

        {/* 事件层：全天 / 跨天 = 软底色条；单日定时 = 色点 + 时间 */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {rowLayout.map(({ event, span, level }) => {
            const editable = isEditableEvent(event, calendars);
            const common = {
              event,
              calendars,
              decor: decorOf(event),
              onClick: () => peek(event),
              className: "pointer-events-auto absolute",
              style: { ...barPosition(span, level), zIndex: 10 + level },
              draggable: editable,
              onDragStart: editable
                ? (e: DragEvent<HTMLDivElement>) => {
                    e.stopPropagation();
                    const anchorDay =
                      dayAtClientPoint(e.clientX, e.clientY) ?? getDateStart(event.startDate);
                    const payload: EventDragPayload = { eventId: event.id, anchorDay };
                    draggingEventRef.current = payload;
                    e.dataTransfer.setData(EVENT_DRAG_TYPE, JSON.stringify(payload));
                    e.dataTransfer.effectAllowed = "move";
                  }
                : undefined,
              onDragEnd: editable
                ? () => {
                    draggingEventRef.current = null;
                    setDropDay(null);
                  }
                : undefined,
            };
            const multiDay =
              event.endDate !== null &&
              getDateStart(event.endDate) !== getDateStart(event.startDate);
            return (
              <EventContextMenu
                key={`${event.id}-${span.row}`}
                event={event}
                calendars={calendars}
                decor={common.decor}
              >
                {event.allDay || multiDay ? (
                  <AllDayBar
                    {...common}
                    continuesLeft={span.spanType === "middle" || span.spanType === "end"}
                    continuesRight={span.spanType === "middle" || span.spanType === "start"}
                  />
                ) : (
                  <TimedChip {...common} />
                )}
              </EventContextMenu>
            );
          })}

          {/* 拖拽预览 / 待创建占位 */}
          {previewSpans.map((span, idx) => (
            <div
              key={`preview-${idx}`}
              className={cn(
                "border-accent bg-accent-soft absolute z-[49] h-5 rounded-[6px] border-[1.5px] border-dashed",
                (span.spanType === "middle" || span.spanType === "end") &&
                  "rounded-l-none border-l-0",
                (span.spanType === "middle" || span.spanType === "start") &&
                  "rounded-r-none border-r-0"
              )}
              style={barPosition(span, 0)}
            />
          ))}
        </div>
      </div>

      <Dialog
        open={moreDay !== null}
        onOpenChange={next => {
          if (!next) setMoreDay(null);
        }}
        title={moreDay !== null ? scheduleFormat.monthDay(moreDay) : ""}
        subtitle={scheduleText("summary.events", { count: scheduleValue(moreList.length) })}
        size="lg"
      >
        <DialogBody>
          <div className="-mx-2.5 flex flex-col gap-0.5">
            {moreList.map(event => (
              <EventContextMenu
                key={event.id}
                event={event}
                calendars={calendars}
                decor={decorOf(event)}
              >
                <AgendaRow
                  event={event}
                  calendars={calendars}
                  decor={decorOf(event)}
                  onClick={() => {
                    setMoreDay(null);
                    peek(event);
                  }}
                />
              </EventContextMenu>
            ))}
          </div>
        </DialogBody>
      </Dialog>
    </div>
  );
};

export default MonthView;
