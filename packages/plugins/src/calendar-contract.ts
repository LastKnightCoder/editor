import {
  CALENDAR_EVENT_RECURRENCE_SCOPES,
  TASK_WRITE_SCHEMAS,
  normalizeCalendarEventRecurrenceRule,
  validateTaskValue,
  type CalendarEventRecurrenceRule,
  type CalendarEventRecurrenceScope,
} from "@tau/shared/task-assistant";

export function readCalendarRecurrenceRule(value: unknown): CalendarEventRecurrenceRule | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("日程重复规则无效");
  const schema = TASK_WRITE_SCHEMAS.create_calendar_event.properties?.recurrence;
  if (!schema) throw new Error("缺少日程重复规则协议定义");
  validateTaskValue(schema, value);
  return JSON.parse(
    JSON.stringify(normalizeCalendarEventRecurrenceRule(value as CalendarEventRecurrenceRule))
  );
}

export function readCalendarRecurrenceScope(
  options: unknown
): CalendarEventRecurrenceScope | undefined {
  const scope = (options as { scope?: unknown } | undefined)?.scope;
  if (scope === undefined) return undefined;
  if (
    typeof scope !== "string" ||
    !(CALENDAR_EVENT_RECURRENCE_SCOPES as readonly string[]).includes(scope)
  )
    throw new Error("重复日程作用域须为 this、following 或 all");
  return scope as CalendarEventRecurrenceScope;
}
