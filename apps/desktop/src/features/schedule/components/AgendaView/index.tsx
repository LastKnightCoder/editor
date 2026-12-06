import { scheduleText, scheduleFormat, useScheduleI18n } from "../../i18n";
import { useMemo } from "react";
import dayjs from "dayjs";
import { CalendarRange } from "lucide-react";
import { cn } from "@tau/ui";
import { FadeScroll } from "@tau/ui";
import { useScheduleStore } from "../../uiStore";
import { useCalendarCatalog, useCalendarEvents } from "../../queries";
import type { CalendarEvent } from "@/types";
import { usePeekStore } from "../../peekStore";
import { AgendaRow } from "../AgendaRow";
import { EventContextMenu } from "../EventContextMenu";
import { useEventDecor } from "../EventTitle";

/** 当月按天分组：全天与跨天日程在其覆盖的每一天出现（legacy 只列单日定时日程） */
function groupEventsByDay(events: CalendarEvent[], year: number, month: number) {
  const monthStart = dayjs(new Date(year, month - 1, 1));
  const days: { key: string; date: dayjs.Dayjs; events: CalendarEvent[] }[] = [];
  for (let d = monthStart; d.month() === monthStart.month(); d = d.add(1, "day")) {
    const ts = d.valueOf();
    const dayEvents = events
      .filter(event => {
        const start = dayjs(event.startDate).startOf("day").valueOf();
        const end = event.endDate ? dayjs(event.endDate).startOf("day").valueOf() : start;
        return ts >= start && ts <= end;
      })
      .sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        return (a.startTime ?? Infinity) - (b.startTime ?? Infinity);
      });
    if (dayEvents.length) days.push({ key: d.format("YYYY-MM-DD"), date: d, events: dayEvents });
  }
  return days;
}

const AgendaView = () => {
  useScheduleI18n();

  const currentDate = useScheduleStore(s => s.currentDate);
  const { calendars } = useCalendarCatalog();
  const peek = usePeekStore(s => s.peek);
  const { events } = useCalendarEvents();
  const decorOf = useEventDecor(events);

  const date = new Date(currentDate);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const days = useMemo(() => groupEventsByDay(events ?? [], year, month), [events, year, month]);
  const today = dayjs().startOf("day");

  if (days.length === 0) {
    return (
      <div className="text-ink-2 grid h-full place-items-center text-center">
        <div>
          <div className="bg-hover mx-auto mb-3 grid size-12 place-items-center rounded-[14px]">
            <CalendarRange className="size-6" strokeWidth={1.5} />
          </div>
          <p className="text-ink-1 text-tau-title font-semibold">{scheduleText("agenda.empty")}</p>
          <p className="text-tau-meta mt-1">{scheduleText("agenda.emptyHint")}</p>
        </div>
      </div>
    );
  }

  // 离纸底留 16px，滚动条不贴纸缘；外层 8px + FadeScroll 右侧 6px 透明边 + pr-[18px] = 内容离右栏 32px
  return (
    <FadeScroll className="mb-4 h-[calc(100%-16px)] pt-1 pr-[18px] pb-2.5 pl-1.5">
      {days.map(({ key, date: day, events: dayEvents }, index) => {
        const isToday = day.isSame(today, "day");
        return (
          <div
            key={key}
            className={cn(
              "grid grid-cols-[112px_minmax(0,1fr)] gap-4 py-3",
              index > 0 && "shadow-[0_-1px_0_var(--tau-line-2)]"
            )}
          >
            <div className="flex flex-col">
              <b
                className={cn(
                  "font-tau-mono text-[22px] font-medium tabular-nums leading-[1.1]",
                  isToday && "text-accent-text"
                )}
              >
                {scheduleFormat.shortDate(day.valueOf())}
              </b>
              <span className={cn("text-ink-3 text-tau-sm mt-0.5", isToday && "text-accent-text")}>
                {scheduleFormat.weekday(day.valueOf())}
                {isToday && scheduleText("date.todaySuffix")}
              </span>
            </div>
            <div className="flex flex-col gap-0.5">
              {dayEvents.map(event => (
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
                    onClick={() => peek(event)}
                  />
                </EventContextMenu>
              ))}
            </div>
          </div>
        );
      })}
    </FadeScroll>
  );
};

export default AgendaView;
