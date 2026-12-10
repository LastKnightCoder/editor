import { useToolsI18n } from "../tools.i18n";
import type { ToolMessageKey } from "../tools.messages";
// 确认卡的字段：把写入工具的入参翻译成「将会出现的那条待办 / 日程」。
// 清单名、日历名与修改前的旧值需要查一次本机数据；插件与未知工具列出入参的顶层字段。

import { useQuery } from "@tanstack/react-query";
import * as tauri from "../../../services/tauri";
import { eventView, todoView } from "../../../services/aiChat/taskTools";
import { formatCount, formatDue, formatEventRange, str } from "./format";

type Data = Record<string, unknown>;

export interface PreviewField {
  id: string;
  label: string;
  value: string;
  /** 修改前的值（划掉显示） */
  before?: string;
}

export interface ApprovalPreview {
  fields: PreviewField[];
  /** 需要用户特别注意的后果（连同子待办一起删除等） */
  warning?: string;
}

const TODO_TOOLS = new Set(["update_todo", "set_todo_completed", "delete_todo"]);
const EVENT_TOOLS = new Set(["update_calendar_event", "delete_calendar_event"]);

async function loadTodo(taskRef: number) {
  const [groups, item] = await Promise.all([
    tauri.todoListGroups(),
    tauri.todoGetItemById(taskRef),
  ]);
  if (!item) return null;
  const siblings = await tauri.todoListItems({ groupId: item.groupId });
  return {
    view: todoView(item, new Map(groups.map(group => [group.id, group.title]))),
    children: siblings.filter(value => value.parentId === item.id).length,
  };
}

function formatPriorityLabel(priority: unknown, t: (key: ToolMessageKey) => string): string | null {
  if (priority === "none") return t("priority.none");
  if (priority === "low") return t("priority.low");
  if (priority === "medium") return t("priority.medium");
  if (priority === "high") return t("priority.high");
  return null;
}

function formatTagsLabel(tags: unknown): string | null {
  if (!Array.isArray(tags)) return null;
  const list = tags.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return list.length > 0 ? list.map(tag => `#${tag.trim()}`).join(" ") : null;
}

function buildField(
  id: string,
  label: string,
  value: string | null | undefined,
  before?: string | null
): PreviewField[] {
  if (!value) return [];
  return [{ id, label, value, ...(before && before !== value ? { before } : {}) }];
}

function genericFields(input: Data): PreviewField[] {
  return Object.entries(input)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .slice(0, 6)
    .map(([key, value]) => {
      const text = typeof value === "object" ? JSON.stringify(value) : String(value);
      return { id: key, label: key, value: text.length > 80 ? `${text.slice(0, 80)}…` : text };
    });
}

