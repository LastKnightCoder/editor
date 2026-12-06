import {
  CALENDAR_EVENT_RECURRENCE_SCOPES,
  CALENDAR_EVENT_RECURRENCE_TYPES,
  todoPriorities,
  TaskAssistantError,
  type TaskRef,
} from "./contracts";
import { MAX_EVENT_LOCATION_LENGTH } from "../utils/eventLocation";

export interface TaskSchema {
  type?: string;
  description?: string;
  properties?: Record<string, TaskSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: TaskSchema;
  enum?: string[];
  anyOf?: TaskSchema[];
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  [key: string]: unknown;
}

const object = (properties: Record<string, TaskSchema>, required: string[] = []): TaskSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const text: TaskSchema = { type: "string", minLength: 1, maxLength: 2000 };
const location: TaskSchema = {
  type: "string",
  maxLength: MAX_EVENT_LOCATION_LENGTH,
  format: "event-location",
};
const id: TaskSchema = { type: "integer", minimum: 1 };
const boolean: TaskSchema = { type: "boolean" };
const nullable = (schema: TaskSchema): TaskSchema => ({ anyOf: [schema, { type: "null" }] });
const choice = (...values: string[]): TaskSchema => ({ type: "string", enum: values });
const array = (items: TaskSchema, maxItems = 50): TaskSchema => ({
  type: "array",
  items,
  minItems: 1,
  maxItems,
});
const date: TaskSchema = { ...text, format: "task-date", description: "YYYY-MM-DD 的绝对日期。" };
const time: TaskSchema = {
  ...text,
  format: "task-time",
  description: "YYYY-MM-DD，或带 Z/±HH:mm 的 ISO 时间；不接受相对词。",
};
const timestamp: TaskSchema = { type: "integer", minimum: 0 };
const taskRef = object(
  {
    kind: choice("todo", "document"),
    todoId: id,
    contentId: id,
    createdAt: timestamp,
    taskId: text,
  },
  ["kind", "createdAt"]
);
const occurrence = object({ seriesId: text, occurrenceDate: date }, ["seriesId", "occurrenceDate"]);
const rule = object(
  {
    type: choice("daily", "weekdays", "weekly", "monthly", "yearly", "custom"),
    interval: { type: "integer", minimum: 1, maximum: 1000 },
    startDate: date,
    endDate: nullable(date),
    weekdays: array({ type: "integer", minimum: 0, maximum: 6 }, 7),
    monthDay: { type: "integer", minimum: 1, maximum: 31 },
    yearMonth: { type: "integer", minimum: 1, maximum: 12 },
    yearDay: { type: "integer", minimum: 1, maximum: 31 },
    maxOccurrences: nullable({ type: "integer", minimum: 1 }),
    excludeHolidays: boolean,
  },
  ["type", "interval", "startDate"]
);
const calendarRecurrenceRule = object(
  {
    type: choice(...CALENDAR_EVENT_RECURRENCE_TYPES),
    interval: { type: "integer", minimum: 1, maximum: 1000 },
    weekdays: array({ type: "integer", minimum: 0, maximum: 6 }, 7),
    monthDay: { type: "integer", minimum: 1, maximum: 31 },
    monthNth: { type: "integer", minimum: -1, maximum: 4 },
    monthWeekday: { type: "integer", minimum: 0, maximum: 6 },
    yearMonth: { type: "integer", minimum: 1, maximum: 12 },
    yearDay: { type: "integer", minimum: 1, maximum: 31 },
    endDate: nullable(date),
    maxOccurrences: nullable({ type: "integer", minimum: 1 }),
  },
  ["type", "interval"]
);
const calendarRecurrenceScope = choice(...CALENDAR_EVENT_RECURRENCE_SCOPES);
const schedule = object(
  {
    calendarId: id,
    start: time,
    end: {
      ...time,
      description: "结束必须晚于开始；全天安排使用不包含的结束日期，例如当天全天的 end 为次日。",
    },
    allDay: boolean,
  },
  ["start", "end", "allDay"]
);
const request = {
  requestHash: { type: "string", maxLength: 64 },
  requestId: { ...text, maxLength: 128, description: "本项稳定请求 ID；重试必须复用。" },
};
const target = { ...request, taskRef, revision: text };
const eventTarget = { ...request, eventId: id, createdAt: timestamp, revision: text };
const reminderOffsets: TaskSchema = { type: "array", items: { type: "integer" } };
const todoMetadata = {
  priority: choice(...todoPriorities),
  tags: { type: "array", items: { type: "string" } },
};
const documentReminders: TaskSchema = {
  description: "正文勾选项的提醒列表，普通项使用 at，重复项使用当日 offsetMs。",
  type: "array",
  items: {
    anyOf: [object({ offsetMs: { type: "integer" } }, ["offsetMs"]), object({ at: time }, ["at"])],
  },
};
const patch = object({
  ...todoMetadata,
  reminders: documentReminders,
  title: { ...text, maxLength: 500 },
  startAt: nullable(time),
  ensureDescription: boolean,
  dueAt: nullable(time),
  reminderAt: nullable(time),
  reminderOffsets,
  groupId: id,
  parentRef: nullable(taskRef),
  archived: boolean,
});

