/**
 * 日程转为待办的确认框：只选项目（必填），其余按日程现有内容带过去；
 * 下方清单说明保留 / 移交 / 移除的内容（提醒、时区两行按需出现）。成功后 Toast 带撤销。
 */

import { useEffect, useState } from "react";
import { ArrowRightLeft, BellOff, Check, Folder, Globe } from "lucide-react";
import { Button, Dialog, DialogBody, Select, cn, toast } from "@tau/ui";
import type { CalendarEvent } from "@/types";
import { formatTime } from "@/utils/calendar";
import { useTodoGroups } from "@/features/todos/queries";
import { GroupDot } from "@/features/todos/components/TodoBits";
import { scheduleText, scheduleValue, useScheduleI18n } from "../i18n";
import { useEventReminders, useScheduleCommands, useScheduleMutations } from "../queries";
import { useScheduleStore } from "../uiStore";
import { convertedTodoToast } from "../todoFeedback";
import { ScheduleError } from "../errors";

export function ConvertToTodoDialog({
  event,
  onOpenChange,
  onConverted,
}: {
  /** 要转换的日程；null 即关闭 */
  event: CalendarEvent | null;
  onOpenChange(open: boolean): void;
  onConverted(): void;
}) {
  useScheduleI18n();
  const open = event !== null;
  const groups = useTodoGroups(open);
  const mutations = useScheduleMutations();
  const { assertCurrentDatabase } = useScheduleCommands();
  const reminders = useEventReminders(event?.id ?? 0, open).data ?? [];
  const lastGroupId = useScheduleStore(s => s.lastTodoGroupId);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setGroupId(null);
  }, [open, event?.id]);
  const effectiveGroupId =
    groupId != null && groups.some(g => g.id === groupId)
      ? groupId
      : (groups.find(g => g.id === lastGroupId)?.id ?? groups[0]?.id ?? null);

  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const foreignZone =
    event?.startTimeZone && event.startTimeZone !== deviceZone ? event.startTimeZone : null;

  const convert = async () => {
    if (!event || effectiveGroupId == null) return;
    setSaving(true);
    try {
      const result = await mutations.convertEventToTodo({
        eventId: event.id,
        groupId: effectiveGroupId,
      });
      assertCurrentDatabase();
      useScheduleStore.getState().setLastTodoGroupId(effectiveGroupId);
      convertedTodoToast(mutations, result);
      onConverted();
    } catch (error) {
      if (error instanceof ScheduleError && error.code === "DATABASE_CHANGED") return;
      console.error("Failed to convert event to todo:", error);
      toast.error(scheduleText("feedback.convertFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={scheduleText("convert.title")}
      locked={saving}
      size="sm"
      footer={
        <>
          <Button
            variant="secondary"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            {scheduleText("action.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={saving}
            disabled={effectiveGroupId == null}
            onClick={() => void convert()}
          >
            {scheduleText("convert.confirm")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <p className="text-ink-2">
          {scheduleText("convert.description", { title: scheduleValue(event?.title ?? "") })}
        </p>
        <div className="mt-3 grid grid-cols-[56px_1fr] items-center gap-2">
          <span className="text-ink-2 text-tau-meta flex items-center gap-1.5">
            <Folder className="text-ink-3 size-[15px]" strokeWidth={1.75} />
            {scheduleText("field.project")}
          </span>
          <Select
            size="sm"
            className="w-[250px]"
            options={groups.map(g => ({
              value: g.id,
              searchText: g.title,
              label: (
                <span className="flex items-center gap-2">
                  <GroupDot color={g.color} className="size-2" />
                  {g.title}
                </span>
              ),
            }))}
            value={effectiveGroupId}
            onValueChange={setGroupId}
            searchable={groups.length > 8}
            placeholder={scheduleText("field.chooseProject")}
          />
        </div>
        <ul className="bg-hover border-line-2 rounded-tau-md text-tau-sm mt-3 border py-1">
          <Fact icon={Check} tone="text-ok">
            {scheduleText("convert.keep")}
          </Fact>
          <Fact icon={ArrowRightLeft} tone="text-info">
            {scheduleText("convert.move")}
          </Fact>
          {reminders.length > 0 && (
            <Fact icon={BellOff} tone="text-warn">
              {scheduleText("convert.reminders", { count: reminders.length })}
              <span className="text-ink-3">{scheduleText("convert.remindersWhy")}</span>
            </Fact>
          )}
          {foreignZone && event?.startTime != null && (
            <Fact icon={Globe} tone="text-warn">
              {scheduleText("convert.zone", { time: formatTime(event.startTime) })}
              <span className="text-ink-3">
                {scheduleText("convert.zoneWhy", { zone: scheduleValue(foreignZone) })}
              </span>
            </Fact>
          )}
        </ul>
      </DialogBody>
    </Dialog>
  );
}

function Fact({
  icon: Icon,
  tone,
  children,
}: {
  icon: typeof Check;
  tone: string;
  children: React.ReactNode;
}) {
  return (
    <li className="text-ink-1 flex items-start gap-2.5 px-3.5 py-1.5">
      <Icon className={cn("mt-[3px] size-[14px] shrink-0", tone)} strokeWidth={1.75} />
      <span>{children}</span>
    </li>
  );
}