export function useApprovalPreview(toolName: string, input: Data): ApprovalPreview | null {
  const context = useToolsI18n();
  const { t, locale } = context;
  const field = (id: ToolMessageKey, value: string | null | undefined, before?: string | null) =>
    buildField(id, t(id), value, before);
  const taskRef = Number(str(input.taskRef));
  const eventId = Number(str(input.eventId));
  const todo = useQuery({
    queryKey: ["ai-chat", "approval", "todo", taskRef],
    queryFn: () => loadTodo(taskRef),
    enabled: TODO_TOOLS.has(toolName) && Number.isSafeInteger(taskRef),
    staleTime: 5_000,
  });
  const event = useQuery({
    queryKey: ["ai-chat", "approval", "event", eventId],
    queryFn: async () => eventView(await tauri.calendarEventGetById(eventId)),
    enabled: EVENT_TOOLS.has(toolName) && Number.isSafeInteger(eventId),
    staleTime: 5_000,
  });
  const groups = useQuery({
    queryKey: ["ai-chat", "approval", "todo-groups"],
    queryFn: tauri.todoListGroups,
    enabled: toolName === "create_todo",
    staleTime: 30_000,
  });
  const calendars = useQuery({
    queryKey: ["ai-chat", "approval", "calendars"],
    queryFn: tauri.calendarGetAll,
    enabled: toolName === "create_calendar_event",
    staleTime: 30_000,
  });

  const patch = (input.patch ?? {}) as Data;
  switch (toolName) {
    case "create_todo": {
      const groupId = Number(str(input.groupId));
      const usable = groups.data?.filter(group => !group.isArchived && !group.isSystem);
      const group = str(input.groupId)
        ? groups.data?.find(item => item.id === groupId)
        : usable?.[0];
      return {
        fields: [
          ...field("field.title", str(input.title)),
          ...field("field.due", formatDue(input.dueAt, context)),
          ...field("field.priority", formatPriorityLabel(input.priority, t)),
          ...field("field.tags", formatTagsLabel(input.tags)),
          ...field("field.group", group?.title),
        ],
      };
    }
    case "update_todo":
    case "set_todo_completed":
    case "delete_todo": {
      if (!todo.data)
        return todo.isPending && todo.fetchStatus !== "idle"
          ? null
          : { fields: genericFields(input) };
      const { view, children } = todo.data;
      if (toolName === "update_todo") {
        const nextDue = patch.dueAt === null ? t("field.noDue") : formatDue(patch.dueAt, context);
        return {
          fields: [
            ...field("field.title", str(patch.title) ?? view.title, view.title),
            ...(patch.dueAt !== undefined
              ? field("field.due", nextDue, formatDue(view.dueAt, context) ?? t("field.noDue"))
              : field("field.due", formatDue(view.dueAt, context))),
            ...(patch.priority !== undefined
              ? field(
                  "field.priority",
                  formatPriorityLabel(patch.priority, t),
                  formatPriorityLabel(view.priority, t)
                )
              : []),
            ...(patch.tags !== undefined
              ? field(
                  "field.tags",
                  formatTagsLabel(patch.tags) ?? t("field.noTags"),
                  formatTagsLabel(view.tags)
                )
              : []),
            ...field("field.group", view.group),
          ],
        };
      }
      return {
        fields: [
          ...field("field.title", view.title),
          ...field("field.due", formatDue(view.dueAt, context)),
        ],
        warning: children
          ? toolName === "delete_todo"
            ? t("preview.deleteChildren", {
                count: children,
                number: formatCount(children, locale),
              })
            : input.completed !== false
              ? t("preview.completeChildren", {
                  count: children,
                  number: formatCount(children, locale),
                })
              : undefined
          : undefined,
      };
    }
    case "create_calendar_event": {
      const calendarId = Number(str(input.calendarId));
      const usable = calendars.data?.filter(item => !item.isInSystemGroup && !item.archived);
      const calendar = str(input.calendarId)
        ? calendars.data?.find(item => item.id === calendarId)
        : usable?.[0];
      return {
        fields: [
          ...field("field.title", str(input.title)),
          ...field(
            "field.time",
            formatEventRange(input.start, input.end, input.allDay === true, {
              ...context,
              endExclusive: true,
            })
          ),
          ...field("field.calendar", calendar?.title),
          ...field("field.location", str(input.location)),
        ],
      };
    }
    case "update_calendar_event":
    case "delete_calendar_event": {
      if (!event.data)
        return event.isPending && event.fetchStatus !== "idle"
          ? null
          : { fields: genericFields(input) };
      const current = event.data;
      const currentRange = formatEventRange(current.start, current.end, current.allDay, context);
      if (toolName === "delete_calendar_event")
        return {
          fields: [
            ...field("field.title", current.title),
            ...field("field.time", currentRange),
            ...field("field.calendar", current.calendar),
          ],
        };
      const moved = patch.start !== undefined || patch.end !== undefined;
      return {
        fields: [
          ...field("field.title", str(patch.title) ?? current.title, current.title),
          ...field(
            "field.time",
            moved
              ? formatEventRange(patch.start, patch.end, patch.allDay === true, {
                  ...context,
                  endExclusive: true,
                })
              : currentRange,
            currentRange
          ),
          ...field("field.calendar", current.calendar),
          ...(typeof patch.location === "string"
            ? field("field.location", patch.location.trim() || "—", current.location ?? undefined)
            : field("field.location", current.location)),
        ],
      };
    }
    case "flashcard_manage": {
      const action = str(input.action);
      const cards = Array.isArray(input.cards) ? (input.cards as Array<Data>) : [];
      const cardPatch = (input.cardPatch ?? {}) as Data;
      const previewPrompt =
        str(cardPatch.prompt)?.trim() ||
        str(cards[0]?.prompt)?.trim() ||
        str(input.name)?.trim() ||
        undefined;
      const cardIdVal = typeof input.cardId === "number" ? `#${input.cardId}` : undefined;
      return {
        fields: [
          ...field(
            "field.title",
            previewPrompt ??
              (cards.length > 0
                ? t("count.cards", {
                    count: cards.length,
                    number: formatCount(cards.length, locale),
                  })
                : cardIdVal)
          ),
          ...(cards.length > 1
            ? field(
                "field.group",
                t("count.cards", { count: cards.length, number: formatCount(cards.length, locale) })
              )
            : []),
          ...(typeof input.deckId === "number" ? field("field.group", `#${input.deckId}`) : []),
        ],
        warning: action === "delete_card" ? t("approval.dangerHint") : undefined,
      };
    }
    default:
      return { fields: genericFields(input) };
  }
}
