import { Descendant } from "slate";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { ProjectColorName } from "@/constants/project-colors";

export interface CalendarGroup {
  id: number;
  name: string;
  isSystem: boolean;
  parentGroupId: number | null;
  orderIndex: number;
  createTime: number;
  updateTime: number;
}

export type CreateCalendarGroup = Omit<CalendarGroup, "id" | "createTime" | "updateTime">;
export type UpdateCalendarGroup = Omit<CalendarGroup, "createTime" | "updateTime">;

export interface Calendar {
  id: number;
  createTime: number;
  updateTime: number;
  title: string;
  color: ProjectColorName;
  description: Descendant[];
  descriptionContentId: number;
  archived: boolean;
  pinned: boolean;
  visible: boolean;
  orderIndex: number;
  groupId?: number;
  isInSystemGroup?: boolean;
}

export type CalendarDirectory = Pick<
  Calendar,
  "id" | "title" | "color" | "archived" | "visible" | "createTime"
> & { writable: boolean; editable: boolean };

export type CreateCalendar = Omit<
  Calendar,
  "id" | "createTime" | "updateTime" | "description" | "isInSystemGroup"
>;
export type UpdateCalendar = Omit<Calendar, "createTime" | "updateTime" | "isInSystemGroup">;

export type CalendarEventRecurrenceType = "daily" | "weekdays" | "weekly" | "monthly" | "yearly";

export interface CalendarEventRecurrence {
  id?: number;
  eventId?: number;
  type: CalendarEventRecurrenceType;
  interval: number;
  weekdays?: number[] | null;
  monthDay?: number | null;
  monthNth?: number | null;
  monthWeekday?: number | null;
  yearMonth?: number | null;
  yearDay?: number | null;
  endDate?: number | null;
  maxOccurrences?: number | null;
  excludeHolidays?: boolean;
}

export type CalendarRecurrenceScope = "this" | "following" | "all";

export interface CalendarEvent {
  id: number;
  createTime: number;
  updateTime: number;
  calendarId: number;
  title: string;
  detailContentId: number;
  startInstant?: number;
  endInstant?: number;
  /** 按时区记录的定时日程：开始/结束时刻所在的 IANA 时区 */
  startTimeZone?: string;
  endTimeZone?: string;
  startDate: number; // 时间戳（日期部分）
  endDate: number | null; // 时间戳（日期部分）
  startTime: number | null; // 分钟数 0-1439
  endTime: number | null; // 分钟数 0-1439
  color: ProjectColorName | null;
  allDay: boolean;
  detailContent?: Descendant[]; // 预加载的描述内容
  /** 关联的待办：有值即「任务型」事件（把待办安排进这个时段）；整行更新不改它 */
  todoItemId?: number | null;
  /** 地点：自由文字，也可能是会议链接；更新时缺省表示不改 */
  location?: string | null;
  /** 原生重复规则（主事件及其展开实例携带） */
  recurrence?: CalendarEventRecurrence | null;
  /** 重复序列主事件 ID（虚拟展开实例或已偏离单次例外携带） */
  recurringMasterId?: number | null;
  /** 当前实例原定日期零点时间戳（ms） */
  occurrenceDate?: number | null;
  /** 是否为「仅此日程」编辑拆出的独立例外实例 */
  isRecurringOverride?: boolean;
}

export type CreateCalendarEvent = Omit<CalendarEvent, "id" | "createTime" | "updateTime">;
export type UpdateCalendarEvent = Omit<CalendarEvent, "createTime" | "updateTime"> & {
  /** 整行写入的关联前置条件；todoItemId 本身仍不是可写字段。 */
  expectedTodoItemId?: number | null;
  detailContentPatch?: Descendant[];
  contracts?: ContentContractDictionary;
};

export interface UpdateRecurringCalendarEventPayload {
  masterId: number;
  occurrenceDate: number;
  expectedUpdateTime?: number;
  scope: CalendarRecurrenceScope;
  event: Omit<UpdateCalendarEvent, "id">;
  recurrence?: CalendarEventRecurrence | null;
  reminders?: number[];
}

export interface DeleteRecurringCalendarEventPayload {
  masterId: number;
  occurrenceDate: number;
  expectedUpdateTime?: number;
  scope: CalendarRecurrenceScope;
}

export interface CalendarEventNoteLink {
  id: number;
  eventId: number;
  contentId: number;
  title?: string;
  type?: string;
  sortIndex: number;
  createTime: number;
  updateTime: number;
}

export interface AttachCalendarEventNotePayload {
  eventId: number;
  contentId: number;
  title?: string;
  type?: string;
}

/** 安排时段：全天只指定日期，定时指定起止分钟；日历缺省为默认用户日历。 */
export type TodoScheduleSlot = { startDate: number; calendarId?: number } & (
  | { allDay: true; startTime?: never; endTime?: never }
  | { allDay?: false; startTime: number; endTime: number }
);

/** 待办的一次安排 */
export type CreateTodoSchedule = TodoScheduleSlot & { todoItemId: number };

/** 原库连接中的一次撤销凭据，不携带可由渲染端改写的恢复字段。 */
export interface TodoScheduleUndo {
  token: string;
}

export type EventConversionBlockReason =
  | "system"
  | "archived"
  | "linked"
  | "crossDay"
  | "invalidTime";

// 视图类型
export type CalendarViewType = "day" | "week" | "month" | "agenda";

// 时间范围查询参数
export interface DateRangeQuery {
  startDate: number;
  endDate: number;
}

// 带日历信息的事件（用于前端展示）
export interface CalendarEventWithCalendar extends CalendarEvent {
  calendar?: Calendar;
}

export type CalendarMutationEntityType = "calendar-group" | "calendar" | "calendar-event";

export interface CalendarMutationEvent {
  clientId?: string;
  source: string;
  entityType: CalendarMutationEntityType;
  entityId?: number;
  groupId?: number | null;
  previousGroupId?: number | null;
  calendarId?: number | null;
  previousCalendarId?: number | null;
  action: string;
  changedFields?: string[];
  timestamp: number;
}
