/**
 * 日程页里待办操作的回执：新建待办 / 转为待办成功后的 Toast（带撤销）。
 * 撤销直接调主进程命令，不依赖弹窗或抽屉是否还开着。
 */

import { toast } from "@tau/ui";
import type { CalendarEvent, TodoScheduleUndo, TodoItem } from "@/types";
import { formatTime } from "@/utils/calendar";
import { scheduleFormat, scheduleText } from "./i18n";
import { useScheduleMutations } from "./queries";

type Mutations = ReturnType<typeof useScheduleMutations>;

const whenText = (event: CalendarEvent) =>
  `${scheduleFormat.monthDay(event.startDate)} ${
    event.allDay || event.startTime == null
      ? scheduleText("time.allDay")
      : formatTime(event.startTime)
  }`;

export function scheduleCreatedTodoToast(
  mutations: Mutations,
  item: TodoItem,
  event: CalendarEvent,
  undo: TodoScheduleUndo
) {
  toast.success(
    scheduleText("feedback.todoCreated", { title: item.title, when: whenText(event) }),
    {
      action: {
        get label() {
          return scheduleText("action.undo");
        },
        onClick: () =>
          void mutations
            .deleteCreatedTodo(item, undo)
            .catch(() => toast.error(scheduleText("feedback.undoFailed"))),
      },
    }
  );
}

export function convertedTodoToast(
  mutations: Mutations,
  result: { item: TodoItem; event: CalendarEvent; undo: TodoScheduleUndo }
) {
  toast.success(scheduleText("feedback.converted", { title: result.item.title }), {
    action: {
      get label() {
        return scheduleText("action.undo");
      },
      onClick: () =>
        void mutations
          .undoConvertEventToTodo({
            item: result.item,
            undo: result.undo,
          })
          .catch(() => toast.error(scheduleText("feedback.undoFailed"))),
    },
  });
}
