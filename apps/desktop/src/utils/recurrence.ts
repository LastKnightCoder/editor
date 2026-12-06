import dayjs from "dayjs";
import { TodoRecurrence } from "@/types";
import { taskOccurrencesInRange } from "@tau/shared/task-assistant";
import { calendarOccurrencesInRange } from "@tau/shared/calendar-utils";

/**
 * Check if a specific date is scheduled for a recurrence pattern
 */
export const isDateScheduledForRecurrence = (
  recurrence: TodoRecurrence,
  day: dayjs.Dayjs
): boolean => {
  if (recurrence.segments?.length)
    return taskOccurrencesInRange(
      recurrence.segments,
      recurrence.occurrenceState ?? {},
      day.format("YYYY-MM-DD"),
      day.format("YYYY-MM-DD")
    ).some(entry => !entry.state.skipped);
  const dateMs = day.startOf("day").valueOf();
  return calendarOccurrencesInRange(recurrence, dateMs, dateMs).length > 0;
};
