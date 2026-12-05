import { useQuery } from "@tanstack/react-query";
import * as tauri from "../../services/tauri";
import type { TodoItem } from "../../types";
import { useLocalDay } from "../../hooks/useLocalDay";
import { summarizeRecurrenceDays } from "./recurrence";
import { useTodoRecurrenceDays } from "./queries";

export function useRecurringTaskStatus(todoItem: TodoItem | null) {
  const today = useLocalDay();
  const recurring = todoItem?.type === "recurring";
  const id = todoItem?.id ?? 0;
  const loadRule = recurring && !todoItem.recurrence;
  const rule = useQuery({
    queryKey: ["todo", "recurrence", id],
    queryFn: () => tauri.todoGetRecurrenceByItem(id),
    enabled: loadRule,
    staleTime: 30_000,
  });
  const daysQuery = useTodoRecurrenceDays(recurring ? [id] : [], today, today);
  const days = daysQuery.data?.[id] ?? [];
  const todayCompletion = summarizeRecurrenceDays(days);
  return {
    isLoading: recurring && (daysQuery.isPending || (loadRule && rule.isPending)),
    isTodayCompleted: todayCompletion?.completedAt != null,
    isTodaySkipped: todayCompletion?.skipped ?? false,
    isTodayScheduled: days.length > 0,
    todayCompletion,
    recurrence: recurring ? (todoItem.recurrence ?? rule.data ?? null) : null,
    error: daysQuery.error ?? (loadRule ? rule.error : null),
  };
}

export default useRecurringTaskStatus;