export const TASK_WRITE_SCHEMAS = {
  create_todo: object(
    {
      ...todoMetadata,
      ...request,
      title: { ...text, maxLength: 500 },
      groupId: id,
      document: object({ contentId: id, createdAt: timestamp, revision: text, afterTaskId: text }, [
        "contentId",
        "createdAt",
        "revision",
      ]),
      parentRef: taskRef,
      startAt: nullable(time),
      description: { type: "object", additionalProperties: true },
      dueAt: nullable(time),
      reminderAt: nullable(time),
      reminders: documentReminders,
      reminderOffsets,
      recurrence: rule,
      schedule,
    },
    ["requestId", "title"]
  ),
  update_todo: object({ ...target, patch }, ["requestId", "taskRef", "revision", "patch"]),
  set_todo_completed: object(
    {
      ...target,
      completed: boolean,
      completedAt: {
        type: "integer",
        minimum: -8_640_000_000_000_000,
        maximum: 8_640_000_000_000_000,
        description: "普通独立待办的实际完成时刻（Unix 毫秒），仅 completed=true 时可指定。",
      },
      occurrence,
    },
    ["requestId", "taskRef", "revision", "completed"]
  ),
  delete_todo: object({ ...target, children: choice("reject", "preserve", "cascade") }, [
    "requestId",
    "taskRef",
    "revision",
  ]),
  set_todo_recurrence: object({ ...target, effectiveDate: date, rule: nullable(rule) }, [
    "requestId",
    "taskRef",
    "revision",
    "effectiveDate",
    "rule",
  ]),
  update_todo_occurrence: object(
    {
      ...target,
      occurrence,
      action: choice("skip", "restore", "reschedule", "patch"),
      scheduledAt: nullable(time),
      statePatch: object({ completed: boolean, skipped: boolean, scheduledAt: nullable(time) }),
    },
    ["requestId", "taskRef", "revision", "occurrence", "action"]
  ),
  create_calendar_event: object(
    {
      ...request,
      title: { ...text, maxLength: 500 },
      taskRef,
      revision: text,
      occurrence,
      ...schedule.properties,
      startTimeZone: text,
      endTimeZone: text,
      location: nullable(location),
      recurrence: nullable(calendarRecurrenceRule),
      reminderOffsets,
      notes: { type: "object", additionalProperties: true },
    },
    ["requestId", "start", "end", "allDay"]
  ),
  update_calendar_event: object(
    {
      ...eventTarget,
      occurrenceDate: date,
      scope: calendarRecurrenceScope,
      patch: object({
        title: text,
        start: time,
        end: time,
        allDay: boolean,
        startTimeZone: text,
        endTimeZone: text,
        calendarId: id,
        location: nullable(location),
        recurrence: nullable(calendarRecurrenceRule),
        reminderOffsets,
        ensureNotes: boolean,
      }),
    },
    ["requestId", "eventId", "createdAt", "revision", "patch"]
  ),
  delete_calendar_event: object(
    {
      ...eventTarget,
      occurrenceDate: date,
      scope: calendarRecurrenceScope,
    },
    ["requestId", "eventId", "createdAt", "revision"]
  ),
  undo_task_operation: object({ ...request, operationId: text }, ["requestId", "operationId"]),
} satisfies Record<string, TaskSchema>;

