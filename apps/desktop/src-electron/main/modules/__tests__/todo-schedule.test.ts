/**
 * 安排（calendar_event.todo_item_id）：把待办安排进时段、安排概况、标题跟随、删除待办时的处理、孤儿清理、勾选来源。
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron");
// 与 todo-calendar-consistency 同款：切断 tables → database 模块的循环依赖链
vi.mock("../video-note-index-queue");

import CalendarTable from "../tables/calendar";
import CalendarEventTable from "../tables/calendar-event";
import TodoGroupTable from "../tables/todo-group";
import TodoItemTable from "../tables/todo-item";
import TodoCalendarSyncTable from "../tables/todo-calendar-sync";
import TodoCalendarMappingTable from "../tables/todo-calendar-mapping";
import TodoNoteLinkTable from "../tables/todo-note-link";
import ContentTable from "../tables/content";
import ItemReminderTable from "../tables/item-reminder";
import { must } from "../../test-support";
import { createTestDatabase } from "./todo-schedule-fixture";
import { executeDatabaseCommand } from "../database-command";

const DAY = new Date(2026, 9, 5).getTime();
const NOW = new Date(2026, 9, 5, 12, 0).getTime();

describe("安排（calendar_event.todo_item_id）", () => {
  let db: Database.Database;
  let groupId: number;
  let calendarId: number;

  beforeEach(() => {
    db = createTestDatabase();
    groupId = must(
      TodoGroupTable.createGroup(db, { title: "工作", color: "blue" }),
      "TodoGroupTable.createGroup(db, { title: '工作',..."
    ).id;
    calendarId = CalendarTable.createCalendar(db, {
      title: "工作",
      color: "blue" as never,
      descriptionContentId: 0,
      archived: false,
      pinned: false,
      visible: true,
      orderIndex: 0,
    }).id;
  });
  afterEach(() => db.close());

  const schedule = (todoItemId: number, startTime: number, endTime: number, day = DAY) =>
    CalendarEventTable.createEventForTodo(db, { todoItemId, startDate: day, startTime, endTime });
  const linkOf = (id: number) =>
    db.prepare("SELECT todo_item_id FROM calendar_event WHERE id = ?").get(id) as
      | { todo_item_id: number | null }
      | undefined;

  it("安排进默认用户日历：标题取待办、备注不与待办描述共用、关联待办", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告", description: "大纲" });
    expect(schedule(item.id, 540, 660)).toMatchObject({
      calendarId,
      title: "写报告",
      detailContentId: 0,
      todoItemId: item.id,
      startTime: 540,
      endTime: 660,
      allDay: false,
    });
  });

  it("任务描述和新建笔记从实际段落声明保存契约", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告", description: "大纲" });
    const note = TodoNoteLinkTable.createAndAttach(db, { todoId: item.id });
    for (const id of [
      must(item.descriptionContentId, "item.descriptionContentId"),
      note.contentId,
    ]) {
      const document = must(
        ContentTable.getContentById(db, id),
        "ContentTable.getContentById(db, id)"
      );
      const node = document.content[0] as unknown as { tauContract: string };
      expect(document.contracts?.[node.tauContract]).toMatchObject({
        owner: "tau.paragraph",
        type: "paragraph",
        dataVersion: 1,
      });
      expect(document.refCount).toBe(1);
    }
  });

  it("全天安排关联待办且不占时段，可重复安排并进入安排概况", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告", description: "大纲" });
    const input = { todoItemId: item.id, startDate: DAY, allDay: true } as const;
    const event = CalendarEventTable.createEventForTodo(db, input);
    const again = CalendarEventTable.createEventForTodo(db, input);
    expect(event).toMatchObject({
      calendarId,
      title: "写报告",
      detailContentId: 0,
      todoItemId: item.id,
      startDate: DAY,
      endDate: DAY,
      startTime: null,
      endTime: null,
      allDay: true,
    });
    expect(again.id).not.toBe(event.id);
    expect(
      TodoItemTable.listItems(db, { groupId }).find(todo => todo.id === item.id)
    ).toMatchObject({ isCompleted: false });
    expect(
      CalendarEventTable.getTodoSchedules(db, { todoItemIds: [item.id], now: NOW })[item.id]
    ).toMatchObject({ count: 2, next: { allDay: true, startTime: null, startDate: DAY } });
    CalendarEventTable.deleteEvent(db, event.id);
    expect(
      TodoItemTable.listItems(db, { groupId }).find(todo => todo.id === item.id)
    ).toMatchObject({ title: "写报告" });
    expect(
      CalendarEventTable.getTodoSchedules(db, { todoItemIds: [item.id], now: NOW })[item.id]
    ).toMatchObject({ count: 1, next: { id: again.id } });
  });

  it("全天安排没有可用用户日历或待办已删除时不创建事件", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    db.prepare("UPDATE calendar SET archived = 1 WHERE id = ?").run(calendarId);
    expect(() =>
      CalendarEventTable.createEventForTodo(db, {
        todoItemId: item.id,
        startDate: DAY,
        allDay: true,
      })
    ).toThrow("NO_USER_CALENDAR");
    expect(() =>
      CalendarEventTable.createEventForTodo(db, {
        todoItemId: -1,
        startDate: DAY,
        allDay: true,
      })
    ).toThrow("not found");
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM calendar_event WHERE todo_item_id = ?").get(item.id)
    ).toEqual({ count: 0 });
  });

  it("整行更新不清关联；没有可用用户日历时报错", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const event = schedule(item.id, 540, 660);
    expect(
      CalendarEventTable.updateEvent(db, { ...event, todoItemId: null, startTime: 600 })
    ).toMatchObject({ startTime: 600, todoItemId: item.id });

    db.prepare("UPDATE calendar SET archived = 1 WHERE id = ?").run(calendarId);
    expect(() => schedule(item.id, 540, 660)).toThrow("NO_USER_CALENDAR");
  });

  it("安排概况：next = 未结束的最早一条（含进行中），last = 已结束的最近一条", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const other = TodoItemTable.createItem(db, { groupId, title: "读书" });
    schedule(item.id, 8 * 60, 9 * 60);
    const past = schedule(item.id, 10 * 60, 11 * 60);
    const live = schedule(item.id, 11 * 60 + 30, 13 * 60);
    schedule(item.id, 15 * 60, 16 * 60);
    const result = CalendarEventTable.getTodoSchedules(db, {
      todoItemIds: [item.id, other.id],
      now: NOW,
    });
    expect(result[item.id]).toMatchObject({
      count: 4,
      next: { id: live.id },
      last: { id: past.id },
    });
    expect(result[other.id]).toBeUndefined();
  });

  it("改待办标题同步到安排", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const event = schedule(item.id, 540, 660);
    TodoItemTable.updateItem(db, { id: item.id, title: "写 Q4 报告" });
    expect(CalendarEventTable.getEventById(db, event.id).title).toBe("写 Q4 报告");
  });

  it("删除待办：未开始的安排删除，已开始 / 已结束的解除关联留作记录", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const minute = Math.floor((Date.now() - today.getTime()) / 60_000);
    const past = schedule(item.id, 540, 600, today.getTime() - 86_400_000);
    const started = schedule(item.id, Math.max(0, minute - 1), 1439, today.getTime());
    const future = schedule(item.id, 540, 600, today.getTime() + 86_400_000);
    TodoItemTable.deleteItem(db, item.id);
    expect(linkOf(past.id)).toEqual({ todo_item_id: null });
    expect(linkOf(started.id)).toEqual({ todo_item_id: null });
    expect(linkOf(future.id)).toBeUndefined();
  });

  it("级联删除同样处理安排", () => {
    const parent = TodoItemTable.createItem(db, { groupId, title: "项目" });
    const child = TodoItemTable.createItem(db, { groupId, parentId: parent.id, title: "子任务" });
    const future = schedule(child.id, 540, 600, DAY + 365 * 86_400_000);
    TodoItemTable.deleteItemCascade(db, { id: parent.id });
    expect(linkOf(future.id)).toBeUndefined();
  });

  it("孤儿清理解除悬空关联（旧客户端删除待办不处理这一列）", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const event = schedule(item.id, 540, 660);
    db.prepare("DELETE FROM todo_item WHERE id = ?").run(item.id);
    TodoCalendarSyncTable.cleanupOrphanedEvents(db);
    expect(CalendarEventTable.getEventById(db, event.id).todoItemId).toBeNull();
  });

  it("勾选来源包含安排（linked），完成态取待办", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const event = schedule(item.id, 540, 660);
    TodoItemTable.toggleCompleteCascade(db, { id: item.id, isCompleted: true });
    expect(TodoCalendarMappingTable.getEventSources(db, { calendarEventIds: [event.id] })).toEqual({
      [event.id]: {
        calendarEventId: event.id,
        todoItemId: item.id,
        syncType: "linked",
        recurrenceDate: null,
        recurrenceId: null,
        isCompleted: true,
      },
    });
  });

  it("快速添加写了时段：建普通待办并同时安排", () => {
    const { item, event } = TodoItemTable.createWithSchedule(db, {
      groupId,
      title: "读论文",
      schedule: { startDate: DAY, startTime: 600, endTime: 720 },
    });
    expect(item.type).toBe("normal");
    expect(event).toMatchObject({ todoItemId: item.id, title: "读论文", startTime: 600 });
  });

  /** 普通日程：带备注、提醒，按东京时区记录 9:00–10:00 */
  const plainEvent = () => {
    const contentId = ContentTable.createContent(db, {
      content: [{ type: "paragraph", children: [{ type: "formatted", text: "议程" }] }] as never,
    });
    const event = CalendarEventTable.createEvent(
      db,
      {
        calendarId,
        title: "周会",
        detailContentId: contentId,
        startDate: DAY,
        endDate: null,
        startTime: 540,
        endTime: 600,
        color: null,
        allDay: false,
      },
      { startTimeZone: "Asia/Tokyo", endTimeZone: "Asia/Tokyo" }
    );
    ItemReminderTable.replace(db, "event", event.id, [600_000, 3_600_000]);
    return { event, contentId };
  };
  const rawEvent = (id: number) =>
    db.prepare("SELECT * FROM calendar_event WHERE id = ?").get(id) as Record<string, unknown>;

  it("日程转为待办：备注移交给待办、保留原有提醒、时区记录清掉，墙上时间不变", () => {
    const { event, contentId } = plainEvent();
    const { item, event: converted } = TodoItemTable.convertEventToTodo(db, {
      eventId: event.id,
      groupId,
    });
    expect(item).toMatchObject({ title: "周会", type: "normal", descriptionContentId: contentId });
    expect(converted).toMatchObject({
      todoItemId: item.id,
      detailContentId: 0,
      startDate: event.startDate,
      startTime: event.startTime,
      endTime: event.endTime,
    });
    expect(rawEvent(event.id).start_time_zone).toBeNull();
    expect(ItemReminderTable.list(db, "event", event.id)).toEqual([600_000, 3_600_000]);
    // 正文只换了归属，引用计数不变
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it("撤销转为待办：日程原样还原，待办删除且正文不随待办删掉", () => {
    const { event, contentId } = plainEvent();
    const before = rawEvent(event.id);
    const { item, undo } = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
    TodoItemTable.undoConvertEventToTodo(db, undo);
    const after = rawEvent(event.id);
    for (const key of [
      "todo_item_id",
      "detail_content_id",
      "start_date",
      "end_date",
      "start_time",
      "end_time",
      "start_utc_ms",
      "end_utc_ms",
      "start_time_zone",
      "end_time_zone",
    ])
      expect(after[key]).toEqual(before[key]);
    expect(ItemReminderTable.list(db, "event", event.id)).toEqual([600_000, 3_600_000]);
    expect(db.prepare("SELECT 1 FROM todo_item WHERE id = ?").get(item.id)).toBeUndefined();
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it("已关联待办或在系统日历里的日程不能转；解除关联后待办保留、日程留下", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "写报告" });
    const linked = schedule(item.id, 540, 600);
    expect(() => TodoItemTable.convertEventToTodo(db, { eventId: linked.id, groupId })).toThrow(
      /ALREADY_TODO/
    );
    const deadline = TodoItemTable.createItem(db, {
      groupId,
      title: "交稿",
      type: "deadline",
      dueAt: DAY,
    });
    const mirror = must(
      TodoCalendarMappingTable.getMappingsByTodoId(db, { todoItemId: deadline.id })[0],
      "deadline mirror"
    );
    expect(() =>
      TodoItemTable.convertEventToTodo(db, { eventId: mirror.calendarEventId, groupId })
    ).toThrow();

    TodoItemTable.unlinkSchedule(db, { eventId: linked.id });
    expect(linkOf(linked.id)?.todo_item_id).toBeNull();
    expect(db.prepare("SELECT 1 FROM todo_item WHERE id = ?").get(item.id)).toBeTruthy();
  });

  it.each(["时间", "子任务", "描述", "额外安排"] as const)(
    "转换后修改%s时拒绝过期撤销并保留修改",
    change => {
      const { event } = plainEvent();
      const converted = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
      let childId: number | undefined;
      let extraId: number | undefined;
      if (change === "时间")
        CalendarEventTable.updateEvent(db, { ...converted.event, startTime: 660, endTime: 720 });
      if (change === "子任务")
        childId = TodoItemTable.createItem(db, {
          groupId,
          parentId: converted.item.id,
          title: "新增子任务",
        }).id;
      if (change === "描述")
        ContentTable.updateContent(db, Number(converted.item.descriptionContentId), {
          content: [{ type: "paragraph", children: [{ type: "formatted", text: "修改后的正文" }] }],
        });
      if (change === "额外安排") extraId = schedule(converted.item.id, 780, 840).id;
      expect(() =>
        executeDatabaseCommand(db, () => TodoItemTable.undoConvertEventToTodo(db, converted.undo))
      ).toThrow(/UNDO_STALE/);
      expect(TodoItemTable.getItemById(db, converted.item.id).title).toBe("周会");
      expect(CalendarEventTable.getEventById(db, event.id).todoItemId).toBe(converted.item.id);
      if (change === "时间")
        expect(CalendarEventTable.getEventById(db, event.id).startTime).toBe(660);
      if (childId != null)
        expect(TodoItemTable.getItemById(db, childId).parentId).toBe(converted.item.id);
      if (change === "描述")
        expect(
          JSON.stringify(TodoItemTable.getItemById(db, converted.item.id).descriptionContent)
        ).toContain("修改后的正文");
      if (extraId != null)
        expect(CalendarEventTable.getEventById(db, extraId).todoItemId).toBe(converted.item.id);
    }
  );

  it("撤销不接受渲染端伪造的正文和时区恢复字段", () => {
    const { event, contentId } = plainEvent();
    const other = plainEvent();
    const converted = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
    const forged = {
      ...converted.undo,
      restore: { detailContentId: other.contentId, startTimeZone: "invalid" },
    };
    expect(() =>
      Reflect.apply(TodoItemTable.undoConvertEventToTodo, TodoItemTable, [
        db,
        { eventId: event.id, todoItemId: converted.item.id, restore: forged.restore },
      ])
    ).toThrow(/UNDO_STALE/);
    const restored = TodoItemTable.undoConvertEventToTodo(db, forged);
    expect(restored.detailContentId).toBe(contentId);
    CalendarEventTable.deleteEvent(db, other.event.id);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
    expect(ContentTable.getContentById(db, other.contentId)?.refCount).toBe(0);
  });

  it("撤销凭据不能跨连接使用或重复重放", () => {
    const { event, contentId } = plainEvent();
    const { undo } = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
    const other = createTestDatabase();
    try {
      expect(() => TodoItemTable.undoConvertEventToTodo(other, undo)).toThrow(/UNDO_STALE/);
    } finally {
      other.close();
    }
    TodoItemTable.undoConvertEventToTodo(db, undo);
    expect(() => TodoItemTable.undoConvertEventToTodo(db, undo)).toThrow(/UNDO_STALE/);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it("撤销事务回滚后可用同一凭据重试，正文不丢失", () => {
    const { event, contentId } = plainEvent();
    const { item, undo } = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
    expect(() =>
      executeDatabaseCommand(db, () => {
        TodoItemTable.undoConvertEventToTodo(db, undo);
        throw new Error("后续写入失败");
      })
    ).toThrow("后续写入失败");
    expect(CalendarEventTable.getEventById(db, event.id).todoItemId).toBe(item.id);
    expect(TodoItemTable.getItemById(db, item.id).descriptionContentId).toBe(contentId);
    executeDatabaseCommand(db, () => TodoItemTable.undoConvertEventToTodo(db, undo));
    expect(CalendarEventTable.getEventById(db, event.id).detailContentId).toBe(contentId);
  });

  it("过期凭据被拒绝时保留日程、待办和正文", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      const { event, contentId } = plainEvent();
      const result = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
      vi.setSystemTime(NOW + 24 * 60 * 60_000);
      expect(() => TodoItemTable.undoConvertEventToTodo(db, result.undo)).toThrow(/UNDO_STALE/);
      expect(CalendarEventTable.getEventById(db, event.id).todoItemId).toBe(result.item.id);
      expect(TodoItemTable.getItemById(db, result.item.id).descriptionContentId).toBe(contentId);
      expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([true, false])("撤销已经开始的新建安排也删除事件，全天=%s", allDay => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      const schedule = allDay
        ? { startDate: DAY, allDay: true as const }
        : { startDate: DAY, startTime: 540, endTime: 600 };
      const created = executeDatabaseCommand(db, () =>
        TodoItemTable.createWithSchedule(db, {
          groupId,
          title: "撤销新建",
          description: "描述",
          schedule,
        })
      );
      executeDatabaseCommand(db, () => TodoItemTable.undoCreateWithSchedule(db, created.undo));
      expect(
        db.prepare("SELECT id FROM calendar_event WHERE id=?").get(created.event.id)
      ).toBeUndefined();
      expect(
        db.prepare("SELECT id FROM todo_item WHERE id=?").get(created.item.id)
      ).toBeUndefined();
      expect(
        ContentTable.getContentById(db, Number(created.item.descriptionContentId))?.refCount
      ).toBe(0);
      expect(() => TodoItemTable.undoCreateWithSchedule(db, created.undo)).toThrow(/UNDO_STALE/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("新建失败时回滚待办与描述，原事件转换失败也不丢备注", () => {
    const { event, contentId } = plainEvent();
    const before = TodoItemTable.listItems(db, { groupId }).length;
    expect(() =>
      executeDatabaseCommand(db, () =>
        TodoItemTable.createWithSchedule(db, {
          groupId,
          title: "无效",
          description: "临时描述",
          schedule: { startDate: DAY, startTime: 600, endTime: 540 },
        })
      )
    ).toThrow(/INVALID_SCHEDULE/);
    expect(TodoItemTable.listItems(db, { groupId })).toHaveLength(before);
    expect(() =>
      executeDatabaseCommand(db, () => {
        TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
        throw new Error("事务失败");
      })
    ).toThrow("事务失败");
    expect(CalendarEventTable.getEventById(db, event.id).detailContentId).toBe(contentId);
    expect(ItemReminderTable.list(db, "event", event.id)).toEqual([600_000, 3_600_000]);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it("主进程统一识别文档待办安排，拒绝转换且保留原关联", () => {
    const { event, contentId } = plainEvent();
    db.prepare("INSERT INTO doc_task_calendar_link VALUES (?,?,?,?,?,?,?)").run(
      event.id,
      contentId,
      ContentTable.getContentById(db, contentId)?.createTime,
      "task",
      null,
      null,
      NOW
    );
    expect(TodoItemTable.getEventConversionBlock(db, { eventId: event.id })).toBe("linked");
    expect(() => TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId })).toThrow(
      /EVENT_CONVERSION_BLOCKED/
    );
    expect(CalendarEventTable.getEventById(db, event.id).detailContentId).toBe(contentId);
  });

  it.each([false, true])("跨天日程不能转换，全天=%s", allDay => {
    const { event, contentId } = plainEvent();
    CalendarEventTable.updateEvent(db, {
      ...event,
      allDay,
      endDate: new Date(2026, 9, 6).getTime(),
      startTime: allDay ? null : 1380,
      endTime: allDay ? null : 60,
    });
    expect(TodoItemTable.getEventConversionBlock(db, { eventId: event.id })).toBe("crossDay");
    expect(() => TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId })).toThrow(
      /crossDay/
    );
    expect(CalendarEventTable.getEventById(db, event.id).detailContentId).toBe(contentId);
  });

  it("拒绝无法按墙上时间表达的逆序区间，不生成负时长安排", () => {
    const { event } = plainEvent();
    db.prepare(
      "UPDATE calendar_event SET start_time=105,end_time=75,start_utc_ms=NULL,end_utc_ms=NULL WHERE id=?"
    ).run(event.id);
    expect(TodoItemTable.getEventConversionBlock(db, { eventId: event.id })).toBe("invalidTime");
    expect(() => TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId })).toThrow(
      /invalidTime/
    );
  });

  it("已有安排不能通过编辑或通用创建入口绕过单日限制", () => {
    const item = TodoItemTable.createItem(db, { groupId, title: "安排" });
    const linked = schedule(item.id, 540, 600);
    const nextDay = new Date(2026, 9, 6).getTime();
    expect(() =>
      CalendarEventTable.updateEvent(db, {
        ...linked,
        todoItemId: null,
        endDate: nextDay,
        endTime: 60,
      })
    ).toThrow(/INVALID_SCHEDULE/);
    expect(CalendarEventTable.getEventById(db, linked.id)).toMatchObject({
      todoItemId: item.id,
      startTime: 540,
      endTime: 600,
      endDate: DAY,
    });
    expect(() =>
      CalendarEventTable.createEvent(db, {
        calendarId,
        title: "跨天",
        detailContentId: 0,
        startDate: DAY,
        endDate: nextDay,
        startTime: 1380,
        endTime: 60,
        allDay: false,
        color: null,
        todoItemId: item.id,
      })
    ).toThrow(/INVALID_SCHEDULE/);
  });

  it("撤销后旧抽屉快照不能清掉恢复的备注", () => {
    const { event, contentId } = plainEvent();
    const converted = TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId });
    TodoItemTable.undoConvertEventToTodo(db, converted.undo);
    expect(() =>
      CalendarEventTable.updateEvent(db, {
        ...converted.event,
        expectedTodoItemId: converted.item.id,
      })
    ).toThrow(/EVENT_CHANGED/);
    expect(CalendarEventTable.getEventById(db, event.id).detailContentId).toBe(contentId);
  });
  it("新建待办安排与初始提醒原子提交，保存成功后可立即撤销", () => {
    const input = {
      groupId,
      title: "带提醒的安排",
      schedule: { calendarId, startDate: DAY, allDay: true as const },
      eventReminders: [-32_400_000, 900_000],
    };
    const created = TodoItemTable.createWithSchedule(db, input);
    expect(ItemReminderTable.list(db, "event", created.event.id)).toEqual(input.eventReminders);
    TodoItemTable.undoCreateWithSchedule(db, created.undo);
    expect(db.prepare("SELECT id FROM todo_item WHERE id=?").get(created.item.id)).toBeUndefined();
    expect(ItemReminderTable.list(db, "event", created.event.id)).toEqual([]);
    db.exec(
      "CREATE TEMP TRIGGER reject_initial_reminder BEFORE INSERT ON item_reminder BEGIN SELECT RAISE(ABORT,'提醒写入失败'); END"
    );
    expect(() => TodoItemTable.createWithSchedule(db, input)).toThrow("提醒写入失败");
    expect(TodoItemTable.listItems(db, { groupId })).toEqual([]);
    expect(db.prepare("SELECT id FROM calendar_event WHERE calendar_id=?").all(calendarId)).toEqual(
      []
    );
  });
});
