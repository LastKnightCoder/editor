import {
  isTodoPriority,
  normalizeTodoTags,
  taskOccurrencesInRange,
} from "@tau/shared/task-assistant";
import Database from "better-sqlite3";
import {
  TodoItem,
  TodoPriority,
  CreateTodoItem,
  CreateScheduledTodoItem,
  CreateRecurringTodoItem,
  UpdateTodoItem,
  MoveAndReorderPayload,
  TodoBatchUpdatePayload,
  TodoBatchUpdateResult,
  TodoBatchUndoSnapshotItem,
  TodoItemType,
  CalendarEvent,
  TodoScheduleUndo,
  EventConversionBlockReason,
} from "@/types";
import { removeTagFromList, renameTagInList, sameTags } from "@/utils/tags";
import ContentTable from "./content";
import TodoCalendarSyncTable from "./todo-calendar-sync";
import CalendarEventTable from "./calendar-event";
import CalendarTable from "./calendar";
import Operation from "./operation";
import TodoRecurrenceTable from "./todo-recurrence";
import TodoRecurrenceCompletionTable from "./todo-recurrence-completion";
import { captureOccurrenceUndo, undoFingerprint, restoreOccurrenceUndo } from "./todo-batch-undo";
import holidayService from "../holiday-service";
import { asynchronousDatabaseCommand } from "../database-command";
import { localDate } from "../task-assistant/common";
import TodoNoteLinkTable from "./todo-note-link";
import ItemReminderTable from "./item-reminder";
import { Descendant } from "slate";
import { prepareTaskNodes } from "../content-task-patches";
import { getNextTaskEntityId } from "./module-entity-id";
import type { SqliteRow } from "../../types/table";
import { todoScheduleTimeBlock } from "./calendar-event-time";
import { readTodoScheduleUndo, rememberTodoScheduleUndo } from "./todo-schedule-undo";
import { isDateOnlyTimestamp } from "@tau/shared/reminders";
import { localEventInstant } from "@tau/shared/calendar-utils";