export type TaskWriteName = keyof typeof TASK_WRITE_SCHEMAS;
const page = {
  pageSize: { type: "integer", minimum: 1, maximum: 100 } as TaskSchema,
  cursor: text,
};
export const TASK_READ_SCHEMAS = {
  query_todo_occurrence_states: object({ ...page, taskRef }, ["taskRef"]),
  query_todos: object({
    ...page,
    contentId: id,
    taskRefs: array(taskRef, 100),
    parentRef: taskRef,
    source: choice("all", "todo", "document"),
    keyword: text,
    completed: boolean,
    archived: boolean,
    groupId: id,
    overdue: boolean,
    start: date,
    end: date,
    view: choice("tasks", "occurrences"),
    sort: choice("dueAt", "updatedAt", "title"),
  }),
  query_calendar_events: object({
    ...page,
    start: time,
    end: time,
    calendarIds: array(id, 100),
    view: choice("display", "stored"),
  }),
  query_task_directories: object(
    { ...page, kind: choice("todo-list", "calendar"), archived: boolean },
    ["kind"]
  ),
  get_task_object: object(
    {
      kind: choice("todo", "event", "todo-list", "calendar"),
      taskRef,
      id,
      createdAt: timestamp,
      occurrenceDate: date,
    },
    ["kind"]
  ),
  query_task_operations: object({ ...page, batchId: text, operationId: text, requestId: text }),
} satisfies Record<string, TaskSchema>;
export type TaskReadName = keyof typeof TASK_READ_SCHEMAS;
export type TaskToolName = TaskReadName | TaskWriteName;

export const TASK_TOOL_DESCRIPTIONS: Record<TaskToolName, string> = {
  query_todo_occurrence_states: "分页读取已持久化的周期实例状态，不展开无限序列。",
  query_task_directories: "列出待办清单或日历及其可写状态。",
  get_task_object: "按稳定身份读取待办、日程或所属目录。",
  query_todos:
    "查询独立、周期及正文待办，返回可操作身份和版本。周期实例查询须给日期范围；复杂聚合用 sql_query。",
  query_calendar_events: "查询日期窗口内日程与待办安排，返回来源和版本；不创建周期物化记录。",
  query_task_operations: "查询助理操作回执和撤销状态；超时或 pending 后先查状态，不重复创建。",
  create_todo:
    "创建独立或正文待办，可配置提醒、周期和安排；正文创建前用 query_todos(contentId) 取得 document 身份和版本，不转换为独立记录。",
  update_todo: "修改待办业务字段。截止时间不等于工作安排；省略不改，null 清空。",
  set_todo_completed: "完成或恢复待办；周期任务必须指定 occurrence，不将整个系列标为完成。",
  delete_todo: "删除待办并处理关联安排；有子项必须明确 children=preserve 或 cascade。",
  set_todo_recurrence: "从 effectiveDate 起设置或停止重复规则，保留先前历史；rule=null 停止。",
  update_todo_occurrence:
    "跳过、恢复或改期一次周期任务，保留原始实例身份；reschedule 必须给 scheduledAt。",
  create_calendar_event: "创建独立日程或安排已有待办，必须给明确起止；关联待办时带其 revision。",
  update_calendar_event: "修改用户日程，不能直接修改系统任务标记；改期不修改关联待办截止时间。",
  delete_calendar_event: "删除日程或取消工作安排，保留待办；系统任务标记改用待办工具。",
  undo_task_operation: "撤销助理操作；批量按原成功项逆序传入。后续编辑冲突时拒绝覆盖。",
};

function internalToolSchema(name: TaskToolName): TaskSchema {
  return name in TASK_WRITE_SCHEMAS
    ? object({ items: array(TASK_WRITE_SCHEMAS[name as TaskWriteName]) }, ["items"])
    : TASK_READ_SCHEMAS[name as TaskReadName];
}

/** 本地校验标记不进入模型厂商的 JSON Schema。 */
export function taskToolSchema(name: TaskToolName): TaskSchema {
  const publicSchema = (schema: TaskSchema): TaskSchema => {
    const result = { ...schema };
    delete result.format;
    if (schema.properties)
      result.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([key, value]) => [key, publicSchema(value)])
      );
    if (schema.items) result.items = publicSchema(schema.items);
    if (schema.anyOf) result.anyOf = schema.anyOf.map(publicSchema);
    return result;
  };
  return publicSchema(internalToolSchema(name));
}

