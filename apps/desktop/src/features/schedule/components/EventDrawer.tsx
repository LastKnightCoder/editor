/**
 * 日程详情抽屉（非模态 Drawer，纸内右侧整高，不压暗日历）：点任一视图里的日程打开，
 * 头部 = 标题 · 日期时间 · 日历 + 「开始专注」（定时、非番茄日程），正文即可编辑的表单（useEventForm），底栏删除 / 保存。
 * 与当日时间线抽屉同位：打开时暂代它，关掉回到时间线。Esc 经页面浮层仲裁关闭。
 *
 * 未保存修改守卫：所有关闭 / 换条请求（×、关闭、Esc、点别的日程）都经 peekStore，抽屉只在
 * 表单干净时跟随；有未保存修改则先确认「放弃修改」，选「继续编辑」把 store 拨回当前这条。
 *
 * 「更多」菜单：普通日程可「转为待办」（系统 / 归档日历不可）；待办安排可「在待办中打开」「解除关联」，
 * 正文顶部出来源条。
 */

import { scheduleText, scheduleFormat, scheduleValue, useScheduleI18n } from "../i18n";
import { useEffect, useRef, useState } from "react";
import type { CalendarEvent } from "@/types";
import {
  ArrowUpRight,
  Check,
  CircleCheck,
  ExternalLink,
  MoreHorizontal,
  Trash2,
  Unlink,
} from "lucide-react";
import {
  Button,
  ConfirmDialog,
  Drawer,
  IconButton,
  Menu,
  cn,
  toast,
  useRetainedValue,
} from "@tau/ui";
import { useOverlayDismiss, usePage } from "@/page/PageProvider";
import { useTodoSnapshot } from "@/features/todos/queries";
import { useCalendarCatalog, useEventConversionBlock, useScheduleMutations } from "../queries";
import { ConvertToTodoDialog } from "./ConvertToTodoDialog";
import { TONE, eventToneStyle } from "../eventTone";
import { usePeekStore } from "../peekStore";
import { eventTimeLabel } from "./AgendaRow";
import { useEventForm } from "./EventDialog/useEventForm";
import { FocusStartButton } from "@/features/pomodoro/components/FocusStartButton";
import { EventTitle, useEventDecor } from "./EventTitle";
import { ScheduleError } from "../errors";

