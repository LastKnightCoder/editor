import { todoTranslator } from "./i18n";
// 任务完成状态切换（含循环任务的当日完成语义），首页摘要与任务中心共用。

import * as tauri from "../../services/tauri";
import type { TodoItem, TodoRecurrenceDay } from "../../types";
import { getQueryClient } from "../../router";
import { getTodayNormalized } from "./recurrence";
import { useTodoStore } from "./store/useTodoStore";

export function isItemCompletedToday(
  item: TodoItem,
  todayCompletions?: Record<number, TodoRecurrenceDay | null>
): boolean {
  if (item.type === "recurring") {
    return todayCompletions?.[item.id]?.completedAt != null;
  }
  return item.isCompleted;
}

export async function toggleTodoComplete(
  item: TodoItem,
  isCompleted: boolean,
  onError: (error: unknown, fallback: string) => void
): Promise<void> {
  try {
    if (item.type === "recurring") {
      const today = getTodayNormalized();
      let recurrence = item.recurrence ?? (await tauri.todoGetRecurrenceByItem(item.id));
      if (!recurrence) {
        recurrence = await tauri.todoCreateRecurrence({
          todoItemId: item.id,
          type: "daily",
          interval: 1,
          startDate: today,
        });
      }
      if (isCompleted) {
        await tauri.todoCompleteRecurrence(recurrence.id, today);
      } else {
        await tauri.todoUncompleteRecurrence(recurrence.id, today);
      }
      // recurring 打卡绕过了 store 封装，这里手动失效缓存驱动订阅刷新
      getQueryClient().invalidateQueries({ queryKey: ["todo"] });
      return;
    }
    await useTodoStore.getState().toggleCompleteCascade({ id: item.id, isCompleted });
  } catch (error) {
    onError(error, todoTranslator.t("error.complete"));
  }
}