export function validateTaskValue(schema: TaskSchema, value: unknown, path = "参数"): void {
  const fail = (message: string): never => {
    throw new TaskAssistantError("INVALID_ARGUMENT", `${path}${message}`);
  };
  if (schema.anyOf) {
    // nullable(inner) 形如 [inner, { type: "null" }]：非空值直接校验 inner 以保留具体错误原因
    if (schema.anyOf.length === 2 && schema.anyOf[1]?.type === "null") {
      if (value === null) return;
      validateTaskValue(schema.anyOf[0], value, path);
      return;
    }
    for (const branch of schema.anyOf) {
      try {
        validateTaskValue(branch, value, path);
        return;
      } catch {
        /* 检查下一个合法分支。 */
      }
    }
    fail("的类型不正确");
  }
  if (schema.type === "null") {
    if (value !== null) fail("必须为空");
    return;
  }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("必须是对象");
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in record)) fail(`缺少 ${key}`);
    for (const key of Object.keys(record)) {
      const field = schema.properties?.[key];
      if (!field) {
        if (schema.additionalProperties === false) fail(`包含未知字段 ${key}`);
      } else validateTaskValue(field, record[key], `${path}.${key}`);
    }
    if (
      schema === TASK_WRITE_SCHEMAS.set_todo_completed &&
      "completedAt" in record &&
      (record.completed !== true ||
        record.occurrence ||
        (record.taskRef as TaskRef).kind !== "todo")
    )
      fail("仅完成普通独立待办时可指定完成时间");
    if (
      schema === TASK_WRITE_SCHEMAS.create_todo &&
      record.document &&
      ("startAt" in record || "description" in record || "priority" in record || "tags" in record)
    )
      fail("此字段仅适用于独立待办");
    if (
      schema === TASK_WRITE_SCHEMAS.update_todo &&
      (record.taskRef as TaskRef).kind === "document"
    ) {
      const patch = record.patch as Record<string, unknown>;
      if (
        "startAt" in patch ||
        "ensureDescription" in patch ||
        "priority" in patch ||
        "tags" in patch
      )
        fail("此字段仅适用于独立待办");
    }
    if (schema === TASK_WRITE_SCHEMAS.create_todo || schema === TASK_WRITE_SCHEMAS.update_todo) {
      const create = schema === TASK_WRITE_SCHEMAS.create_todo;
      const fields = create ? record : (record.patch as Record<string, unknown>);
      const document = create ? !!record.document : (record.taskRef as TaskRef).kind === "document";
      if (document && "reminderOffsets" in fields) fail("正文待办请使用 reminders");
      if (!document && "reminders" in fields) fail("独立待办请使用 reminderOffsets");
    }
    if (schema === calendarRecurrenceRule) {
      const hasNth = record.monthNth !== undefined;
      const hasWeekday = record.monthWeekday !== undefined;
      if (hasNth !== hasWeekday) fail("须同时指定 monthNth 与 monthWeekday");
      if (hasNth && ![1, 2, 3, 4, -1].includes(Number(record.monthNth)))
        fail("的 monthNth 须为 1–4 或 -1");
      if (record.monthDay !== undefined && hasNth) fail("的 monthDay 与 monthNth 不能同时指定");
    }
    if (
      schema === TASK_WRITE_SCHEMAS.create_calendar_event &&
      record.taskRef &&
      record.recurrence != null
    )
      fail("关联待办的日程不能设置独立重复规则");
    if (schema === taskRef) {
      const valid =
        record.kind === "todo"
          ? "todoId" in record && !("contentId" in record) && !("taskId" in record)
          : "contentId" in record && "taskId" in record && !("todoId" in record);
      if (!valid) fail("的任务身份不完整或混用了来源");
    }
    return;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) fail("必须是数组");
    const values = value as unknown[];
    if (values.length < (schema.minItems ?? 0) || values.length > (schema.maxItems ?? Infinity))
      fail("的数量超出范围");
    const items = schema.items ?? fail("缺少 items 定义");
    values.forEach((entry, index) => validateTaskValue(items, entry, `${path}[${index}]`));
    return;
  }
  if (schema.type === "integer" || schema.type === "number") {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (schema.type === "integer" && !Number.isSafeInteger(value))
    )
      fail("必须是有效数值");
    if (
      (value as number) < (schema.minimum ?? -Infinity) ||
      (value as number) > (schema.maximum ?? Infinity)
    )
      fail("超出范围");
    return;
  }
  if (typeof value !== schema.type) fail(`必须是 ${schema.type}`);
  if (typeof value === "string") {
    if (
      value.trim().length < (schema.minLength ?? 0) ||
      (schema.format === "event-location" ? Array.from(value).length : value.length) >
        (schema.maxLength ?? Infinity)
    )
      fail("长度不合法");
    if (schema.enum && !schema.enum.includes(value)) fail("不在允许值中");
    if (schema.format === "task-date" || schema.format === "task-time") {
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
      const timed =
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
      if (
        !(dateOnly || (schema.format === "task-time" && timed)) ||
        !Number.isFinite(Date.parse(value))
      )
        fail("必须是有效绝对日期或带时区的时间");
      const day = value.slice(0, 10);
      if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) fail("日期不存在");
    }
  }
}

export function validateTaskTool(
  name: TaskToolName,
  args: unknown
): asserts args is Record<string, unknown> {
  validateTaskValue(internalToolSchema(name), args);
}
