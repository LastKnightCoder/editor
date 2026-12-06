/**
 * 日程统一右键菜单（月 / 周 / 议程 / 当日时间线共用）：
 * 惰性挂载菜单内容（首次右键才挂接业务 hooks），避免日历网格渲染百条事件时产生额外订阅或破坏单测隔离。
 */

import { useState, type ReactNode } from "react";
import {
  CalendarDays,
  CircleCheck,
  Copy,
  ExternalLink,
  Link2,
  PanelRightOpen,
  Play,
  Trash2,
} from "lucide-react";
import { ContextMenu, Menu, cn, toast } from "@tau/ui";
import { addCalendarDays, calendarDayDifference } from "@tau/shared/calendar-utils";
import { startPomodoroSession, updatePomodoroBinding } from "@/commands/pomodoro";
import { openPomodoroMiniWindow } from "@/commands/window";
import { isElectron } from "@/electron";
import { useActivePomodoro } from "@/hooks/useActivePomodoro";
import { usePage } from "@/page/PageProvider";
import { pomoFormat, pomoText, pomoValue, usePomodoroI18n } from "@/features/pomodoro/i18n";
import { sameTarget } from "@/features/pomodoro/bindTargets";
import { usePomodoroPresets } from "@/features/pomodoro/queries";
import { PresetDot } from "@/features/pomodoro/components/PomodoroBits";
import type {
  Calendar,
  CalendarEvent,
  CalendarRecurrenceScope,
  PomodoroBindTarget,
  PomodoroPreset,
} from "@/types";
import { getDateStart } from "@/utils/calendar";
import { isEditableEvent, TONE, toneStyle } from "../eventTone";
import { scheduleText, scheduleValue, useScheduleI18n } from "../i18n";
import { scheduleEventDelete } from "../pendingDeleteStore";
import { usePeekStore } from "../peekStore";
import { useScheduleMutations, useWritableCalendars } from "../queries";
import { ConvertToTodoDialog } from "./ConvertToTodoDialog";
import { RecurrenceScopeDialog } from "./EventDialog/EventRecurrenceField";
import type { EventDecor } from "./EventTitle";

type PendingDialog =
  | { kind: "delete-recurring" }
  | { kind: "move-recurring"; calendar: Calendar }
  | { kind: "convert" }
  | null;

const isRecurringSeries = (event: CalendarEvent) =>
  !event.isRecurringOverride && (event.recurrence != null || event.recurringMasterId != null);

