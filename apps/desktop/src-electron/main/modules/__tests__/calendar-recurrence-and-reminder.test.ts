import Database from "better-sqlite3";
import type { Descendant } from "slate";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron");
vi.mock("../video-note-index-queue");

import INDEX_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/index.sql?raw";
import databaseModule from "../database";
import * as windows from "../../windows";
import { reindexDocTasks } from "../doc-tasks/indexer";
import { promoteDocTask } from "../doc-tasks/settings";
import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import TASK_ASSISTANT_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main/51_task_assistant.sql?raw";
import CalendarTable from "../tables/calendar";
import CalendarEventTable from "../tables/calendar-event";
import CalendarEventNoteLinkTable from "../tables/calendar-event-note-link";
import ContentTable from "../tables/content";
import ItemReminderTable from "../tables/item-reminder";
import TodoGroupTable from "../tables/todo-group";
import TodoItemTable from "../tables/todo-item";
import TodoRecurrenceTable from "../tables/todo-recurrence";
import TodoNoteLinkTable from "../tables/todo-note-link";
import TodoCalendarSyncTable from "../tables/todo-calendar-sync";
import todoReminderModule, {
  eventReminders,
  pruneStaleDeliveries,
  shouldDeliverReminder,
  upsertReminderDelivery,
} from "../todo-reminder";
import type { CalendarEventRecurrence } from "@/types/calendar";
import { must } from "../../test-support";

function createTestDatabase() {
  const db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  TodoGroupTable.ensureSystemGroups(db);
  (TodoCalendarSyncTable as unknown as { cachedCalendars: unknown }).cachedCalendars = null;
  TodoCalendarSyncTable.ensureTodoCalendars(db);
  return db;
}

const day = (m: number, d: number) => new Date(2026, m - 1, d, 0, 0, 0, 0).getTime();
const at = (m: number, d: number, h = 0, mi = 0) => new Date(2026, m - 1, d, h, mi, 0, 0).getTime();

