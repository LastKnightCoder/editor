import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { Plus } from "lucide-react";
import { cn } from "@tau/ui";
import type PluginManager from "../../PluginManager";
import type { ColumnDef, RowData } from "../../types";
import type { DatePluginConfig } from "../../plugins/DatePlugin";
import { useDatabaseI18n, type DatabaseMessageKey } from "../../i18n";

import {
  getWeekDays,
  layoutTimedEvents,
  partitionWeekEvents,
  startOfLocalDay,
  type CalendarWeekEvent,
  type WeekDayCell,
} from "./weekModel";

const HOUR_HEIGHT = 52;
const HOURS = Array.from({ length: 24 }, (_, idx) => idx);

interface WeekGridProps {
  currentDate: number;
  weekStartsOn: 0 | 1;
  events: CalendarWeekEvent[];
  columns: ColumnDef[];
  pluginManager: PluginManager;
  theme: "light" | "dark";
  readonly: boolean;
  allowAddRow: boolean;
  dateConfig?: DatePluginConfig;
  onEventClick: (rowData: RowData) => void;
  onDateClick: (date: number) => void;
  onEventReschedule?: (rowId: string, nextStart: number, nextEnd: number | null) => void;
}

const emptyOnCellChange = () => {
  // no-op
};

const WeekGrid: React.FC<WeekGridProps> = memo(
  ({
    currentDate,
    weekStartsOn,
    events,
    columns,
    pluginManager,
    theme,
    readonly,
    allowAddRow,
    dateConfig,
    onEventClick,
    onDateClick,
    onEventReschedule,
  }) => {
    const { t } = useDatabaseI18n();
    const includeTime = Boolean(dateConfig?.showTime);
    const [dragOverCol, setDragOverCol] = useState<number | null>(null);
    const draggingEventRef = useRef<CalendarWeekEvent | null>(null);
    const timeScrollRef = useRef<HTMLDivElement>(null);

    const weekDays = useMemo(
      () => getWeekDays(currentDate, weekStartsOn),
      [currentDate, weekStartsOn]
    );
    const { spans, byDay } = useMemo(
      () => partitionWeekEvents(events, weekDays),
      [events, weekDays]
    );
    const spanLaneCount = useMemo(
      () => spans.reduce((max, item) => Math.max(max, item.lane + 1), 0),
      [spans]
    );

    // 卡片周视图上展示 1 个辅助标签列（优先单选列）
    const badgeColumn = useMemo(
      () =>
        columns.find(
          col =>
            !col.isPrimary && !col.hidden && pluginManager.hasCapability(col.type, "singleOption")
        ),
      [columns, pluginManager]
    );

    // 含时间周视图初始滚到 08:00
    useEffect(() => {
      if (includeTime && timeScrollRef.current) {
        timeScrollRef.current.scrollTop = 8 * HOUR_HEIGHT - 12;
      }
    }, [includeTime]);

    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    const handleDropOnDay = (targetDay: WeekDayCell) => {
      setDragOverCol(null);
      const dragged = draggingEventRef.current;
      draggingEventRef.current = null;
      if (!dragged || readonly || !onEventReschedule) return;
      const origStartDay = startOfLocalDay(dragged.startDate);
      const days = dayjs(targetDay.startMs).diff(origStartDay, "day");
      if (days === 0) return;
      const nextStart = dayjs(dragged.startDate).add(days, "day").valueOf();
      const nextEnd =
        dragged.endDate == null ? null : dayjs(dragged.endDate).add(days, "day").valueOf();
      onEventReschedule(dragged.id, nextStart, nextEnd);
    };

    const renderDayHeaders = () => (
      <div className="border-line-1 grid grid-cols-7 border-b">
        {weekDays.map(day => (
          <div
            key={day.colIndex}
            className={cn(
              "border-line-2 flex items-center justify-between border-r px-2.5 py-2 last:border-r-0",
              day.isWeekend && "bg-hover/40"
            )}
          >
            <span
              className={cn(
                "text-[11.5px]",
                day.isToday ? "text-accent-text font-medium" : "text-ink-3"
              )}
            >
              {t(`calendar.weekday.short.${day.isoWeekday}` as DatabaseMessageKey)}
            </span>
            <span
              className={cn(
                "grid size-6 place-items-center rounded-full font-mono text-[12px] font-medium",
                day.isToday ? "bg-accent text-ink-inverse" : "text-ink-1"
              )}
            >
              {day.dateNum}
            </span>
          </div>
        ))}
      </div>
    );

    const renderSpanBand = () => {
      if (spanLaneCount === 0) return null;
      return (
        <div className="border-line-1 bg-surface border-b py-1.5">
          {Array.from({ length: spanLaneCount }, (_, lane) => (
            <div key={lane} className="grid grid-cols-7 py-0.5">
              {spans
                .filter(item => item.lane === lane)
                .map(item => (
                  <button
                    key={item.event.id}
                    type="button"
                    onClick={() => onEventClick(item.event.rowData)}
                    style={{
                      gridColumn: `${item.startCol + 1} / span ${item.endCol - item.startCol + 1}`,
                    }}
                    className={cn(
                      "bg-accent-soft text-accent-text border-accent/25 mx-1 flex h-6 cursor-pointer items-center truncate border px-2 text-left text-[12px] font-medium transition-opacity hover:opacity-85",
                      item.continuesBefore ? "rounded-l-none border-l-0" : "rounded-l-[6px]",
                      item.continuesAfter ? "rounded-r-none border-r-0" : "rounded-r-[6px]"
                    )}
                    title={item.event.title}
                  >
                    <span className="truncate">
                      {includeTime &&
                        `${dayjs(item.event.startDate).format("HH:mm")}–${dayjs(item.event.endDate ?? item.event.startDate).format("HH:mm")} · `}
                      {item.event.title}
                    </span>
                  </button>
                ))}
            </div>
          ))}
        </div>
      );
    };

    if (!includeTime) {
      // 模式 A：纯日期列 → 7 列全高日程卡片周视图
      return (
        <div className="flex h-full flex-col overflow-hidden">
          {renderDayHeaders()}
          {renderSpanBand()}
          <div className="grid min-h-0 flex-1 grid-cols-7 overflow-y-auto">
            {weekDays.map(day => {
              const list = byDay[day.colIndex];
              const isDragTarget = dragOverCol === day.colIndex;
              return (
                <div
                  key={day.colIndex}
                  data-week-day={day.colIndex}
                  onDragOver={event => {
                    if (readonly || !onEventReschedule) return;
                    event.preventDefault();
                    setDragOverCol(day.colIndex);
                  }}
                  onDragLeave={() => {
                    if (dragOverCol === day.colIndex) setDragOverCol(null);
                  }}
                  onDrop={event => {
                    event.preventDefault();
                    handleDropOnDay(day);
                  }}
                  className={cn(
                    "group/day border-line-2 flex min-w-0 flex-col gap-1.5 border-r p-2 last:border-r-0 transition-colors",
                    day.isWeekend && "bg-hover/40",
                    isDragTarget && "bg-accent-soft/40 ring-accent ring-1 ring-inset"
                  )}
                >
                  {list.map(ev => {
                    const BadgeRenderer = badgeColumn
                      ? pluginManager.getPlugin(badgeColumn.type)?.Renderer
                      : undefined;
                    const badgeVal = badgeColumn ? ev.rowData[badgeColumn.id] : null;
                    return (
                      <div
                        key={ev.id}
                        draggable={!readonly && Boolean(onEventReschedule)}
                        onDragStart={() => {
                          draggingEventRef.current = ev;
                        }}
                        onDragEnd={() => {
                          draggingEventRef.current = null;
                          setDragOverCol(null);
                        }}
                        onClick={() => onEventClick(ev.rowData)}
                        className="border-line-1 bg-surface hover:border-accent shadow-card cursor-pointer rounded-[9px] border px-2.5 py-2 transition-colors"
                      >
                        <div className="text-ink-1 line-clamp-2 text-[12.5px] leading-[1.4] font-medium">
                          {ev.title}
                        </div>
                        {badgeColumn && BadgeRenderer && badgeVal != null && badgeVal !== "" && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1">
                            <BadgeRenderer
                              value={badgeVal}
                              column={badgeColumn}
                              theme={theme}
                              readonly
                              onCellValueChange={emptyOnCellChange}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {!readonly && allowAddRow && (
                    <button
                      type="button"
                      onClick={() => onDateClick(day.startMs)}
                      className="text-ink-3 hover:bg-hover hover:text-ink-1 mt-auto flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-[7px] text-[11.5px] opacity-0 transition-opacity group-hover/day:opacity-100 focus:opacity-100"
                    >
                      <Plus className="size-3.5" strokeWidth={1.75} />
                      <span>{t("calendar.addOnDay")}</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    // 模式 B：含时间日期列 → 顶部跨天条带 + 24 小时时间轴周视图
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <div className="grid shrink-0 grid-cols-[56px_1fr]">
          <div className="border-line-1 border-r border-b" />
          {renderDayHeaders()}
          {spanLaneCount > 0 && (
            <>
              <div className="border-line-1 text-ink-3 flex items-center justify-center border-r border-b text-[11px]">
                {t("calendar.multiDay")}
              </div>
              {renderSpanBand()}
            </>
          )}
        </div>

        <div
          ref={timeScrollRef}
          className="grid min-h-0 flex-1 grid-cols-[56px_1fr] overflow-y-auto"
        >
          <div className="border-line-1 border-r">
            {HOURS.map(hour => (
              <div
                key={hour}
                style={{ height: HOUR_HEIGHT }}
                className="text-ink-3 pr-2 text-right font-mono text-[11px] leading-none"
              >
                <span className="inline-block -translate-y-1.5">
                  {hour === 0 ? "" : `${String(hour).padStart(2, "0")}:00`}
                </span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7">
            {weekDays.map(day => {
              const list = byDay[day.colIndex];
              return (
                <div
                  key={day.colIndex}
                  data-week-time-col={day.colIndex}
                  style={{ height: HOURS.length * HOUR_HEIGHT }}
                  className={cn(
                    "border-line-2 relative border-r last:border-r-0",
                    day.isWeekend && "bg-hover/40"
                  )}
                >
                  {HOURS.map(hour => (
                    <div
                      key={hour}
                      style={{ height: HOUR_HEIGHT }}
                      onClick={() => {
                        if (!readonly && allowAddRow)
                          onDateClick(new Date(day.startMs).setHours(hour));
                      }}
                      className={cn(
                        "border-line-2 border-b",
                        !readonly && allowAddRow && "hover:bg-hover/60 cursor-pointer"
                      )}
                    />
                  ))}

                  {day.isToday && (
                    <div
                      style={{ top: (nowMinutes / 60) * HOUR_HEIGHT }}
                      className="bg-accent pointer-events-none absolute right-0 left-0 z-10 h-[1.5px]"
                    >
                      <span className="bg-accent absolute -top-[3px] -left-1 size-[7px] rounded-full" />
                    </div>
                  )}

                  {layoutTimedEvents(list).map(({ event: ev, start, end, lane, laneCount }) => {
                    const top = (start * HOUR_HEIGHT) / 60;
                    const height = Math.max(1, ((end - start) * HOUR_HEIGHT) / 60 - 2);
                    const timeLabel = dayjs(ev.startDate).format("HH:mm");
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={event => {
                          event.stopPropagation();
                          onEventClick(ev.rowData);
                        }}
                        style={{
                          top,
                          height,
                          left: `calc(${(100 * lane) / laneCount}% + 1px)`,
                          width: `calc(${100 / laneCount}% - 2px)`,
                        }}
                        className="bg-accent-soft text-accent-text border-accent absolute z-20 cursor-pointer overflow-hidden rounded-[6px] border-l-[3px] px-1.5 py-1 text-left text-[11.5px] transition-opacity hover:opacity-90"
                        title={`${timeLabel} ${ev.title}`}
                      >
                        <div className="font-mono text-[10.5px] leading-tight opacity-80">
                          {timeLabel}
                        </div>
                        <div className="truncate leading-tight font-medium">{ev.title}</div>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }
);

WeekGrid.displayName = "WeekGrid";

export default WeekGrid;
