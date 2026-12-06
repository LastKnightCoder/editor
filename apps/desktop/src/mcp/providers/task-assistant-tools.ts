import {
  TASK_READ_SCHEMAS,
  TASK_WRITE_SCHEMAS,
  TASK_TOOL_DESCRIPTIONS,
  taskToolSchema,
  validateTaskTool,
  type TaskToolName,
  type TaskBatchResult,
  type TaskOperationResult,
} from "@tau/shared/task-assistant";
import {
  createCalendar,
  deleteCalendar,
  getCalendarById,
  updateCalendar,
} from "@/commands/calendar";
import { taskAssistantRequest } from "@/commands/task-assistant";
import {
  archiveTodoGroup,
  attachExistingNote,
  convertEventToTodo,
  createTodoGroup,
  deleteTodoGroup,
  detachNote,
  getEventConversionBlock,
  unlinkTodoSchedule,
  updateTodoGroup,
} from "@/commands/todo";
import { PROJECT_COLORS, type ProjectColorName } from "@/constants/project-colors";
import { emitTodoMutation, TODO_MUTATION_ACTIONS } from "@/mcp/todo/mutation";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import type {
  TodoPriority,
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolParameterSchema,
} from "@/types";
import type { MCPProviderDefinition } from "./types";

const VALID_COLORS = PROJECT_COLORS.map(c => c.name);
const TODO_PRIORITIES: readonly TodoPriority[] = ["none", "low", "medium", "high"];

const taskAuxCommands = {
  createTodoGroup,
  updateTodoGroup,
  archiveTodoGroup,
  deleteTodoGroup,
  getEventConversionBlock,
  convertEventToTodo,
  unlinkTodoSchedule,
  attachExistingNote,
  detachNote,
  createCalendar,
  getCalendarById,
  updateCalendar,
  deleteCalendar,
};

const normalizeDb = (name?: string) => (name ?? "").replace(/\.db$/, "");

const isActiveDatabase = (databaseName: string) =>
  normalizeDb(useSettingStore.getState().setting.database.active) === normalizeDb(databaseName);

const parsePositiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

const parseColor = (value: unknown): ProjectColorName | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !VALID_COLORS.includes(value as ProjectColorName)) {
    throw new Error(`color 必须是受支持的颜色名称之一：${VALID_COLORS.join("、")}`);
  }
  return value as ProjectColorName;
};

export async function executeTaskTool(
  name: TaskToolName,
  args: Record<string, unknown>,
  context?: ToolExecutionContext
): Promise<ToolExecutionResult> {
  validateTaskTool(name, args);
  if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起查询");
  const commands = bindDatabaseCommands({ taskAssistantRequest }, context);
  if (name in TASK_READ_SCHEMAS) {
    const result = await commands.taskAssistantRequest<Record<string, unknown>>(
      "task-assistant:read",
      [name, args],
      context.databaseName,
      context.signal
    );
    return formatResult(result);
  }
  const inputs = await commands.taskAssistantRequest<Array<Record<string, unknown>>>(
    "task-assistant:preflight",
    [name, args.items],
    context.databaseName,
    context.signal
  );
  const batchId = crypto.randomUUID();
  const items: TaskOperationResult[] = [];
  for (const input of inputs) {
    if (context.signal?.aborted) {
      items.push({
        requestId: String(input.requestId),
        status: "notExecuted",
        error: { code: "CANCELLED", message: "操作已取消" },
      });
      continue;
    }
    try {
      items.push(
        await commands.taskAssistantRequest<TaskOperationResult>(
          "task-assistant:write",
          [name, input, batchId, context.conversationKey],
          context.databaseName,
          context.signal
        )
      );
    } catch (error) {
      items.push({
        requestId: String(input.requestId),
        status: "pending",
        error: {
          code: "RECEIPT_UNKNOWN",
          message: error instanceof Error ? error.message : "未收到执行回执，请先查询操作状态",
        },
      });
      for (const remaining of inputs.slice(items.length))
        items.push({ requestId: String(remaining.requestId), status: "notExecuted" });
      break;
    }
  }
  const result: TaskBatchResult = {
    type: "assistant-task-operation",
    databaseName: context.databaseName,
    batchId,
    items,
  };
  const failed = items.some(item => item.status === "failed");
  const committed = items.some(item => item.status === "succeeded" || item.status === "pending");
  return formatResult({ ...result, hasFailures: failed }, failed && !committed);
}