export default class TodoItemTable {
  static getListenEvents() {
    return {
      "todo:list-items": this.listItems.bind(this),
      "todo:list-items-by-type": this.listItemsByType.bind(this),
      "todo:create-item": (db: Database.Database, payload: CreateTodoItem) =>
        this.createItem(db, payload),
      "todo:create-item-relative": this.createItemRelative.bind(this),
      "todo:create-with-schedule": this.createWithSchedule.bind(this),
      "todo:create-with-recurrence": this.createWithRecurrence.bind(this),
      "todo:undo-create-with-schedule": this.undoCreateWithSchedule.bind(this),
      "todo:get-event-conversion-block": this.getEventConversionBlock.bind(this),
      "todo:convert-event": this.convertEventToTodo.bind(this),
      "todo:undo-convert-event": this.undoConvertEventToTodo.bind(this),
      "todo:unlink-schedule": this.unlinkSchedule.bind(this),
      "todo:update-item-type": this.changeItemType.bind(this),
      "todo:update-item": this.updateItem.bind(this),
      "todo:toggle-complete-cascade": this.toggleCompleteCascade.bind(this),
      "todo:move-and-reorder": this.moveAndReorder.bind(this),
      "todo:prepare-completion": asynchronousDatabaseCommand(
        async (db: Database.Database, ids: number[]) => {
          const needsHolidays = ids.some(id =>
            TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: id })?.segments?.some(
              segment => segment.rule?.excludeHolidays
            )
          );
          if (needsHolidays)
            await holidayService.areHolidays([new Date(Date.now() - 366 * 86_400_000), new Date()]);
        }
      ),
      "todo:batch-update": this.batchUpdate.bind(this),
      "todo:archive-item": this.archiveItem.bind(this),
      "todo:delete-item": this.deleteItem.bind(this),
      "todo:delete-item-cascade": this.deleteItemCascade.bind(this),
      "todo:rename-tag": this.renameTag.bind(this),
      "todo:remove-tag": this.removeTag.bind(this),
    } as const;
  }

  /** 「计划任务」已退役：计划时段改由关联待办的日历事件表达，拒绝再写入 planned */
  static assertType(type: string | undefined) {
    if (type !== undefined && !["normal", "deadline", "recurring"].includes(type)) {
      throw new Error(`Unsupported todo type: ${type}`);
    }
  }

  static assertPriority(priority: string | undefined): TodoPriority {
    if (priority === undefined) return "none";
    if (!isTodoPriority(priority)) {
      throw new Error(`Unsupported todo priority: ${priority}`);
    }
    return priority;
  }

  static normalizeTags(tags: string[] | undefined): string[] {
    return normalizeTodoTags(tags ?? []);
  }

  static parseTags(raw: unknown): string[] {
    if (typeof raw !== "string" || !raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? this.normalizeTags(parsed.filter((v): v is string => typeof v === "string"))
        : [];
    } catch {
      return [];
    }
  }

  /**
   * 删除待办时处理它的安排（calendar_event.todo_item_id）：尚未开始的随待办删除，
   * 已开始 / 已结束的解除关联、留作时间记录。
   */
  static releaseSchedules(db: Database.Database, todoItemId: number, now = Date.now()) {
    const events = db
      .prepare(
        `SELECT id, start_date, start_time, all_day, detail_content_id FROM calendar_event WHERE todo_item_id = ?`
      )
      .all(todoItemId) as Array<{
      id: number;
      start_date: number;
      start_time: number | null;
      all_day: number;
      detail_content_id: number | null;
    }>;
    for (const event of events) {
      db.prepare("DELETE FROM todo_schedule_occurrence WHERE calendar_event_id=?").run(event.id);
      const startMs = localEventInstant(
        event.start_date,
        event.all_day ? 0 : (event.start_time ?? 0)
      );
      if (startMs > now) CalendarEventTable.deleteEvent(db, event.id);
      else db.prepare(`UPDATE calendar_event SET todo_item_id = NULL WHERE id = ?`).run(event.id);
    }
  }

  /** 建普通待办并同时把它安排进该时段（同一事务）：快速添加写了时段、日程页新建待办 */
  static createWithSchedule(
    db: Database.Database,
    payload: CreateScheduledTodoItem
  ): { item: TodoItem; event: CalendarEvent; undo: TodoScheduleUndo } {
    return db.transaction(() => {
      const { schedule, eventReminders = [], ...item } = payload;
      this.assertActiveGroup(db, item.groupId);
      const created = this.createItem(db, { ...item, type: "normal", startAt: null, dueAt: null });
      const event = CalendarEventTable.createEventForTodo(db, {
        ...schedule,
        todoItemId: created.id,
      });
      ItemReminderTable.replace(db, "event", event.id, eventReminders);
      const token = rememberTodoScheduleUndo(db, {
        kind: "create",
        itemId: created.id,
        eventId: event.id,
      });
      return { item: created, event, undo: { token } };
    })();
  }

  private static assertActiveGroup(db: Database.Database, groupId: number) {
    if (!db.prepare("SELECT id FROM todo_group WHERE id=? AND is_archived=0").get(groupId))
      throw new Error("GROUP_NOT_FOUND: 项目已删除或归档");
  }

  static createWithRecurrence(db: Database.Database, payload: CreateRecurringTodoItem): TodoItem {
    return db.transaction(() => {
      const { recurrence, ...item } = payload;
      this.assertActiveGroup(db, item.groupId);
      const created = this.createItem(db, {
        ...item,
        type: "recurring",
        dueAt: null,
        startAt: null,
      });
      TodoRecurrenceTable.createRecurrence(db, { ...recurrence, todoItemId: created.id });
      return created;
    })();
  }

  static undoCreateWithSchedule(db: Database.Database, { token }: TodoScheduleUndo): number {
    const record = readTodoScheduleUndo(db, token, "create");
    CalendarEventTable.deleteEvent(db, record.eventId);
    this.deleteItemCascade(db, { id: record.itemId });
    return record.eventId;
  }

  static getEventConversionBlock(
    db: Database.Database,
    { eventId }: { eventId: number }
  ): EventConversionBlockReason | null {
    const row = db.prepare("SELECT * FROM calendar_event WHERE id=?").get(eventId) as
      | SqliteRow
      | undefined;
    if (!row) throw new Error("EVENT_NOT_FOUND: 日程已删除");
    return this.eventConversionBlock(db, row);
  }

  private static eventConversionBlock(
    db: Database.Database,
    row: SqliteRow
  ): EventConversionBlockReason | null {
    const calendar = CalendarTable.getDirectoryItem(db, Number(row.calendar_id));
    if (!calendar?.editable) return "system";
    if (calendar.archived) return "archived";
    if (
      row.todo_item_id != null ||
      db
        .prepare(
          "SELECT 1 FROM doc_task_calendar_link WHERE calendar_event_id=? UNION ALL SELECT 1 FROM todo_calendar_mapping WHERE calendar_event_id=? LIMIT 1"
        )
        .get(row.id, row.id)
    )
      return "linked";
    return todoScheduleTimeBlock(CalendarEventTable.parseCalendarEvent(row));
  }

  /**
   * 普通日程转为待办：新建普通待办（标题取日程、备注正文移交为待办描述），日程挂到它上面成为安排；
   * 保留日程原有提醒、清掉时区记录（安排按本机时间记录），恢复字段只留在当前主进程连接。
   */
  static convertEventToTodo(
    db: Database.Database,
    payload: { eventId: number; groupId: number; priority?: TodoPriority }
  ): { item: TodoItem; event: CalendarEvent; undo: TodoScheduleUndo } {
    const row = db.prepare("SELECT * FROM calendar_event WHERE id = ?").get(payload.eventId) as
      | SqliteRow
      | undefined;
    if (!row) throw new Error("EVENT_NOT_FOUND: 日程已删除");
    if (row.todo_item_id != null) throw new Error("ALREADY_TODO: 日程已关联待办");
    const blocked = this.eventConversionBlock(db, row);
    if (blocked) throw new Error(`EVENT_CONVERSION_BLOCKED: ${blocked}`);
    this.assertActiveGroup(db, payload.groupId);
    const reminders = ItemReminderTable.list(db, "event", payload.eventId);
    // 时区化存储的日程：按本机当前时间落回墙上时间，再清掉时区列
    const event = CalendarEventTable.parseCalendarEvent(row);
    const created = this.createItem(db, {
      groupId: payload.groupId,
      title: event.title,
      type: "normal",
      priority: payload.priority,
    });
    if (row.detail_content_id)
      db.prepare("UPDATE todo_item SET description_content_id = ? WHERE id = ?").run(
        row.detail_content_id,
        created.id
      );
    const now = Date.now();
    db.prepare(
      `UPDATE calendar_event SET todo_item_id = ?, detail_content_id = 0, start_date = ?, end_date = ?,
         start_time = ?, end_time = ?, start_utc_ms = NULL, end_utc_ms = NULL, start_time_zone = NULL,
         end_time_zone = NULL, update_time = ? WHERE id = ?`
    ).run(
      created.id,
      event.startDate,
      event.endDate,
      event.startTime,
      event.endTime,
      now,
      payload.eventId
    );
    Operation.insertOperation(db, "calendar_event", "update", payload.eventId, now);
    const token = rememberTodoScheduleUndo(db, {
      kind: "convert",
      itemId: created.id,
      eventId: payload.eventId,
      originalEvent: row,
      originalReminders: reminders,
    });
    return {
      item: this.getItemById(db, created.id),
      event: CalendarEventTable.getEventById(db, payload.eventId),
      undo: { token },
    };
  }

  /** 撤销转为待办：日程还原备注、提醒与时区记录并解除关联，删掉转换时新建的待办 */
  static undoConvertEventToTodo(db: Database.Database, payload: TodoScheduleUndo): CalendarEvent {
    const record = readTodoScheduleUndo(db, payload.token, "convert");
    const { eventId, itemId: todoItemId, originalEvent: restore } = record;
    if (!restore) throw new Error("UNDO_STALE: 撤销记录已失效");
    if (!CalendarTable.getDirectoryItem(db, Number(restore.calendar_id))?.writable)
      throw new Error("UNDO_STALE: 日历已不可修改");
    // 描述正文交还日程：先摘掉待办上的引用，删待办时不会连带删掉正文
    db.prepare("UPDATE todo_item SET description_content_id = NULL WHERE id = ?").run(todoItemId);
    const now = Date.now();
    db.prepare(
      `UPDATE calendar_event SET todo_item_id = NULL, detail_content_id = ?, start_date = ?, end_date = ?, start_time = ?, end_time = ?, start_utc_ms = ?, end_utc_ms = ?,
         start_time_zone = ?, end_time_zone = ?, update_time = ? WHERE id = ?`
    ).run(
      restore.detail_content_id,
      restore.start_date,
      restore.end_date,
      restore.start_time,
      restore.end_time,
      restore.start_utc_ms,
      restore.end_utc_ms,
      restore.start_time_zone,
      restore.end_time_zone,
      now,
      eventId
    );
    ItemReminderTable.replace(db, "event", eventId, record.originalReminders ?? []);
    Operation.insertOperation(db, "calendar_event", "update", eventId, now);
    this.deleteItemCascade(db, { id: todoItemId });
    return CalendarEventTable.getEventById(db, eventId);
  }

  /** 解除安排与待办的关联：日程留作普通日程（标题保留当前值），待办不受影响 */
  static unlinkSchedule(db: Database.Database, payload: { eventId: number }): CalendarEvent {
    const changes = db
      .prepare(
        "UPDATE calendar_event SET todo_item_id = NULL, update_time = ? WHERE id = ? AND todo_item_id IS NOT NULL"
      )
      .run(Date.now(), payload.eventId).changes;
    if (!changes) throw new Error("NOT_LINKED: 日程未关联待办");
    db.prepare("DELETE FROM todo_schedule_occurrence WHERE calendar_event_id=?").run(
      payload.eventId
    );
    Operation.insertOperation(db, "calendar_event", "update", payload.eventId, Date.now());
    return CalendarEventTable.getEventById(db, payload.eventId);
  }

  /**
   * 日历一致性：截止任务在增改后写入「待办清单」日历；类型变更先清旧映射再按新类型重建。
   * 周期任务的日历事件由日历读取时按规则即时生成（calendar-event.getEventsByDateRange），这里不写。
   * 必要同步失败向事务调用方传播，避免提交不一致的待办与标记。
   */
  static syncCalendar(db: Database.Database, item: TodoItem, previousType?: TodoItemType) {
    if (previousType && previousType !== item.type) {
      TodoCalendarSyncTable.removeTodoItem(db, { todoItemId: item.id });
    }
    if (item.type === "deadline") {
      TodoCalendarSyncTable.syncTodoItem(db, { todoItem: item });
    }
  }

  static parse(row: SqliteRow): TodoItem {
    const item: TodoItem = {
      id: row.id as number,
      groupId: row.group_id as number,
      parentId: (row.parent_id as number | null) ?? null,
      title: row.title as string,
      type: (row.type as TodoItemType) || "normal",
      descriptionContentId: (row.description_content_id as number | null) ?? null,
      isCompleted: Boolean(row.is_completed),
      startAt: (row.start_at as number | null) ?? null,
      dueAt: (row.due_at as number | null) ?? null,
      remindBefore: (row.remind_before as number | null) ?? null,
      priority: isTodoPriority(row.priority) ? row.priority : "none",
      tags: TodoItemTable.parseTags(row.tags),
      completedAt: (row.completed_at as number | null) ?? null,
      sortIndex: row.sort_index as number,
      isArchived: Boolean(row.is_archived),
      createTime: row.create_time as number,
      updateTime: row.update_time as number,
    };

    // 如果 JOIN 了 content 表，添加 descriptionContent
    if (row.content_content) {
      item.descriptionContent = JSON.parse(row.content_content as string);
    }

    return item;
  }

  static listItems(db: Database.Database, params: { groupId: number }): TodoItem[] {
    const stmt = db.prepare(
      `SELECT
        ti.*,
        c.content as content_content
      FROM todo_item ti
      LEFT JOIN content_snapshots c ON ti.description_content_id = c.id
      WHERE ti.group_id = ? AND ti.is_archived = 0
      ORDER BY ti.parent_id IS NOT NULL, ti.parent_id, ti.sort_index`
    );
    return (stmt.all(params.groupId) as SqliteRow[]).map(this.parse);
  }

  // 按任务类型列出所有任务（用于系统组，含收件箱）
  static listItemsByType(
    db: Database.Database,
    params: { type: TodoItemType | "all" | "inbox" }
  ): TodoItem[] {
    let sql = `
      SELECT
        ti.*,
        c.content as content_content
      FROM todo_item ti
      LEFT JOIN content_snapshots c ON ti.description_content_id = c.id
      WHERE ti.is_archived = 0
    `;

    let rows: unknown[];
    if (params.type === "inbox") {
      const inbox = db
        .prepare(`SELECT id FROM todo_group WHERE is_system = 1 AND system_type = 'inbox' LIMIT 1`)
        .get() as { id: number } | undefined;
      if (!inbox) return [];
      sql += ` AND ti.group_id = ? ORDER BY ti.group_id, ti.parent_id IS NOT NULL, ti.parent_id, ti.sort_index`;
      rows = db.prepare(sql).all(inbox.id);
    } else {
      if (params.type !== "all") {
        sql += ` AND ti.type = ?`;
      }
      sql += ` ORDER BY ti.group_id, ti.parent_id IS NOT NULL, ti.parent_id, ti.sort_index`;
      const stmt = db.prepare(sql);
      rows = params.type === "all" ? stmt.all() : stmt.all(params.type);
    }
    const extras = ItemReminderTable.extrasByOwner(db, "todo");
    return (rows as SqliteRow[]).map(row => {
      const item = this.parse(row);
      const extra = extras.get(item.id);
      if (extra && item.remindBefore != null) item.extraReminders = extra;
      return item;
    });
  }

  static getMaxSortIndexInParent(
    db: Database.Database,
    parentId: number | null,
    groupId: number
  ): number {
    const stmt = parentId
      ? db.prepare(
          `SELECT MAX(sort_index) AS max_idx FROM todo_item WHERE parent_id = ? AND group_id = ?`
        )
      : db.prepare(
          `SELECT MAX(sort_index) AS max_idx FROM todo_item WHERE parent_id IS NULL AND group_id = ?`
        );
    const row = parentId
      ? (stmt.get(parentId, groupId) as { max_idx: number | null } | undefined)
      : (stmt.get(groupId) as { max_idx: number | null } | undefined);
    return row?.max_idx ?? 0;
  }

  static createItem(
    db: Database.Database,
    payload: CreateTodoItem,
    options: { syncCalendar?: boolean } = {}
  ): TodoItem {
    const now = Date.now();
    const sortIndex =
      this.getMaxSortIndexInParent(db, payload.parentId ?? null, payload.groupId) + 1024;

    // 如果提供了 description，创建 content 记录
    let descriptionContentId: number | null = null;
    if (payload.description) {
      const content = [
        {
          type: "paragraph",
          children: [{ type: "formatted", text: payload.description }],
        },
      ] satisfies Descendant[];
      const document = prepareTaskNodes(content);
      descriptionContentId = ContentTable.createContent(db, {
        content: document.content as Descendant[],
        contracts: document.contracts,
      });
    }

    // 确定任务类型、优先级与标签：未显式指定类型时，带截止时间自动推导为 deadline
    this.assertType(payload.type);
    const type = payload.type ?? (payload.dueAt != null ? "deadline" : "normal");
    const priority = this.assertPriority(payload.priority);
    const tags = JSON.stringify(this.normalizeTags(payload.tags));

    const insert = db.prepare(
      `INSERT INTO todo_item (id, group_id, parent_id, title, type, description_content_id, is_completed, start_at, due_at, remind_before, priority, tags, completed_at, sort_index, is_archived, create_time, update_time)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, 0, ?, ?)`
    );
    const res = insert.run(
      getNextTaskEntityId(db, "todo_item"),
      payload.groupId,
      payload.parentId ?? null,
      payload.title,
      type,
      descriptionContentId,
      payload.startAt ?? null,
      payload.dueAt ?? null,
      payload.remindBefore ?? null,
      priority,
      tags,
      sortIndex,
      now,
      now
    );
    const created = this.getItemById(db, Number(res.lastInsertRowid));
    if (options.syncCalendar !== false) this.syncCalendar(db, created);
    return created;
  }

  static getItemById(db: Database.Database, id: number): TodoItem {
    const row = db
      .prepare(
        `SELECT
          ti.*,
          c.content as content_content
        FROM todo_item ti
        LEFT JOIN content_snapshots c ON ti.description_content_id = c.id
        WHERE ti.id = ?`
      )
      .get(id) as SqliteRow | undefined;
    if (!row) throw new Error(`Todo ${id} not found`);
    return this.parse(row);
  }

  static changeItemType(
    db: Database.Database,
    payload: { id: number; type: TodoItemType }
  ): TodoItem {
    const { id, type } = payload;
    const today = new Date().setHours(0, 0, 0, 0);
    const current = db.prepare("SELECT type, due_at FROM todo_item WHERE id = ?").get(id) as
      | { type: string; due_at: number | null }
      | undefined;
    const patch: UpdateTodoItem = { id, type };
    if (type === "deadline" && current?.due_at == null) {
      patch.dueAt = today;
    }
    // 跨任务类型时清理不兼容提醒（截止任务为提前毫秒，重复任务为当天负数钟点）
    if (current && current.type !== type) {
      patch.remindBefore = null;
      ItemReminderTable.replace(db, "todo", id, []);
    }
    const item = this.updateItem(db, patch);
    if (
      type === "recurring" &&
      !TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: id })
    ) {
      TodoRecurrenceTable.createRecurrence(db, { todoItemId: id, type: "daily", startDate: today });
    }
    return item;
  }

  static updateItem(db: Database.Database, payload: UpdateTodoItem): TodoItem {
    const now = Date.now();
    const cur = db.prepare(`SELECT * FROM todo_item WHERE id = ?`).get(payload.id) as
      | {
          title: string;
          type: string;
          description_content_id: number | null;
          start_at: number | null;
          due_at: number | null;
          remind_before: number | null;
          priority: string | null;
          tags: string | null;
        }
      | undefined;
    if (!cur) throw new Error("todo_item not found");

    this.assertType(payload.type);
    const title = payload.title ?? cur.title;
    const dueAt = (payload.dueAt === undefined ? cur.due_at : payload.dueAt) ?? null;
    // 未显式指定 type 时，非周期任务按 dueAt 是否存在自动推导 deadline / normal
    const type =
      payload.type ??
      (cur.type === "recurring"
        ? "recurring"
        : payload.dueAt !== undefined
          ? dueAt != null
            ? "deadline"
            : "normal"
          : cur.type);
    const descriptionContentId =
      payload.descriptionContentId === undefined
        ? cur.description_content_id
        : payload.descriptionContentId;
    const startAt = (payload.startAt === undefined ? cur.start_at : payload.startAt) ?? null;
    const resetReminders =
      type !== cur.type ||
      (payload.dueAt !== undefined &&
        (dueAt == null ||
          (cur.due_at != null && isDateOnlyTimestamp(cur.due_at) !== isDateOnlyTimestamp(dueAt))));
    const canRemind = type === "recurring" || (type === "deadline" && dueAt != null);
    const remindBefore = !canRemind
      ? null
      : payload.remindBefore !== undefined
        ? payload.remindBefore
        : resetReminders
          ? null
          : cur.remind_before;
    const priority =
      payload.priority === undefined
        ? this.assertPriority(cur.priority ?? undefined)
        : this.assertPriority(payload.priority);
    const tags =
      payload.tags === undefined
        ? (cur.tags ?? "[]")
        : JSON.stringify(this.normalizeTags(payload.tags));

    db.prepare(
      `UPDATE todo_item SET title = ?, type = ?, description_content_id = ?, start_at = ?, due_at = ?, remind_before = ?, priority = ?, tags = ?, update_time = ? WHERE id = ?`
    ).run(
      title,
      type,
      descriptionContentId,
      startAt,
      dueAt,
      remindBefore,
      priority,
      tags,
      now,
      payload.id
    );
    if (resetReminders || payload.remindBefore === null) {
      ItemReminderTable.replace(db, "todo", payload.id, []);
    }
    // 安排的标题跟随待办
    if (title !== cur.title) {
      db.prepare(`UPDATE calendar_event SET title = ?, update_time = ? WHERE todo_item_id = ?`).run(
        title,
        now,
        payload.id
      );
    }

    const row = db
      .prepare(
        `SELECT
          ti.*,
          c.content as content_content
        FROM todo_item ti
        LEFT JOIN content_snapshots c ON ti.description_content_id = c.id
        WHERE ti.id = ?`
      )
      .get(payload.id) as SqliteRow;
    const updated = this.parse(row);
    this.syncCalendar(db, updated, cur.type as TodoItemType);
    return updated;
  }

  static archiveItem(db: Database.Database, params: { id: number; isArchived: boolean }): number {
    const now = Date.now();
    const res = db
      .prepare(`UPDATE todo_item SET is_archived = ?, update_time = ? WHERE id = ?`)
      .run(params.isArchived ? 1 : 0, now, params.id);
    return res.changes;
  }

  static deleteItem(db: Database.Database, id: number): number {
    // 先清日历映射与事件（映射表无外键，不清会残留到下次启动的孤儿清理）
    TodoCalendarSyncTable.removeTodoItem(db, { todoItemId: id });
    this.releaseSchedules(db, id);

    // 获取 description_content_id
    const item = db.prepare(`SELECT description_content_id FROM todo_item WHERE id = ?`).get(id) as
      | { description_content_id: number | null }
      | undefined;

    // 删除待办项
    const changes = db.prepare(`DELETE FROM todo_item WHERE id = ?`).run(id).changes;

    // 如果有关联的 content，删除它（会减少引用计数）
    if (item?.description_content_id) {
      ContentTable.deleteContent(db, item.description_content_id);
    }

    return changes;
  }

  static toggleCompleteCascade(
    db: Database.Database,
    params: { id: number; isCompleted: boolean }
  ): number {
    const now = Date.now();
    const isCompleted = params.isCompleted ? 1 : 0;
    db.exec(
      `WITH RECURSIVE descendants(id) AS (
        SELECT id FROM todo_item WHERE id = ${params.id}
        UNION
        SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
      )
      UPDATE todo_item
      SET is_completed = ${isCompleted},
          completed_at = CASE WHEN ${isCompleted} = 1 THEN ${now} ELSE NULL END,
          update_time = ${now}
      WHERE id IN (SELECT id FROM descendants);`
    );
    const res = db.prepare(`SELECT changes() AS c`).get() as { c: number };
    return res.c;
  }

  /**
   * 移动 / 排序。位置语义（与 legacy SortableItem、MCP move_todo 一致）：
   *  - beforeId = 插到它「前面」（落位后的下一个兄弟）；afterId = 插到它「后面」（落位后的上一个兄弟）；
   *  - 两者都给时以 beforeId 定位（两者本应相邻）；都不给 = 追加到末尾。
   * sort_index 取前后邻居的中点；间隙耗尽（相邻整数）时整组按 1024 步长重排并把目标放进正确位置——
   * 旧实现两参分支不校验碰撞（反复插入同一对之间会撞值乱序），单参分支碰撞时把目标兜底扔到末尾。
   */
  static moveAndReorder(db: Database.Database, payload: MoveAndReorderPayload): TodoItem {
    const now = Date.now();
    const STEP = 1024;

    const siblings = this.listSiblings(db, payload.toGroupId, payload.toParentId ?? null)
      .filter(s => s.id !== payload.id)
      .sort((a, b) => a.sortIndex - b.sortIndex);
    const indexOf = (id?: number) => (id == null ? -1 : siblings.findIndex(s => s.id === id));

    let position = siblings.length;
    if (indexOf(payload.beforeId) >= 0) position = indexOf(payload.beforeId);
    else if (indexOf(payload.afterId) >= 0) position = indexOf(payload.afterId) + 1;

    const lower = position > 0 ? siblings[position - 1].sortIndex : 0;
    const upper = position < siblings.length ? siblings[position].sortIndex : lower + 2 * STEP;
    let newIndex = Math.floor((lower + upper) / 2);

    if (!Number.isFinite(newIndex) || newIndex <= lower || newIndex >= upper) {
      const update = db.prepare(
        `UPDATE todo_item SET sort_index = ?, update_time = ? WHERE id = ?`
      );
      siblings.forEach((sibling, i) => {
        update.run((i < position ? i + 1 : i + 2) * STEP, now, sibling.id);
      });
      newIndex = (position + 1) * STEP;
    }

    db.prepare(
      `UPDATE todo_item SET group_id = ?, parent_id = ?, sort_index = ?, update_time = ? WHERE id = ?`
    ).run(payload.toGroupId, payload.toParentId ?? null, newIndex, now, payload.id);

    // 跨项目移动时子任务随父迁移（子树 group_id 与根保持一致，否则子任务留在原项目成孤儿）
    db.prepare(
      `WITH RECURSIVE descendants(id) AS (
        SELECT id FROM todo_item WHERE parent_id = ?
        UNION
        SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
      )
      UPDATE todo_item SET group_id = ?, update_time = ?
      WHERE id IN (SELECT id FROM descendants) AND group_id != ?`
    ).run(payload.id, payload.toGroupId, now, payload.toGroupId);

    const row = db.prepare(`SELECT * FROM todo_item WHERE id = ?`).get(payload.id) as SqliteRow;
    return this.parse(row);
  }

  static listSiblings(db: Database.Database, groupId: number, parentId: number | null): TodoItem[] {
    const stmt =
      parentId !== null
        ? db.prepare(
            `SELECT * FROM todo_item WHERE group_id = ? AND parent_id = ? ORDER BY sort_index`
          )
        : db.prepare(
            `SELECT * FROM todo_item WHERE group_id = ? AND parent_id IS NULL ORDER BY sort_index`
          );
    const rows =
      parentId !== null
        ? (stmt.all(groupId, parentId) as SqliteRow[])
        : (stmt.all(groupId) as SqliteRow[]);
    return rows.map(this.parse);
  }

  // 新增：相对位置创建 TodoItem
  static createItemRelative(
    db: Database.Database,
    payload: {
      refId: number;
      position: "child" | "above" | "below";
      title: string;
      type?: TodoItemType;
      description?: string;
      startAt?: number | null;
      dueAt?: number | null;
      remindBefore?: number | null;
      priority?: TodoPriority;
      tags?: string[];
    }
  ): TodoItem {
    const ref = db.prepare(`SELECT * FROM todo_item WHERE id = ?`).get(payload.refId) as
      | SqliteRow
      | undefined;
    if (!ref) throw new Error("ref todo_item not found");

    const refItem = this.parse(ref);

    // 1) 先创建
    const created = this.createItem(db, {
      groupId: refItem.groupId,
      parentId: payload.position === "child" ? refItem.id : refItem.parentId,
      title: payload.title,
      type: payload.type,
      description: payload.description,
      startAt: payload.startAt ?? null,
      dueAt: payload.dueAt ?? null,
      remindBefore: payload.remindBefore ?? null,
      priority: payload.priority,
      tags: payload.tags,
    });

    if (payload.position === "child") {
      return created;
    }

    // 2) 计算相对排序并移动
    let beforeId: number | undefined;
    let afterId: number | undefined;

    if (payload.position === "above") {
      // 插到 ref 上方 => between(prevSibling, ref)
      const siblings = this.listSiblings(db, refItem.groupId, refItem.parentId);
      const idx = siblings.findIndex(s => s.id === refItem.id);
      const prev = idx > 0 ? siblings[idx - 1] : undefined;
      beforeId = prev?.id;
      afterId = refItem.id;
    } else if (payload.position === "below") {
      // 插到 ref 下方 => between(ref, nextSibling)
      const siblings = this.listSiblings(db, refItem.groupId, refItem.parentId);
      const idx = siblings.findIndex(s => s.id === refItem.id);
      const next = idx >= 0 && idx < siblings.length - 1 ? siblings[idx + 1] : undefined;
      beforeId = refItem.id;
      afterId = next?.id;
    }

    const moved = this.moveAndReorder(db, {
      id: created.id,
      toGroupId: refItem.groupId,
      toParentId: refItem.parentId,
      beforeId,
      afterId,
    });

    return moved;
  }

  // 递归删除：删除指定节点及其所有子节点
  static deleteItemCascade(db: Database.Database, params: { id: number }): number {
    const id = typeof params === "object" ? params.id : (params as unknown as number);
    // UNION（非 UNION ALL）去重：parent_id 成环的脏数据下递归也能终止
    const rows = db
      .prepare(
        `
      WITH RECURSIVE descendants(id) AS (
        SELECT id FROM todo_item WHERE id = ?
        UNION
        SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
      )
      SELECT id FROM descendants
    `
      )
      .all(id) as Array<{ id: number }>;
    return this.deleteItemsWithRelations(
      db,
      rows.map(r => r.id)
    );
  }

  /**
   * 按 id 集合删除任务及其全部关联：日历映射 / 周期规则 + 打卡 / 笔记链接（按 detach 口径减引用）/ 描述内容。
   * 这些表无外键级联，需显式清理；调用方负责算好集合（含子孙）。返回删除的任务数。
   */
  static deleteItemsWithRelations(db: Database.Database, ids: number[]): number {
    let changes = 0;
    for (const id of ids) {
      const row = db
        .prepare(`SELECT description_content_id FROM todo_item WHERE id = ?`)
        .get(id) as { description_content_id: number | null } | undefined;
      if (!row) continue;

      TodoCalendarSyncTable.removeTodoItem(db, { todoItemId: id });
      this.releaseSchedules(db, id);
      db.prepare(
        `DELETE FROM todo_recurrence_completion
         WHERE recurrence_id IN (SELECT id FROM todo_recurrence WHERE todo_item_id = ?)`
      ).run(id);
      db.prepare(`DELETE FROM todo_recurrence WHERE todo_item_id = ?`).run(id);
      db.prepare("DELETE FROM todo_recurrence_history WHERE todo_item_id=?").run(id);
      db.prepare("DELETE FROM todo_occurrence_override WHERE todo_item_id=?").run(id);
      const links = db.prepare(`SELECT id FROM todo_note_link WHERE todo_id = ?`).all(id) as Array<{
        id: number;
      }>;
      for (const link of links) TodoNoteLinkTable.detach(db, { linkId: link.id });

      changes += db.prepare(`DELETE FROM todo_item WHERE id = ?`).run(id).changes;
      // 删除关联的 content（会减少引用计数）
      if (row.description_content_id) {
        ContentTable.deleteContent(db, row.description_content_id);
      }
    }
    return changes;
  }

  /** 批量更新待办（单事务：完成 / 逾期顺延 / 改优先级 / 追加标签 / 移动项目 / 删除 / 快照恢复） */
  static batchUpdate(
    db: Database.Database,
    payload: TodoBatchUpdatePayload
  ): TodoBatchUpdateResult {
    return db.transaction(() => {
      const updatedIds: number[] = [];
      const undoSnapshot: TodoBatchUndoSnapshotItem[] = [];

      if (payload.action === "restoreSnapshot") {
        for (const snap of payload.snapshot) {
          if (
            db.prepare("SELECT 1 FROM todo_item WHERE id=?").get(snap.id) &&
            snap.expectedFingerprint !== undoFingerprint(db, snap)
          ) {
            throw new Error("TODO_UNDO_CONFLICT: 待办或打卡记录已变化，无法撤销");
          }
        }
        const now = Date.now();
        for (const snap of payload.snapshot) {
          const cur = db.prepare(`SELECT id, group_id FROM todo_item WHERE id = ?`).get(snap.id) as
            | { id: number; group_id: number }
            | undefined;
          if (!cur) continue;
          if (snap.action === "complete") {
            if (snap.recurrenceOccurrence)
              restoreOccurrenceUndo(db, snap.id, snap.recurrenceOccurrence);
            if (snap.isCompleted !== undefined) {
              db.prepare(
                `UPDATE todo_item SET is_completed = ?, completed_at = ?, update_time = ? WHERE id = ?`
              ).run(snap.isCompleted ? 1 : 0, snap.completedAt ?? null, now, snap.id);
            }
          } else if (snap.action === "moveGroup") {
            this.assertActiveGroup(db, snap.groupId);
            if (
              snap.parentId != null &&
              !db
                .prepare("SELECT 1 FROM todo_item WHERE id=? AND group_id=?")
                .get(snap.parentId, snap.groupId)
            )
              throw new Error("TODO_PARENT_CHANGED: 原父任务已变化，无法撤销移动");
            this.moveAndReorder(db, {
              id: snap.id,
              toGroupId: snap.groupId,
              toParentId: snap.parentId,
            });
            db.prepare("UPDATE todo_item SET sort_index=? WHERE id=?").run(snap.sortIndex, snap.id);
          } else if (snap.action === "reschedule") {
            this.updateItem(db, { id: snap.id, type: snap.type, dueAt: snap.dueAt });
            ItemReminderTable.setTodoReminders(db, snap.id, snap.reminders);
          } else if (snap.action === "setPriority") {
            this.updateItem(db, { id: snap.id, priority: snap.priority });
          } else if (snap.action === "addTags") {
            this.updateItem(db, { id: snap.id, tags: snap.tags });
          }
          updatedIds.push(snap.id);
        }
        return { updatedIds, undoSnapshot };
      }

      const selectedIds = new Set(payload.ids);
      const uniqueIds = [...selectedIds].filter(
        id =>
          payload.action !== "moveGroup" ||
          !(
            db
              .prepare(`WITH RECURSIVE ancestors(id) AS (
          SELECT parent_id FROM todo_item WHERE id=? AND parent_id IS NOT NULL
          UNION SELECT t.parent_id FROM todo_item t JOIN ancestors a ON a.id=t.id WHERE t.parent_id IS NOT NULL
        ) SELECT id FROM ancestors`)
              .all(id) as Array<{ id: number }>
          ).some(ancestor => selectedIds.has(ancestor.id))
      );
      if (payload.action === "moveGroup") {
        this.assertActiveGroup(db, payload.groupId);
      }

      if (payload.action === "delete") {
        const deleted = this.deleteItemsWithRelations(db, uniqueIds);
        return { updatedIds: deleted > 0 ? uniqueIds : [], undoSnapshot };
      }

      if (payload.action === "complete") {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const todayStart = today.getTime();
        const snapshots = new Map<number, TodoBatchUndoSnapshotItem>();

        for (const id of uniqueIds) {
          const cur = db
            .prepare(
              `SELECT id, group_id, parent_id, sort_index, type, due_at, priority, tags, is_completed, completed_at
               FROM todo_item WHERE id = ?`
            )
            .get(id) as
            | {
                id: number;
                group_id: number;
                parent_id: number | null;
                sort_index: number;
                type: TodoItemType;
                due_at: number | null;
                priority: string | null;
                tags: string | null;
                is_completed: number;
                completed_at: number | null;
              }
            | undefined;
          if (!cur) continue;

          if (cur.type === "recurring") {
            const rec = TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: id });
            if (!rec) continue;
            const day = localDate(todayStart);
            const holidays = rec.segments?.some(segment => segment.rule?.excludeHolidays)
              ? holidayService.cachedHolidayWindow(todayStart - 366 * 86_400_000, todayStart)
              : undefined;
            const occurrences = taskOccurrencesInRange(
              rec.segments ?? [],
              rec.occurrenceState ?? {},
              day,
              day,
              holidays
            );
            if (occurrences.length > 1)
              throw new Error("OCCURRENCE_AMBIGUOUS: 当天有多个实例，请指定原始实例");
            const occurrence = occurrences[0];
            if (!occurrence) continue;
            const scheduledDate = new Date(
              `${occurrence.occurrence.occurrenceDate}T00:00:00`
            ).getTime();
            const existing = TodoRecurrenceCompletionTable.getCompletion(db, {
              recurrenceId: rec.id,
              scheduledDate,
            });
            if (
              occurrence.state.completedAt != null ||
              (existing?.completedAt != null && !existing.skipped)
            )
              continue;
            let snap = snapshots.get(cur.id);
            if (!snap) {
              snap = {
                id: cur.id,
                action: "complete",
                expectedFingerprint: "",
                dueAt: cur.due_at,
                type: cur.type,
                priority: this.assertPriority(cur.priority ?? undefined),
                groupId: cur.group_id,
                tags: this.parseTags(cur.tags),
                parentId: cur.parent_id,
                sortIndex: cur.sort_index,
                reminders: ItemReminderTable.getTodoReminders(db, cur.id),
              };
              snapshots.set(cur.id, snap);
              undoSnapshot.push(snap);
            }
            snap.recurrenceOccurrence = captureOccurrenceUndo(
              db,
              cur.id,
              rec.id,
              scheduledDate,
              occurrence.occurrence.occurrenceDate
            );
            TodoRecurrenceCompletionTable.completeRecurrence(db, {
              recurrenceId: rec.id,
              scheduledDate,
              originalOccurrence: true,
            });
            updatedIds.push(id);
            continue;
          }

          if (cur.is_completed) continue;
          const subtree = db
            .prepare(
              `WITH RECURSIVE descendants(id) AS (
                SELECT id FROM todo_item WHERE id = ?
                UNION
                SELECT ti.id FROM todo_item ti JOIN descendants d ON ti.parent_id = d.id
              )
              SELECT id, group_id, parent_id, sort_index, type, due_at, priority, tags, is_completed, completed_at
              FROM todo_item WHERE id IN (SELECT id FROM descendants)`
            )
            .all(id) as Array<{
            id: number;
            group_id: number;
            parent_id: number | null;
            sort_index: number;
            type: TodoItemType;
            due_at: number | null;
            priority: string | null;
            tags: string | null;
            is_completed: number;
            completed_at: number | null;
          }>;
          for (const node of subtree) {
            let snap = snapshots.get(node.id);
            if (!snap) {
              snap = {
                id: node.id,
                action: "complete",
                expectedFingerprint: "",
                dueAt: node.due_at,
                type: node.type,
                priority: this.assertPriority(node.priority ?? undefined),
                groupId: node.group_id,
                tags: this.parseTags(node.tags),
                parentId: node.parent_id,
                sortIndex: node.sort_index,
                reminders: ItemReminderTable.getTodoReminders(db, node.id),
              };
              snapshots.set(node.id, snap);
              undoSnapshot.push(snap);
            }
            if (snap.isCompleted === undefined) {
              snap.isCompleted = Boolean(node.is_completed);
              snap.completedAt = node.completed_at;
            }
          }
          this.toggleCompleteCascade(db, { id, isCompleted: true });
          updatedIds.push(id);
        }

        for (const snap of undoSnapshot) snap.expectedFingerprint = undoFingerprint(db, snap);
        return { updatedIds, undoSnapshot };
      }

      for (const id of uniqueIds) {
        const cur = db
          .prepare(
            `SELECT id, group_id, parent_id, sort_index, type, due_at, priority, tags FROM todo_item WHERE id = ?`
          )
          .get(id) as
          | {
              id: number;
              group_id: number;
              parent_id: number | null;
              sort_index: number;
              type: TodoItemType;
              due_at: number | null;
              priority: string | null;
              tags: string | null;
            }
          | undefined;
        if (!cur) continue;

        const curTags = this.parseTags(cur.tags);
        const curPriority = this.assertPriority(cur.priority ?? undefined);
        undoSnapshot.push({
          id: cur.id,
          action: payload.action,
          expectedFingerprint: "",
          dueAt: cur.due_at,
          type: cur.type,
          priority: curPriority,
          groupId: cur.group_id,
          tags: curTags,
          parentId: cur.parent_id,
          sortIndex: cur.sort_index,
          reminders: ItemReminderTable.getTodoReminders(db, cur.id),
        });

        if (payload.action === "reschedule") {
          if (cur.type === "recurring") {
            undoSnapshot.pop();
            continue;
          }
          let nextDueAt = payload.dueAt;
          if (nextDueAt != null && payload.preserveTime && cur.due_at != null) {
            const orig = new Date(cur.due_at);
            const hasClock = !isDateOnlyTimestamp(cur.due_at);
            if (hasClock) {
              const shifted = new Date(nextDueAt);
              shifted.setHours(orig.getHours(), orig.getMinutes(), 0, 0);
              nextDueAt = shifted.getTime();
            }
          }
          this.updateItem(db, {
            id,
            dueAt: nextDueAt,
            type: nextDueAt != null ? "deadline" : "normal",
          });
          updatedIds.push(id);
        } else if (payload.action === "setPriority") {
          this.updateItem(db, { id, priority: payload.priority });
          updatedIds.push(id);
        } else if (payload.action === "addTags") {
          const merged = this.normalizeTags([...curTags, ...payload.tags]);
          this.updateItem(db, { id, tags: merged });
          updatedIds.push(id);
        } else if (payload.action === "moveGroup") {
          if (cur.group_id !== payload.groupId) {
            this.moveAndReorder(db, { id, toGroupId: payload.groupId, toParentId: null });
          }
          updatedIds.push(id);
        }
      }

      for (const snap of undoSnapshot) snap.expectedFingerprint = undoFingerprint(db, snap);
      return { updatedIds, undoSnapshot };
    })();
  }

  /** 批量重命名待办标签（目标名已存在即合并去重），返回受影响的条数 */
  static renameTag(db: Database.Database, params: { from: string; to: string }): number {
    const to = params.to.trim();
    if (!to) throw new Error("标签名不能为空");
    return this.rewriteTags(db, tags =>
      renameTagInList(tags, params.from, to, { hierarchical: false })
    );
  }

  /** 从所有未归档待办中移除指定标签，待办本身不受影响 */
  static removeTag(db: Database.Database, params: { tag: string }): number {
    return this.rewriteTags(db, tags =>
      removeTagFromList(tags, params.tag, { hierarchical: false })
    );
  }

  private static rewriteTags(db: Database.Database, rewrite: (tags: string[]) => string[]): number {
    const rows = db.prepare("SELECT id, tags FROM todo_item WHERE is_archived = 0").all() as {
      id: number;
      tags: string | null;
    }[];
    const update = db.prepare("UPDATE todo_item SET tags = ?, update_time = ? WHERE id = ?");
    return db.transaction(() => {
      const now = Date.now();
      let changed = 0;
      for (const row of rows) {
        const current = this.parseTags(row.tags);
        const next = this.normalizeTags(rewrite(current));
        if (sameTags(current, next)) continue;
        update.run(JSON.stringify(next), now, row.id);
        changed += 1;
      }
      return changed;
    })();
  }
}