export function EventContextMenu({
  event,
  calendars,
  decor,
  children,
}: {
  event: CalendarEvent;
  calendars: Calendar[];
  decor: EventDecor;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(false);
  const [pending, setPending] = useState<PendingDialog>(null);

  return (
    <div
      className="contents"
      onContextMenuCapture={() => {
        if (!mounted) setMounted(true);
      }}
    >
      <ContextMenu
        content={
          mounted ? (
            <EventContextMenuItems
              event={event}
              calendars={calendars}
              decor={decor}
              onRequestDialog={setPending}
            />
          ) : null
        }
      >
        {children}
      </ContextMenu>
      {pending !== null && (
        <EventContextMenuDialogs event={event} pending={pending} onClose={() => setPending(null)} />
      )}
    </div>
  );
}

function EventContextMenuItems({
  event,
  calendars,
  decor,
  onRequestDialog,
}: {
  event: CalendarEvent;
  calendars: Calendar[];
  decor: EventDecor;
  onRequestDialog: (next: PendingDialog) => void;
}) {
  useScheduleI18n();
  usePomodoroI18n();

  const writable = useWritableCalendars();
  const { createEvent, updateEvent, deleteEvent } = useScheduleMutations();
  const { navigator } = usePage();
  const activePomodoro = useActivePomodoro();
  const presets = usePomodoroPresets();

  const editable = isEditableEvent(event, calendars);
  const recurring = isRecurringSeries(event);
  const otherCalendars = writable.filter(c => c.id !== event.calendarId);
  const canFocus = !event.allDay && decor.kind !== "pomodoro";
  const isSingleDay =
    event.endDate == null || getDateStart(event.endDate) === getDateStart(event.startDate);
  const canConvert = editable && !recurring && event.todoItemId == null && isSingleDay;

  const focusTarget: PomodoroBindTarget = { kind: "event", eventId: event.id };
  const activeTarget: PomodoroBindTarget | null = activePomodoro
    ? activePomodoro.boundEventId != null
      ? { kind: "event", eventId: activePomodoro.boundEventId }
      : activePomodoro.boundTodoId != null
        ? { kind: "todo", todoId: activePomodoro.boundTodoId }
        : null
    : null;
  const alreadyFocused = Boolean(activePomodoro && sameTarget(activeTarget, focusTarget));

  const startFocusWith = (preset: PomodoroPreset) =>
    void startPomodoroSession({ presetId: preset.id, target: focusTarget })
      .then(() =>
        toast.success(pomoText("feedback.started", { name: pomoValue(preset.name) }), {
          action: isElectron
            ? {
                get label() {
                  return pomoText("ui.openMiniWindow");
                },
                onClick: () => void openPomodoroMiniWindow(),
              }
            : undefined,
        })
      )
      .catch(() => toast.error(pomoText("ui.couldNotStartFocusSession")));

  const duplicateToTomorrow = () => {
    const startDay = getDateStart(event.startDate);
    const tomorrowStart = addCalendarDays(startDay, 1);
    const spanDays =
      event.endDate != null ? calendarDayDifference(startDay, getDateStart(event.endDate)) : 0;
    const nextEndDate = event.endDate != null ? addCalendarDays(tomorrowStart, spanDays) : null;
    void createEvent({
      title: event.title,
      calendarId: event.calendarId,
      detailContentId: 0,
      startDate: tomorrowStart,
      endDate: nextEndDate,
      startTime: event.startTime,
      endTime: event.endTime,
      color: event.color,
      allDay: event.allDay,
      location: event.location ?? null,
    })
      .then(() =>
        toast.success(scheduleText("ctx.duplicated", { title: scheduleValue(event.title) }))
      )
      .catch(() => toast.error(scheduleText("feedback.saveFailed")));
  };

  const moveToCalendar = (target: Calendar) => {
    if (recurring) {
      onRequestDialog({ kind: "move-recurring", calendar: target });
      return;
    }
    void updateEvent({ ...event, calendarId: target.id })
      .then(() =>
        toast.success(scheduleText("ctx.movedCalendar", { calendar: scheduleValue(target.title) }))
      )
      .catch(() => toast.error(scheduleText("feedback.saveFailed")));
  };

  const handleDelete = () => {
    if (recurring) {
      onRequestDialog({ kind: "delete-recurring" });
      return;
    }
    const peekState = usePeekStore.getState();
    if (peekState.event?.id === event.id) peekState.close();
    scheduleEventDelete(event, () => deleteEvent(event.id));
  };

  return (
    <>
      <Menu.Item
        icon={<PanelRightOpen className="size-[15px]" strokeWidth={1.75} />}
        onSelect={() => usePeekStore.getState().peek(event)}
      >
        {scheduleText("ctx.open")}
      </Menu.Item>

      {editable && event.todoItemId == null && (
        <Menu.Item
          icon={<Copy className="size-[15px]" strokeWidth={1.75} />}
          onSelect={duplicateToTomorrow}
        >
          {scheduleText("ctx.duplicate")}
        </Menu.Item>
      )}

      {editable && otherCalendars.length > 0 && (
        <Menu.Submenu
          label={scheduleText("ctx.moveCalendar")}
          icon={<CalendarDays className="size-[15px]" strokeWidth={1.75} />}
        >
          {otherCalendars.map(target => (
            <Menu.Item
              key={target.id}
              icon={
                <span
                  style={toneStyle(target.color)}
                  className={cn("size-2 rounded-full bg-[var(--cal)]", TONE)}
                />
              }
              onSelect={() => moveToCalendar(target)}
            >
              {target.title}
            </Menu.Item>
          ))}
        </Menu.Submenu>
      )}

      {canFocus && (
        <>
          <Menu.Separator />
          {activePomodoro ? (
            <Menu.Item
              icon={<Link2 className="size-[15px]" strokeWidth={1.75} />}
              disabled={alreadyFocused}
              onSelect={() =>
                void updatePomodoroBinding(focusTarget)
                  .then(() =>
                    toast.success(
                      pomoText("feedback.bindingChanged", { name: pomoValue(event.title) })
                    )
                  )
                  .catch(() => toast.error(pomoText("ui.couldNotLink")))
              }
            >
              {alreadyFocused ? pomoText("state.focusing") : pomoText("ui.focusOnThis")}
            </Menu.Item>
          ) : presets.active.length === 1 ? (
            <Menu.Item
              icon={<Play className="size-[15px]" strokeWidth={1.75} />}
              onSelect={() => startFocusWith(presets.active[0])}
            >
              {scheduleText("ctx.startFocus")}
            </Menu.Item>
          ) : presets.active.length > 1 ? (
            <Menu.Submenu
              label={scheduleText("ctx.startFocus")}
              icon={<Play className="size-[15px]" strokeWidth={1.75} />}
            >
              {presets.active.map(preset => (
                <Menu.Item
                  key={preset.id}
                  icon={<PresetDot presetId={preset.id} />}
                  onSelect={() => startFocusWith(preset)}
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="truncate">{preset.name}</span>
                    <span className="text-ink-3 ml-auto shrink-0 tabular-nums">
                      {pomoFormat.presetShort(preset)}
                    </span>
                  </span>
                </Menu.Item>
              ))}
            </Menu.Submenu>
          ) : (
            <Menu.Item
              icon={<Play className="size-[15px]" strokeWidth={1.75} />}
              onSelect={() => navigator.push("pomodoro", {})}
            >
              {pomoText("ui.createAPresetOnTheFocusPage")}
            </Menu.Item>
          )}
        </>
      )}

      {event.todoItemId != null && (
        <Menu.Item
          icon={<ExternalLink className="size-[15px]" strokeWidth={1.75} />}
          onSelect={() => {
            if (event.todoItemId != null) navigator.push("todos", { selectedId: event.todoItemId });
          }}
        >
          {scheduleText("linked.open")}
        </Menu.Item>
      )}

      {canConvert && (
        <Menu.Item
          icon={<CircleCheck className="size-[15px]" strokeWidth={1.75} />}
          onSelect={() => onRequestDialog({ kind: "convert" })}
        >
          {scheduleText("convert.action")}
        </Menu.Item>
      )}

      {editable && (
        <>
          <Menu.Separator />
          <Menu.Item
            danger
            icon={<Trash2 className="size-[15px]" strokeWidth={1.75} />}
            onSelect={handleDelete}
          >
            {event.todoItemId != null
              ? scheduleText("action.deleteSchedule")
              : scheduleText("action.delete")}
          </Menu.Item>
        </>
      )}
    </>
  );
}

function EventContextMenuDialogs({
  event,
  pending,
  onClose,
}: {
  event: CalendarEvent;
  pending: Exclude<PendingDialog, null>;
  onClose: () => void;
}) {
  const { updateRecurringEvent, deleteRecurringEvent } = useScheduleMutations();

  if (pending.kind === "convert") {
    return (
      <ConvertToTodoDialog
        event={event}
        onOpenChange={open => {
          if (!open) onClose();
        }}
        onConverted={onClose}
      />
    );
  }

  const handleScope = (scope: CalendarRecurrenceScope) => {
    onClose();
    if (pending.kind === "delete-recurring") {
      void deleteRecurringEvent({
        masterId: event.recurringMasterId ?? event.id,
        occurrenceDate: event.occurrenceDate ?? event.startDate,
        expectedUpdateTime: event.updateTime,
        scope,
      })
        .then(() => {
          const peekState = usePeekStore.getState();
          if (peekState.event?.id === event.id) peekState.close();
        })
        .catch(() => toast.error(scheduleText("feedback.deleteFailed")));
      return;
    }
    void updateRecurringEvent({
      masterId: event.recurringMasterId ?? event.id,
      occurrenceDate: event.occurrenceDate ?? event.startDate,
      expectedUpdateTime: event.updateTime,
      scope,
      event: { ...event, calendarId: pending.calendar.id },
    })
      .then(() =>
        toast.success(
          scheduleText("ctx.movedCalendar", { calendar: scheduleValue(pending.calendar.title) })
        )
      )
      .catch(() => toast.error(scheduleText("feedback.saveFailed")));
  };

  return (
    <RecurrenceScopeDialog
      open
      mode={pending.kind === "delete-recurring" ? "delete" : "edit"}
      title={event.title}
      onClose={onClose}
      onSelect={handleScope}
    />
  );
}