export function EventDrawer({ className }: { className?: string }) {
  useScheduleI18n();

  const requested = usePeekStore(s => s.event);
  const close = usePeekStore(s => s.close);
  const { calendars } = useCalendarCatalog();
  /** 抽屉实际展示的日程（requested 经未保存守卫后才落到这里） */
  const [selected, setSelected] = useState<CalendarEvent | null>(null);
  /** 等待确认的请求：放弃修改后切到 next（null = 关闭） */
  const [pending, setPending] = useState<{ next: CalendarEvent | null } | null>(null);
  /** ConfirmDialog 确认后仍会回调 onOpenChange(false)：用它区分「放弃」与「继续编辑」 */
  const discarded = useRef(false);
  useOverlayDismiss(close, selected !== null && pending === null);
  /* 关闭时保留最后一条做退场动画 */
  const event = useRetainedValue(selected);
  const decorOf = useEventDecor(event ? [event] : []);
  const form = useEventForm(
    event,
    () => {
      close();
      toast.success(scheduleText("feedback.saved"));
    },
    { autoSave: true }
  );

  useEffect(() => {
    if (requested === selected) return;
    if (
      form.autoSaveEnabled &&
      (form.dirty || form.autoSaveStatus === "saving") &&
      form.autoSaveStatus !== "error" &&
      form.canFlushAutoSave
    ) {
      let cancelled = false;
      void form.flushAutoSave().then(saved => {
        if (cancelled) return;
        if (saved) setSelected(requested);
        else setPending({ next: requested });
      });
      return () => {
        cancelled = true;
      };
    } else if (form.dirty) {
      setPending({ next: requested });
    } else {
      setSelected(requested);
    }
    // 只响应外部请求；form 状态取本次渲染的值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requested]);

  const headerEvent = form.liveEvent ?? event;
  const calendar = headerEvent ? calendars.find(c => c.id === headerEvent.calendarId) : undefined;
  const { navigator } = usePage();
  const mutations = useScheduleMutations();
  const [converting, setConverting] = useState<CalendarEvent | null>(null);
  const linkedTodoId = event?.todoItemId ?? null;
  const conversion = useEventConversionBlock(event?.id ?? 0, !!event && linkedTodoId == null);
  const { snapshot } = useTodoSnapshot();
  const linkedTodo = linkedTodoId != null ? snapshot?.byId.get(linkedTodoId) : undefined;
  const linkedProject = linkedTodo
    ? snapshot?.groups.find(g => g.id === linkedTodo.groupId)?.title
    : undefined;
  /** 只有用户日历里、未关联任何待办的普通日程能转 */
  const blockLabels = {
    system: "convert.unavailableSystem",
    archived: "convert.unavailableArchived",
    linked: "convert.unavailableLinked",
    crossDay: "validation.todoSingleDay",
    invalidTime: "validation.todoTime",
  } as const;
  const convertBlocked = conversion.data
    ? scheduleText(blockLabels[conversion.data])
    : conversion.isError || conversion.data === undefined
      ? scheduleText("convert.unavailable")
      : null;
  const openTodo = (id: number) => navigator.push("todos", { selectedId: id });
  const unlink = async () => {
    if (!event || linkedTodoId == null) return;
    try {
      await mutations.unlinkTodoSchedule(event.id, linkedTodoId);
      toast.success(scheduleText("feedback.unlinked"));
    } catch (error) {
      if (error instanceof ScheduleError && error.code === "DATABASE_CHANGED") return;
      console.error("Failed to unlink schedule:", error);
      toast.error(scheduleText("feedback.unlinkFailed"));
    }
  };
  const moreMenu = event && !form.isSystemCalendarEvent && (
    <Menu
      align="end"
      trigger={
        <IconButton
          className="size-7"
          title={scheduleText("action.more")}
          aria-label={scheduleText("action.moreNamed", { name: scheduleValue(event.title) })}
        >
          <MoreHorizontal className="size-4" strokeWidth={1.75} />
        </IconButton>
      }
    >
      {linkedTodoId != null ? (
        <>
          <Menu.Item
            icon={<ExternalLink className="size-[15px]" strokeWidth={1.75} />}
            onSelect={() => openTodo(linkedTodoId)}
          >
            {scheduleText("linked.open")}
          </Menu.Item>
          <Menu.Item
            icon={<Unlink className="size-[15px]" strokeWidth={1.75} />}
            disabled={form.dirty}
            onSelect={() => void unlink()}
          >
            {scheduleText("linked.unlink")}
          </Menu.Item>
          {linkedTodo && (
            <>
              <Menu.Separator />
              <div className="text-ink-3 text-tau-tiny px-2.5 py-1">
                {scheduleText("linked.unlinkHint", { title: scheduleValue(linkedTodo.title) })}
              </div>
            </>
          )}
        </>
      ) : (
        <Menu.Item
          icon={<CircleCheck className="size-[15px]" strokeWidth={1.75} />}
          disabled={convertBlocked !== null || form.dirty}
          kbd={convertBlocked ?? undefined}
          onSelect={() => setConverting(event)}
        >
          {scheduleText("convert.action")}
        </Menu.Item>
      )}
    </Menu>
  );

  return (
    <>
      <Drawer
        modal={false}
        open={selected !== null}
        onOpenChange={open => !open && close()}
        label={scheduleText("event.details")}
        width={440}
        className={className}
        icon={
          headerEvent && (
            <i
              style={eventToneStyle(headerEvent, calendars)}
              className={cn("mt-[7px] block size-2.5 rounded-[3px] bg-[var(--cal)]", TONE)}
            />
          )
        }
        title={
          headerEvent && (
            <EventTitle
              event={headerEvent}
              decor={decorOf(headerEvent)}
              className="min-w-0 flex-1 truncate font-semibold"
            />
          )
        }
        actions={
          event && (
            <>
              {form.autoSaveEnabled && form.autoSaveStatus === "saving" && (
                <span className="text-ink-3 text-[11.5px] whitespace-nowrap">
                  {scheduleText("drawer.saving")}
                </span>
              )}
              {form.autoSaveEnabled && form.autoSaveStatus === "saved" && !form.dirty && (
                <span className="text-ok inline-flex items-center gap-1 text-[11.5px] whitespace-nowrap">
                  <Check className="size-3" strokeWidth={2} />
                  {scheduleText("drawer.saved")}
                </span>
              )}
              {form.autoSaveEnabled && form.autoSaveStatus === "error" && (
                <button
                  type="button"
                  onClick={() => void form.retryAutoSave()}
                  className="text-danger cursor-pointer text-[11.5px] whitespace-nowrap hover:underline"
                >
                  {scheduleText("drawer.saveFailed")} · {scheduleText("drawer.retry")}
                </button>
              )}
              {!event.allDay && decorOf(event).kind !== "pomodoro" && (
                <FocusStartButton
                  target={{ kind: "event", eventId: event.id }}
                  title={headerEvent?.title ?? event.title}
                />
              )}
              {moreMenu}
            </>
          )
        }
        subtitle={
          headerEvent && (
            <span className="font-tau-mono block truncate tabular-nums">
              {scheduleFormat.dateRange(headerEvent.startDate, headerEvent.endDate)} ·{" "}
              {eventTimeLabel(headerEvent)}
              {calendar && <span className="font-sans"> · {calendar.title}</span>}
            </span>
          )
        }
        footer={
          <>
            {!form.autoSaveEnabled && form.dirty && (
              <span className="text-warn text-tau-sm mr-auto">{scheduleText("event.unsaved")}</span>
            )}
            {!form.isSystemCalendarEvent && (form.autoSaveEnabled || !form.dirty) && (
              <Button
                variant="danger-soft"
                size="sm"
                icon={Trash2}
                disabled={form.saving}
                onClick={form.remove}
              >
                {linkedTodoId != null
                  ? scheduleText("action.deleteSchedule")
                  : scheduleText("action.delete")}
              </Button>
            )}
            <span className="flex-1" />
            <Button variant="secondary" size="sm" disabled={form.saving} onClick={close}>
              {scheduleText("action.close")}
            </Button>
            {!form.autoSaveEnabled && (
              <Button
                variant="primary"
                size="sm"
                loading={form.saving}
                disabled={!form.canSave}
                onClick={form.save}
              >
                {scheduleText("action.save")}
              </Button>
            )}
          </>
        }
      >
        {linkedTodoId != null && !form.isSystemCalendarEvent && (
          <div className="bg-ok-soft text-ink-1 text-tau-sm rounded-tau-md mb-2 flex items-center gap-2 px-2.5 py-2">
            <CircleCheck className="text-ok size-[14px] shrink-0" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 truncate">
              {scheduleText("linked.source", { project: scheduleValue(linkedProject ?? "") })}
            </span>
            <button
              type="button"
              className="text-accent-text inline-flex shrink-0 items-center gap-0.5 hover:underline"
              onClick={() => openTodo(linkedTodoId)}
            >
              {scheduleText("linked.open")}
              <ArrowUpRight className="size-3" strokeWidth={1.75} />
            </button>
          </div>
        )}
        {form.fields}
      </Drawer>

      <ConvertToTodoDialog
        event={converting}
        onOpenChange={open => !open && setConverting(null)}
        onConverted={() => {
          setConverting(null);
        }}
      />

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={open => {
          if (open) return;
          if (!discarded.current) {
            if (selected) usePeekStore.getState().peek(selected);
            else close();
          }
          discarded.current = false;
          setPending(null);
        }}
        danger
        title={scheduleText("discard.title")}
        context={event?.title}
        description={
          pending?.next
            ? scheduleText("discard.switchDescription")
            : scheduleText("discard.closeDescription")
        }
        cancelText={scheduleText("action.keepEditing")}
        confirmText={scheduleText("action.discard")}
        onConfirm={() => {
          discarded.current = true;
          // 关闭时 event 仍保留同一条（退场动画），表单不会自动重载：显式丢弃修改
          form.reset();
          setSelected(pending?.next ?? null);
        }}
      />
    </>
  );
}