describe("P1 核心契约：重复日程状态机、提醒持久化与批量撤回", () => {
  let db: Database.Database;
  let calendarId: number;
  let groupId: number;

  beforeEach(() => {
    db = createTestDatabase();
    const cal = must(
      CalendarTable.createCalendar(db, {
        title: "研发日历",
        color: "blue",
        descriptionContentId: 0,
        archived: false,
        pinned: false,
        visible: true,
        orderIndex: 1,
      }),
      "createCalendar"
    );
    calendarId = cal.id;
    groupId = must(
      TodoGroupTable.createGroup(db, { title: "产品规划", color: "blue" }),
      "createGroup"
    ).id;
  });

  afterEach(() => {
    todoReminderModule.destroy();
    vi.restoreAllMocks();
    vi.useRealTimers();
    db.close();
  });

  function series(
    rule: CalendarEventRecurrence = { type: "daily", interval: 1 },
    detailContentId = 0
  ) {
    return CalendarEventTable.createEvent(db, {
      calendarId,
      title: "系列",
      detailContentId,
      startDate: day(6, 1),
      endDate: null,
      startTime: null,
      endTime: null,
      allDay: true,
      color: null,
      recurrence: rule,
    });
  }

  it("快录的周期待办和规则在同一事务提交，规则失败时不留下待办", () => {
    const payload = {
      groupId,
      title: "每周评审",
      recurrence: {
        type: "weekly" as const,
        interval: 1,
        weekdays: [1, 3],
        excludeHolidays: false,
        startDate: day(6, 1),
      },
    };
    const item = TodoItemTable.createWithRecurrence(db, payload);
    expect(item.type).toBe("recurring");
    expect(
      TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: item.id })?.weekdays
    ).toEqual([1, 3]);
    db.exec(
      "CREATE TEMP TRIGGER reject_recurrence BEFORE INSERT ON todo_recurrence BEGIN SELECT RAISE(ABORT,'规则写入失败'); END"
    );
    expect(() =>
      TodoItemTable.createWithRecurrence(db, { ...payload, title: "不应留下的待办" })
    ).toThrow("规则写入失败");
    expect(db.prepare("SELECT title FROM todo_item ORDER BY id").all()).toEqual([
      { title: "每周评审" },
    ]);
    expect(
      TodoRecurrenceTable.getRecurrenceByItemId(db, { todoItemId: item.id })?.weekdays
    ).toEqual([1, 3]);
  });

  it("重复日程展开与三作用域（仅此一次 / 此日程及后续 / 全部）保持数据完整", async () => {
    const master = CalendarEventTable.createEvent(db, {
      calendarId,
      title: "研发早会",
      detailContentId: 0,
      startDate: day(6, 1), // 周一
      endDate: null,
      startTime: 9 * 60 + 30,
      endTime: 10 * 60 + 15,
      color: null,
      allDay: false,
      recurrence: {
        type: "daily",
        interval: 1,
      },
    });

    // 1. 展开 6/1 ~ 6/5 应产出 5 个实例
    const expanded = await CalendarEventTable.getEventsByDateRange(db, day(6, 1), day(6, 5), [
      calendarId,
    ]);
    expect(expanded.map(e => e.startDate)).toEqual([
      day(6, 1),
      day(6, 2),
      day(6, 3),
      day(6, 4),
      day(6, 5),
    ]);
    expect(expanded.every(e => e.recurringMasterId === master.id)).toBe(true);

    // 2. 作用域 "this"：修改 6/3 的标题，生成独立 override，其余实例不受影响
    CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 3),
      scope: "this",
      event: {
        calendarId,
        title: "研发早会（特辑）",
        detailContentId: master.detailContentId,
        startDate: day(6, 3),
        endDate: null,
        startTime: 10 * 60,
        endTime: 10 * 60 + 45,
        color: null,
        allDay: false,
      },
    });
    const afterThis = await CalendarEventTable.getEventsByDateRange(db, day(6, 1), day(6, 5), [
      calendarId,
    ]);
    expect(afterThis).toHaveLength(5);
    const june3 = must(
      afterThis.find(e => e.startDate === day(6, 3)),
      "june3 override"
    );
    expect(june3.title).toBe("研发早会（特辑）");
    expect(june3.isRecurringOverride).toBe(true);
    expect(june3.startTime).toBe(10 * 60);

    // 3. 作用域 "following"：从 6/4 起改名并截断旧规则到 6/3
    CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 4),
      scope: "following",
      event: {
        calendarId,
        title: "新版早会",
        detailContentId: master.detailContentId,
        startDate: day(6, 4),
        endDate: null,
        startTime: 9 * 60 + 30,
        endTime: 10 * 60 + 15,
        color: null,
        allDay: false,
      },
      recurrence: { type: "daily", interval: 1 },
    });
    const afterFollowing = await CalendarEventTable.getEventsByDateRange(db, day(6, 1), day(6, 5), [
      calendarId,
    ]);
    const sortedFollowing = [...afterFollowing].sort((a, b) => a.startDate - b.startDate);
    expect(sortedFollowing.map(e => [e.startDate, e.title])).toEqual([
      [day(6, 1), "研发早会"],
      [day(6, 2), "研发早会"],
      [day(6, 3), "研发早会（特辑）"],
      [day(6, 4), "新版早会"],
      [day(6, 5), "新版早会"],
    ]);

    // 4. 作用域 "all" 删除旧主日程：6/1、6/2 及 6/3 的 override 一并删除，6/4 拆分后的新系列保留
    CalendarEventTable.deleteRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 1),
      scope: "all",
    });
    const afterDeleteOld = await CalendarEventTable.getEventsByDateRange(db, day(6, 1), day(6, 5), [
      calendarId,
    ]);
    const sortedAfterDelete = [...afterDeleteOld].sort((a, b) => a.startDate - b.startDate);
    expect(sortedAfterDelete.map(e => [e.startDate, e.title])).toEqual([
      [day(6, 4), "新版早会"],
      [day(6, 5), "新版早会"],
    ]);
  });

  it("重复日程提醒按窗口展开并剔除已删除例外，且 reminder_delivery 支撑推迟唤醒与去重", () => {
    const master = CalendarEventTable.createEvent(db, {
      calendarId,
      title: "站会提醒测试",
      detailContentId: 0,
      startDate: day(6, 1),
      endDate: null,
      startTime: 10 * 60,
      endTime: 10 * 60 + 30,
      color: null,
      allDay: false,
      recurrence: { type: "daily", interval: 1 },
    });
    ItemReminderTable.replace(db, "event", master.id, [15 * 60 * 1000]);

    // 删除 6/2 实例
    CalendarEventTable.deleteRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 2),
      scope: "this",
    });

    // 6/1 09:45 触发提醒，6/2 09:45 不触发，6/3 09:45 触发
    const june1Hit = eventReminders(db, at(6, 1, 9, 44), at(6, 1, 9, 46));
    expect(june1Hit).toHaveLength(1);
    expect(june1Hit[0].recurrenceDate).toBe(day(6, 1));

    const june2Hit = eventReminders(db, at(6, 2, 9, 44), at(6, 2, 9, 46));
    expect(june2Hit).toHaveLength(0);

    const june3Hit = eventReminders(db, at(6, 3, 9, 44), at(6, 3, 9, 46));
    expect(june3Hit).toHaveLength(1);
    expect(june3Hit[0].recurrenceDate).toBe(day(6, 3));

    // 提醒持久化去重与推迟状态机
    const key = `event-${master.id}-${day(6, 1)}`;
    const t0 = at(6, 1, 9, 45);
    expect(shouldDeliverReminder(db, key, t0)).toBe(true);

    upsertReminderDelivery(db, {
      reminderKey: key,
      ownerType: "event",
      ownerId: master.id,
      occurrenceDate: day(6, 1),
      status: "delivered",
      now: t0,
    });
    expect(shouldDeliverReminder(db, key, t0 + 60_000)).toBe(false);

    // 推迟 10 分钟：到期前静默，到期后重新唤醒
    const snoozeUntil = t0 + 10 * 60_000;
    upsertReminderDelivery(db, {
      reminderKey: key,
      ownerType: "event",
      ownerId: master.id,
      occurrenceDate: day(6, 1),
      status: "snoozed",
      snoozeUntil,
      now: t0,
    });
    expect(shouldDeliverReminder(db, key, snoozeUntil - 1)).toBe(false);
    expect(shouldDeliverReminder(db, key, snoozeUntil)).toBe(true);

    // 超过 7 天的已送达记录被清理，snoozed 保留
    const oldDeliveredKey = "todo-999";
    upsertReminderDelivery(db, {
      reminderKey: oldDeliveredKey,
      ownerType: "todo",
      ownerId: 999,
      status: "delivered",
      now: t0 - 8 * 24 * 60 * 60 * 1000,
    });
    pruneStaleDeliveries(db, t0);
    const remaining = db
      .prepare(`SELECT reminder_key FROM reminder_delivery ORDER BY reminder_key`)
      .all() as Array<{ reminder_key: string }>;
    expect(remaining.map(r => r.reminder_key)).toEqual([key]);
  });

  it("系统收集箱置于分组首位、截止时间自动推导 deadline 类型，批量顺延支持原子撤回", () => {
    const groups = TodoGroupTable.listGroups(db);
    expect(groups[0]?.isSystem).toBe(true);
    expect(groups[0]?.systemType).toBe("inbox");

    // 创建普通任务带 dueAt -> 自动推导为 deadline；清空 dueAt -> 自动回退 normal
    const item = TodoItemTable.createItem(db, {
      groupId,
      title: "梳理发版清单",
      dueAt: at(6, 1, 14, 30),
    });
    expect(item.type).toBe("deadline");

    const cleared = must(TodoItemTable.updateItem(db, { id: item.id, dueAt: null }), "clear dueAt");
    expect(cleared.type).toBe("normal");

    // 设回时间后做批量顺延并保留 14:30 时分，再通过 restoreSnapshot 原子撤回
    TodoItemTable.updateItem(db, { id: item.id, dueAt: at(6, 1, 14, 30) });
    const res = TodoItemTable.batchUpdate(db, {
      action: "reschedule",
      ids: [item.id],
      dueAt: day(6, 5),
      preserveTime: true,
    });
    expect(res.updatedIds).toEqual([item.id]);
    const shifted = must(TodoItemTable.getItemById(db, item.id), "shifted");
    expect(shifted.dueAt).toBe(at(6, 5, 14, 30));

    TodoItemTable.batchUpdate(db, {
      action: "restoreSnapshot",
      snapshot: res.undoSnapshot,
    });
    const restored = must(TodoItemTable.getItemById(db, item.id), "restored");
    expect(restored.dueAt).toBe(at(6, 1, 14, 30));
  });

  it("日程关联材料支持增删列表，删除日程时同步清理关联记录", () => {
    const ev = CalendarEventTable.createEvent(db, {
      calendarId,
      title: "季度复盘会",
      detailContentId: 0,
      startDate: day(6, 10),
      endDate: null,
      startTime: null,
      endTime: null,
      color: null,
      allDay: true,
    });
    const contentId = ContentTable.createContent(db, {
      content: [{ type: "paragraph", children: [{ type: "formatted", text: "复盘纪要" }] }],
    });
    const linked = CalendarEventNoteLinkTable.attachExisting(db, {
      eventId: ev.id,
      contentId,
      type: "article",
      title: "Q2 复盘纪要",
    });
    expect(linked.contentId).toBe(contentId);
    expect(CalendarEventNoteLinkTable.list(db, { eventId: ev.id })).toHaveLength(1);

    CalendarEventTable.deleteEvent(db, ev.id);
    expect(CalendarEventNoteLinkTable.list(db, { eventId: ev.id })).toHaveLength(0);
  });
  it("仅此编辑隔离正文与引用，删除例外后原实例仍保持删除", async () => {
    const contentId = ContentTable.createContent(db, {
      content: [{ type: "paragraph", children: [{ type: "formatted", text: "原备注" }] }],
    });
    const master = series(undefined, contentId);
    const detached = CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 2),
      scope: "this",
      expectedUpdateTime: master.updateTime,
      event: {
        ...master,
        startDate: day(6, 2),
        detailContent: [{ type: "paragraph", children: [{ type: "formatted", text: "单次备注" }] }],
      },
    });
    expect(detached.detailContentId).not.toBe(contentId);
    expect(ContentTable.getContentById(db, contentId)?.content).toEqual([
      { type: "paragraph", children: [{ type: "formatted", text: "原备注" }] },
    ]);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
    expect(ContentTable.getContentById(db, detached.detailContentId)?.refCount).toBe(1);
    CalendarEventTable.deleteEvent(db, detached.id);
    expect(
      await CalendarEventTable.getEventsByDateRange(db, day(6, 2), day(6, 2), [calendarId])
    ).toEqual([]);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it.each(["this", "all"] as const)("%s 的陈旧提交被拒绝且不留下重复事件", async scope => {
    const master = series();
    const payload = {
      masterId: master.id,
      occurrenceDate: day(6, 2),
      scope,
      expectedUpdateTime: master.updateTime,
      event: { ...master, startDate: day(6, 2) },
    };
    CalendarEventTable.updateRecurringEvent(db, payload);
    expect(() => CalendarEventTable.updateRecurringEvent(db, payload)).toThrow(
      "CALENDAR_EVENT_REVISION_CONFLICT"
    );
    const events = await CalendarEventTable.getEventsByDateRange(db, day(6, 2), day(6, 2), [
      calendarId,
    ]);
    expect(events.map(event => event.title)).toEqual(["系列"]);
  });

  it("另一端创建的共享正文在编辑时分离，保留其他日程正文、引用和新节点契约", async () => {
    const original: Descendant[] = [
      { type: "paragraph", children: [{ type: "formatted", text: "共享备注" }] },
    ];
    const contentId = ContentTable.createContent(db, { content: original });
    const master = series(undefined, contentId);
    ContentTable.retain(db, contentId);
    const detached = CalendarEventTable.createEvent(db, {
      ...master,
      startDate: day(6, 2),
      recurrence: undefined,
    });
    const contract = await prepareContentContract("test.calendar", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    });
    const paragraph: Descendant & { tauContract: string } = {
      type: "paragraph",
      tauContract: contract.id,
      children: [{ type: "formatted", text: "仅此备注" }],
    };
    const edited = CalendarEventTable.updateEvent(db, {
      ...detached,
      detailContentPatch: [paragraph],
      contracts: { [contract.id]: contract.contract },
    });
    expect(edited.detailContentId).not.toBe(contentId);
    expect(ContentTable.getContentById(db, contentId)?.content).toEqual(original);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
    expect(ContentTable.getContentById(db, edited.detailContentId)?.refCount).toBe(1);
    expect(ContentTable.getContentById(db, edited.detailContentId)?.contracts).toEqual({
      [contract.id]: contract.contract,
    });
  });

  it("已有 P1 库补建文档回执并替换旧清理触发器，保留存量日程", async () => {
    const master = series();
    const detached = CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 2),
      scope: "this",
      event: { ...master, startDate: day(6, 2) },
    });
    db.exec(`
      DROP TABLE document_reminder_delivery;
      DROP TRIGGER trg_calendar_event_recurrence_cleanup;
      CREATE TRIGGER trg_calendar_event_recurrence_cleanup AFTER DELETE ON calendar_event
      BEGIN
        DELETE FROM calendar_event_exception
          WHERE event_id=OLD.id OR override_event_id=OLD.id;
      END;
    `);
    db.exec(TASK_ASSISTANT_SCHEMA_SQL);
    db.exec(TASK_ASSISTANT_SCHEMA_SQL);
    expect(CalendarEventTable.getEventById(db, master.id).recurrence?.type).toBe("daily");
    upsertReminderDelivery(db, {
      reminderKey: "document:existing:task",
      ownerType: "document",
      ownerId: 3,
      status: "delivered",
    });
    expect(shouldDeliverReminder(db, "document:existing:task", Date.now())).toBe(false);
    CalendarEventTable.deleteEvent(db, detached.id);
    expect(
      await CalendarEventTable.getEventsByDateRange(db, day(6, 2), day(6, 2), [calendarId])
    ).toEqual([]);
  });

  it("后续拆分保留剩余次数、材料与提醒，删除旧系列不释放新系列材料", async () => {
    const master = series({ type: "daily", interval: 1, maxOccurrences: 5 });
    const contentId = ContentTable.createContent(db, { content: [] });
    CalendarEventNoteLinkTable.attachExisting(db, { eventId: master.id, contentId });
    ItemReminderTable.replace(db, "event", master.id, [0, 900_000]);
    const next = CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 3),
      scope: "following",
      event: { ...master, startDate: day(6, 3) },
      recurrence: master.recurrence,
    });
    const events = await CalendarEventTable.getEventsByDateRange(db, day(6, 1), day(6, 10), [
      calendarId,
    ]);
    expect(events.map(event => event.startDate)).toEqual([
      day(6, 1),
      day(6, 2),
      day(6, 3),
      day(6, 4),
      day(6, 5),
    ]);
    expect(
      CalendarEventNoteLinkTable.list(db, { eventId: next.id }).map(link => link.contentId)
    ).toEqual([contentId]);
    expect(ItemReminderTable.list(db, "event", next.id)).toEqual([0, 900_000]);
    CalendarEventTable.deleteRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 1),
      scope: "all",
    });
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(2);
  });

  it("跨组移动撤销恢复子树父级、排序和提醒", () => {
    const target = must(TodoGroupTable.createGroup(db, { title: "另一项目" }), "create target");
    const parent = TodoItemTable.createItem(db, { groupId, title: "父任务" });
    const child = TodoItemTable.createItem(db, {
      groupId,
      parentId: parent.id,
      title: "子任务",
      dueAt: at(6, 1, 14),
      remindBefore: 0,
    });
    ItemReminderTable.setTodoReminders(db, child.id, [0, 60_000]);
    const result = TodoItemTable.batchUpdate(db, {
      action: "moveGroup",
      ids: [child.id],
      groupId: target.id,
    });
    TodoItemTable.batchUpdate(db, { action: "restoreSnapshot", snapshot: result.undoSnapshot });
    const restored = must(TodoItemTable.getItemById(db, child.id), "restored child");
    expect({
      parentId: restored.parentId,
      groupId: restored.groupId,
      sortIndex: restored.sortIndex,
    }).toEqual({ parentId: parent.id, groupId, sortIndex: child.sortIndex });
    expect(ItemReminderTable.getTodoReminders(db, child.id)).toEqual([0, 60_000]);
  });

  it("跨日重复实例跨夏令时仍保持日历日期与查询交集", async () => {
    CalendarEventTable.createEvent(db, {
      calendarId,
      title: "跨日",
      detailContentId: 0,
      startDate: day(3, 1),
      endDate: day(3, 3),
      startTime: null,
      endTime: null,
      allDay: true,
      color: null,
      recurrence: { type: "daily", interval: 1 },
    });
    const events = await CalendarEventTable.getEventsByDateRange(db, day(3, 9), day(3, 9), [
      calendarId,
    ]);
    expect(events.map(event => [event.startDate, event.endDate])).toEqual([
      [day(3, 7), day(3, 9)],
      [day(3, 8), day(3, 10)],
      [day(3, 9), day(3, 11)],
    ]);
  });

  it("文档待办回执跨轮询去重，推迟到点可重新投递", () => {
    const key = "document:17:1:task::1780000000000";
    upsertReminderDelivery(db, {
      reminderKey: key,
      ownerType: "document",
      ownerId: 17,
      status: "delivered",
      now: 1000,
    });
    expect(shouldDeliverReminder(db, key, 2000)).toBe(false);
    upsertReminderDelivery(db, {
      reminderKey: key,
      ownerType: "document",
      ownerId: 17,
      status: "snoozed",
      snoozeUntil: 3000,
      now: 2000,
    });
    expect(shouldDeliverReminder(db, key, 2999)).toBe(false);
    expect(shouldDeliverReminder(db, key, 3000)).toBe(true);
  });

  it("文档提醒经过重启仍去重，推迟动作通过真实轮询到点重发", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(6, 1, 10));
    const index = new Database(":memory:");
    index.exec(INDEX_SCHEMA_SQL);
    const contentId = ContentTable.createContent(db, {
      content: [
        {
          type: "check-list",
          children: [
            {
              type: "check-list-item",
              taskId: "doc-reminder",
              checked: false,
              taskReminder: { version: 1, at: new Date(at(6, 1, 9, 59)).toISOString() },
              children: [
                { type: "paragraph", children: [{ type: "formatted", text: "文档提醒" }] },
              ],
            },
          ],
        },
      ],
    });
    db.prepare("INSERT INTO cards(create_time,update_time,tags,content_id) VALUES(1,1,'[]',?)").run(
      contentId
    );
    reindexDocTasks(db, index, [contentId]);
    vi.spyOn(databaseModule, "getCurrentDatabase").mockReturnValue(db);
    vi.spyOn(databaseModule, "getCurrentDatabaseName").mockReturnValue("review");
    vi.spyOn(databaseModule, "getIndexDatabase").mockReturnValue(index);
    vi.spyOn(databaseModule, "onDatabaseChange").mockReturnValue(vi.fn());
    const send = vi.spyOn(windows, "routeNotification").mockReturnValue("system");
    try {
      await todoReminderModule.init();
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(send).toHaveBeenCalledTimes(1);
      const [payload, origin] = send.mock.calls[0];
      const actionIndex = payload.actions?.find(action => action.menu)?.menu?.[0].actionIndex;
      if (origin.kind !== "main" || actionIndex === undefined || !origin.handlers?.[actionIndex])
        throw new Error("推迟动作未接入");
      await origin.handlers[actionIndex]();
      todoReminderModule.destroy();
      await todoReminderModule.init();
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      todoReminderModule.destroy();
      index.close();
    }
  });

  it("被删除的重复实例在推迟到期后不再通知", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(6, 1, 10));
    const master = series();
    ItemReminderTable.replace(db, "event", master.id, [0]);
    vi.spyOn(databaseModule, "getCurrentDatabase").mockReturnValue(db);
    vi.spyOn(databaseModule, "getCurrentDatabaseName").mockReturnValue("review");
    vi.spyOn(databaseModule, "getIndexDatabase").mockReturnValue(undefined);
    vi.spyOn(databaseModule, "onDatabaseChange").mockReturnValue(vi.fn());
    const send = vi.spyOn(windows, "routeNotification").mockReturnValue("system");
    await todoReminderModule.init();
    const [payload, origin] = send.mock.calls[0];
    const actionIndex = payload.actions?.find(action => action.menu)?.menu?.[0].actionIndex;
    if (origin.kind !== "main" || actionIndex === undefined || !origin.handlers?.[actionIndex])
      throw new Error("推迟动作未接入");
    await origin.handlers[actionIndex]();
    CalendarEventTable.deleteRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 1),
      scope: "this",
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT status FROM reminder_delivery").all()).toEqual([
      { status: "dismissed" },
    ]);
  });

  it("虚拟详情与列表的实例一致，删除例外后详情拒绝访问", async () => {
    const detailContentId = ContentTable.createContent(db, { content: [] });
    const master = series(undefined, detailContentId);
    const [instance] = await CalendarEventTable.getEventsByDateRange(db, day(6, 3), day(6, 3), [
      calendarId,
    ]);
    expect(instance.id).toBeLessThan(0);
    expect(() => CalendarEventTable.deleteEvent(db, instance.id)).toThrow(
      "CALENDAR_RECURRENCE_SCOPE_REQUIRED"
    );
    expect(ContentTable.getContentById(db, detailContentId)?.refCount).toBe(1);
    expect(CalendarEventTable.getEventById(db, instance.id)).toMatchObject({
      startDate: day(6, 3),
      recurringMasterId: master.id,
      occurrenceDate: day(6, 3),
    });
    CalendarEventTable.deleteRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 3),
      scope: "this",
    });
    expect(() => CalendarEventTable.getEventById(db, instance.id)).toThrow();
  });

  it.each(["all", "following"] as const)("%s 日期拖动同步移动每周选择器并保留次数", async scope => {
    const master = series({ type: "weekly", interval: 1, weekdays: [1], maxOccurrences: 3 });
    CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 8),
      scope,
      event: { ...master, startDate: day(6, 9) },
      recurrence: master.recurrence,
    });
    const events = await CalendarEventTable.getEventsByDateRange(db, day(6, 1), day(6, 30), [
      calendarId,
    ]);
    expect(events.map(e => e.startDate).sort((a, b) => a - b)).toEqual(
      scope === "all" ? [day(6, 2), day(6, 9), day(6, 16)] : [day(6, 1), day(6, 9), day(6, 16)]
    );
  });

  it("跨时区投影后重复提醒与列表的开始时刻一致", async () => {
    const master = CalendarEventTable.createEvent(db, {
      calendarId,
      title: "东京上午",
      detailContentId: 0,
      startDate: day(6, 1),
      endDate: null,
      startTime: 540,
      endTime: 600,
      color: null,
      allDay: false,
      recurrence: { type: "daily", interval: 1 },
    });
    // 模拟另一时区写入：存储钟表字段与本机投影不同。
    db.prepare(
      "UPDATE calendar_event SET start_utc_ms=?,end_utc_ms=?,start_time_zone='Asia/Tokyo' WHERE id=?"
    ).run(at(6, 1, 20), at(6, 1, 21), master.id);
    ItemReminderTable.replace(db, "event", master.id, [0]);
    const [event] = await CalendarEventTable.getEventsByDateRange(db, day(6, 2), day(6, 2), [
      calendarId,
    ]);
    expect(event.startTime).toBe(1200);
    expect(eventReminders(db, at(6, 2, 19, 59), at(6, 2, 20, 1)).map(r => r.dueAt)).toEqual([
      at(6, 2, 20),
    ]);
    expect(eventReminders(db, at(6, 2, 8, 59), at(6, 2, 9, 1))).toEqual([]);
  });

  it("删除整个日历释放每条材料引用并清除例外", () => {
    const master = series();
    const contentId = ContentTable.createContent(db, { content: [] });
    db.prepare(
      "INSERT INTO collaboration_bindings(content_id,content_created_at,server_url,document_id) VALUES(?,1,'https://example.invalid','shared-note')"
    ).run(contentId);
    CalendarEventNoteLinkTable.attachExisting(db, { eventId: master.id, contentId });
    const detached = CalendarEventTable.updateRecurringEvent(db, {
      masterId: master.id,
      occurrenceDate: day(6, 2),
      scope: "this",
      event: { ...master, startDate: day(6, 2) },
    });
    expect(CalendarEventNoteLinkTable.list(db, { eventId: detached.id })).toHaveLength(1);
    CalendarTable.deleteCalendar(db, calendarId);
    expect(db.prepare("SELECT * FROM calendar_event_note_link").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM calendar_event_exception").all()).toEqual([]);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it("材料关联拒绝已删除的日程和不存在的内容，不留下记录或多余引用", () => {
    const event = series();
    const contentId = ContentTable.createContent(db, { content: [] });
    expect(() =>
      CalendarEventNoteLinkTable.attachExisting(db, { eventId: event.id, contentId: 999999 })
    ).toThrow("CONTENT_NOT_FOUND");
    CalendarEventTable.deleteEvent(db, event.id);
    expect(() =>
      CalendarEventNoteLinkTable.attachExisting(db, { eventId: event.id, contentId })
    ).toThrow("CALENDAR_EVENT_NOT_FOUND");
    expect(db.prepare("SELECT * FROM calendar_event_note_link").all()).toEqual([]);
    expect(() => TodoNoteLinkTable.attachExisting(db, { todoId: 999999, contentId })).toThrow(
      "NOTE_LINK_OWNER_UNAVAILABLE"
    );
    const todo = TodoItemTable.createItem(db, { groupId, title: "材料任务" });
    expect(() =>
      TodoNoteLinkTable.attachExisting(db, { todoId: todo.id, contentId: 999999 })
    ).toThrow("CONTENT_NOT_FOUND");
    expect(db.prepare("SELECT * FROM todo_note_link").all()).toEqual([]);
    expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
  });

  it("文档待办可以默认提升到收件箱", () => {
    const index = new Database(":memory:");
    index.exec(INDEX_SCHEMA_SQL);
    try {
      const contentId = ContentTable.createContent(db, {
        content: [
          {
            type: "check-list",
            children: [
              {
                type: "check-list-item",
                taskId: "inbox-task",
                checked: false,
                children: [
                  { type: "paragraph", children: [{ type: "formatted", text: "收集一件事" }] },
                ],
              },
            ],
          },
        ],
      });
      db.prepare(
        "INSERT INTO cards(create_time,update_time,tags,content_id) VALUES(1,1,'[]',?)"
      ).run(contentId);
      const inbox = must(TodoGroupTable.getInboxGroup(db), "inbox");
      const result = promoteDocTask(db, index, contentId, "inbox-task", inbox.id);
      if (!result.ok) throw new Error(result.reason);
      expect(TodoItemTable.getItemById(db, result.todoId)?.groupId).toBe(inbox.id);
    } finally {
      index.close();
    }
  });
});