function formatResult(result: Record<string, unknown>, isError = false): ToolExecutionResult {
  let content = JSON.stringify(result);
  if (new TextEncoder().encode(content).length > 256_000) {
    // 已提交写入不能因展示超限被伪报失败；保留回执，详情通过操作查询读取。
    if (result.type === "assistant-task-operation") {
      result = {
        ...result,
        items: (result.items as TaskOperationResult[]).map(item => ({
          ...item,
          result: undefined,
        })),
      };
      content = JSON.stringify(result);
    } else throw new Error("工具结果过大，请缩小查询范围");
  }
  const compact = JSON.stringify(result, (key, value) => {
    if (key === "sourceRef" || key === "sourceTitle") return undefined;
    if (key === "recurrence" && Array.isArray(value)) return value.slice(-1);
    return value;
  });
  return {
    content,
    modelContent: [{ type: "text", text: compact }],
    metadata: { taskAssistant: result, ...(isError ? { isError: true } : {}) },
  };
}

const createDirectoryAndRelationTools = (): ToolDefinition[] => [
  {
    name: "manage_task_directory",
    displayName: "管理待办清单与日历",
    risk: "write",
    description:
      "新建、修改、归档或删除待办清单（todo-list）与用户日历（calendar）。系统日历/清单不可删除。查询已有目录请先用 query_task_directories。",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["todo-list", "calendar"],
          description: "目录类型：todo-list 待办清单；calendar 日历。",
        },
        action: {
          type: "string",
          enum: ["create", "update", "archive", "delete"],
          description: "操作类型。",
        },
        id: {
          type: "integer",
          minimum: 1,
          description: "除 create 外必填的目录 ID。",
        },
        title: {
          type: "string",
          minLength: 1,
          description: "清单或日历名称（create 必填，update 可选）。",
        },
        color: {
          type: "string",
          enum: VALID_COLORS,
          description: "可选颜色名称。",
        },
        archived: {
          type: "boolean",
          description: "action=archive 时必填：true 归档，false 恢复。",
        },
        visible: {
          type: "boolean",
          description: "kind=calendar 且 action=update 时可选，是否显示该日历。",
        },
        groupId: {
          type: "integer",
          minimum: 1,
          description: "kind=calendar 时可选的日历分组 ID。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["kind", "action"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
      const { databaseName } = context;
      const kind = String(args.kind ?? "");
      const action = String(args.action ?? "");
      const commands = bindDatabaseCommands(taskAuxCommands, context);

      try {
        if (kind === "todo-list") {
          if (action === "create") {
            const title = typeof args.title === "string" ? args.title.trim() : "";
            if (!title) {
              return {
                content: JSON.stringify({ success: false, error: "create 必须提供非空 title" }),
                isParameterError: true,
              };
            }
            const color = parseColor(args.color);
            const group = await commands.createTodoGroup({
              title,
              ...(color ? { color } : {}),
            });
            if (isActiveDatabase(databaseName)) {
              emitTodoMutation({
                source: "mcp-task-assistant",
                entityType: "group",
                entityId: group.id,
                groupId: group.id,
                action: TODO_MUTATION_ACTIONS.CREATE_GROUP,
              });
            }
            return { content: JSON.stringify({ success: true, kind, action, group }) };
          }

          const id = parsePositiveInt(args.id);
          if (!id) {
            return {
              content: JSON.stringify({ success: false, error: `${action} 必须提供正整数 id` }),
              isParameterError: true,
            };
          }

          if (action === "update") {
            const title =
              typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
            const color = parseColor(args.color);
            if (title === undefined && color === undefined) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "update 至少需要提供 title 或 color",
                }),
                isParameterError: true,
              };
            }
            const group = await commands.updateTodoGroup({
              id,
              ...(title !== undefined ? { title } : {}),
              ...(color !== undefined ? { color } : {}),
            });
            if (isActiveDatabase(databaseName)) {
              emitTodoMutation({
                source: "mcp-task-assistant",
                entityType: "group",
                entityId: group.id,
                groupId: group.id,
                action: TODO_MUTATION_ACTIONS.UPDATE_GROUP,
              });
            }
            return { content: JSON.stringify({ success: true, kind, action, group }) };
          }

          if (action === "archive") {
            if (typeof args.archived !== "boolean") {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "archive 必须提供布尔值 archived",
                }),
                isParameterError: true,
              };
            }
            await commands.archiveTodoGroup(id, args.archived);
            if (isActiveDatabase(databaseName)) {
              emitTodoMutation({
                source: "mcp-task-assistant",
                entityType: "group",
                entityId: id,
                groupId: id,
                action: args.archived
                  ? TODO_MUTATION_ACTIONS.ARCHIVE_GROUP
                  : TODO_MUTATION_ACTIONS.UNARCHIVE_GROUP,
              });
            }
            return {
              content: JSON.stringify({ success: true, kind, action, id, archived: args.archived }),
            };
          }

          if (action === "delete") {
            const deletedTasks = await commands.deleteTodoGroup(id);
            if (isActiveDatabase(databaseName)) {
              emitTodoMutation({
                source: "mcp-task-assistant",
                entityType: "group",
                entityId: id,
                groupId: id,
                action: TODO_MUTATION_ACTIONS.DELETE_GROUP,
              });
            }
            return { content: JSON.stringify({ success: true, kind, action, id, deletedTasks }) };
          }
        }

        if (kind === "calendar") {
          if (action === "create") {
            const title = typeof args.title === "string" ? args.title.trim() : "";
            if (!title) {
              return {
                content: JSON.stringify({ success: false, error: "create 必须提供非空 title" }),
                isParameterError: true,
              };
            }
            const color = parseColor(args.color) ?? "blue";
            const groupId =
              args.groupId !== undefined
                ? (parsePositiveInt(args.groupId) ?? undefined)
                : undefined;
            const calendar = await commands.createCalendar({
              title,
              color,
              descriptionContentId: 0,
              archived: false,
              pinned: false,
              visible: args.visible !== false,
              orderIndex: 0,
              ...(groupId ? { groupId } : {}),
            });
            if (isActiveDatabase(databaseName)) {
              void queryClient.invalidateQueries({ queryKey: ["schedule"] });
            }
            return { content: JSON.stringify({ success: true, kind, action, calendar }) };
          }

          const id = parsePositiveInt(args.id);
          if (!id) {
            return {
              content: JSON.stringify({ success: false, error: `${action} 必须提供正整数 id` }),
              isParameterError: true,
            };
          }

          const existing = await commands.getCalendarById(id);
          if (!existing) {
            return {
              content: JSON.stringify({ success: false, error: `日历 ${id} 不存在或已删除` }),
            };
          }
          if (existing.isInSystemGroup) {
            return {
              content: JSON.stringify({ success: false, error: "系统分组日历不可修改或删除" }),
            };
          }

          if (action === "update" || action === "archive") {
            if (action === "archive" && typeof args.archived !== "boolean") {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "archive 必须提供布尔值 archived",
                }),
                isParameterError: true,
              };
            }
            const color = parseColor(args.color) ?? existing.color;
            const nextTitle =
              typeof args.title === "string" && args.title.trim()
                ? args.title.trim()
                : existing.title;
            const calendar = await commands.updateCalendar({
              id: existing.id,
              title: nextTitle,
              color,
              description: existing.description,
              descriptionContentId: existing.descriptionContentId,
              archived: action === "archive" ? (args.archived as boolean) : existing.archived,
              pinned: existing.pinned,
              visible: typeof args.visible === "boolean" ? args.visible : existing.visible,
              orderIndex: existing.orderIndex,
              groupId: existing.groupId,
            });
            if (isActiveDatabase(databaseName)) {
              void queryClient.invalidateQueries({ queryKey: ["schedule"] });
            }
            return { content: JSON.stringify({ success: true, kind, action, calendar }) };
          }

          if (action === "delete") {
            const deleted = await commands.deleteCalendar(id);
            if (isActiveDatabase(databaseName)) {
              void queryClient.invalidateQueries({ queryKey: ["schedule"] });
            }
            return {
              content: JSON.stringify({
                success: true,
                kind,
                action,
                id,
                deleted: Boolean(deleted),
              }),
            };
          }
        }

        return {
          content: JSON.stringify({ success: false, error: `不支持的目录操作：${kind}/${action}` }),
          isParameterError: true,
        };
      } catch (error) {
        return {
          content: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    },
  },
  {
    name: "manage_task_relation",
    displayName: "转换日程与管理待办关联笔记",
    risk: "write",
    description:
      "将普通日程转为待办（convert_event_to_todo）、解除任务型日程与待办的关联（unlink_schedule），或为待办挂载/解除关联已有知识库正文（attach_note / detach_note）。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["convert_event_to_todo", "unlink_schedule", "attach_note", "detach_note"],
          description: "操作类型。",
        },
        eventId: {
          type: "integer",
          minimum: 1,
          description: "convert_event_to_todo / unlink_schedule 时必填的日程 ID。",
        },
        groupId: {
          type: "integer",
          minimum: 1,
          description: "convert_event_to_todo 时必填的目标待办清单 ID。",
        },
        priority: {
          type: "string",
          enum: [...TODO_PRIORITIES],
          description: "convert_event_to_todo 时可选优先级。",
        },
        todoId: {
          type: "integer",
          minimum: 1,
          description: "attach_note 时必填（detach_note 可选）的待办 ID。",
        },
        contentId: {
          type: "integer",
          minimum: 1,
          description: "attach_note 时必填的 contents 表 contentId。",
        },
        title: {
          type: "string",
          description: "attach_note 时可选的笔记标题快照。",
        },
        linkId: {
          type: "integer",
          minimum: 1,
          description: "detach_note 时必填的关联记录 ID（todo_note_links.id）。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["action"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
      const { databaseName } = context;
      const action = String(args.action ?? "");
      const commands = bindDatabaseCommands(taskAuxCommands, context);

      try {
        if (action === "convert_event_to_todo") {
          const eventId = parsePositiveInt(args.eventId);
          const groupId = parsePositiveInt(args.groupId);
          if (!eventId || !groupId) {
            return {
              content: JSON.stringify({
                success: false,
                error: "convert_event_to_todo 必须提供正整数 eventId 与 groupId",
              }),
              isParameterError: true,
            };
          }
          const priority =
            args.priority !== undefined && TODO_PRIORITIES.includes(args.priority as TodoPriority)
              ? (args.priority as TodoPriority)
              : undefined;
          const blockReason = await commands.getEventConversionBlock(eventId);
          if (blockReason) {
            return {
              content: JSON.stringify({
                success: false,
                blocked: true,
                reason: blockReason,
                error: `该日程不可转为待办（原因：${blockReason}）`,
              }),
            };
          }
          const result = await commands.convertEventToTodo({
            eventId,
            groupId,
            ...(priority ? { priority } : {}),
          });
          if (isActiveDatabase(databaseName)) {
            emitTodoMutation({
              source: "mcp-task-assistant",
              entityType: "item",
              entityId: result.item.id,
              groupId: result.item.groupId,
              action: TODO_MUTATION_ACTIONS.CREATE_ITEM,
            });
            void queryClient.invalidateQueries({ queryKey: ["schedule"] });
          }
          return {
            content: JSON.stringify({
              success: true,
              action,
              todo: { id: result.item.id, title: result.item.title, groupId: result.item.groupId },
              eventId: result.event.id,
            }),
          };
        }

        if (action === "unlink_schedule") {
          const eventId = parsePositiveInt(args.eventId);
          if (!eventId) {
            return {
              content: JSON.stringify({
                success: false,
                error: "unlink_schedule 必须提供正整数 eventId",
              }),
              isParameterError: true,
            };
          }
          const event = await commands.unlinkTodoSchedule(eventId);
          if (isActiveDatabase(databaseName)) {
            emitTodoMutation({
              source: "mcp-task-assistant",
              entityType: "calendar-mapping",
              entityId: eventId,
              action: TODO_MUTATION_ACTIONS.REMOVE_ITEM_FROM_CALENDAR,
            });
            void queryClient.invalidateQueries({ queryKey: ["schedule"] });
          }
          return {
            content: JSON.stringify({ success: true, action, eventId: event.id, unlinked: true }),
          };
        }

        if (action === "attach_note") {
          const todoId = parsePositiveInt(args.todoId);
          const contentId = parsePositiveInt(args.contentId);
          if (!todoId || !contentId) {
            return {
              content: JSON.stringify({
                success: false,
                error: "attach_note 必须提供正整数 todoId 与 contentId",
              }),
              isParameterError: true,
            };
          }
          const link = await commands.attachExistingNote({
            todoId,
            contentId,
            ...(typeof args.title === "string" && args.title.trim()
              ? { title: args.title.trim() }
              : {}),
          });
          if (isActiveDatabase(databaseName)) {
            emitTodoMutation({
              source: "mcp-task-assistant",
              entityType: "note-link",
              entityId: link.id,
              relatedItemId: todoId,
              action: TODO_MUTATION_ACTIONS.ATTACH_NOTE,
            });
          }
          return { content: JSON.stringify({ success: true, action, link }) };
        }

        if (action === "detach_note") {
          const linkId = parsePositiveInt(args.linkId);
          if (!linkId) {
            return {
              content: JSON.stringify({
                success: false,
                error: "detach_note 必须提供正整数 linkId",
              }),
              isParameterError: true,
            };
          }
          const todoId = parsePositiveInt(args.todoId) ?? undefined;
          const deleted = await commands.detachNote(linkId);
          if (isActiveDatabase(databaseName)) {
            emitTodoMutation({
              source: "mcp-task-assistant",
              entityType: "note-link",
              entityId: linkId,
              relatedItemId: todoId ?? null,
              action: TODO_MUTATION_ACTIONS.DETACH_NOTE,
            });
          }
          return {
            content: JSON.stringify({ success: true, action, linkId, detached: Boolean(deleted) }),
          };
        }

        return {
          content: JSON.stringify({ success: false, error: `不支持的 action：${action}` }),
          isParameterError: true,
        };
      } catch (error) {
        return {
          content: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    },
  },
];

export const taskAssistantToolsProvider: MCPProviderDefinition = {
  id: "task-assistant-tools",
  name: "待办与日程助理",
  defaultEnabled: true,
  description:
    "统一查询及操作独立、周期、正文待办和日程（带版本校验、批量回执及撤销），并管理待办清单、日历、日程转待办与待办关联笔记。",
  tools: () => [
    ...[...Object.keys(TASK_READ_SCHEMAS), ...Object.keys(TASK_WRITE_SCHEMAS)].map(raw => {
      const name = raw as TaskToolName;
      return {
        name,
        description: TASK_TOOL_DESCRIPTIONS[name],
        risk: name in TASK_WRITE_SCHEMAS ? "write" : "read",
        parameters: taskToolSchema(name) as ToolDefinition["parameters"],
        executor: (args, context) => executeTaskTool(name, args, context),
      } satisfies ToolDefinition;
    }),
    ...createDirectoryAndRelationTools(),
  ],
};
