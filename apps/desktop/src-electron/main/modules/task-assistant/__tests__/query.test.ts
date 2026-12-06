import Database from "better-sqlite3";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../video-note-index-queue");
import MAIN_SCHEMA_SQL from "../../../../../../../packages/db-schema/schema/main.sql?raw";
import INDEX_SCHEMA_SQL from "../../../../../../../packages/db-schema/schema/index.sql?raw";
import TodoGroupTable from "../../tables/todo-group";
import TodoCalendarSyncTable from "../../tables/todo-calendar-sync";
import { reindexDocTasks } from "../../doc-tasks/indexer";
import { TaskAssistantEngine } from "../engine";
import CalendarTable from "../../tables/calendar";
import CalendarEventTable from "../../tables/calendar-event";
import { requireCalendar } from "../directory-access";
import { readDirectory, queryDirectories } from "../catalog";
import { queryTasks, queryEvents } from "../query";
import { must } from "../../../test-support";
describe("统一只读查询", () => {
  let db: Database.Database, index: Database.Database, engine: TaskAssistantEngine, groupId: number;
  beforeEach(() => {
    db = new Database(":memory:");
    db.exec(MAIN_SCHEMA_SQL);
    index = new Database(":memory:");
    index.exec(INDEX_SCHEMA_SQL);
    TodoGroupTable.ensureSystemGroups(db);
    TodoCalendarSyncTable.ensureTodoCalendars(db);
    groupId = must(
      TodoGroupTable.createGroup(db, { title: "工作" }),
      "TodoGroupTable.createGroup(db, { title: '工作' })"
    ).id;
    engine = new TaskAssistantEngine(db);
  });
  afterEach(() => {
    db.close();
    index.close();
  });
  it("小页跨来源稳定分页，不漏已完成正文待办", () => {
    for (let i = 0; i < 3; i++)
      engine.execute("create_todo", { requestId: `t${i}`, title: `任务${i}`, groupId }, "b");
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,ref_count) VALUES(1,100,100,?,1)"
    ).run(
      JSON.stringify([
        {
          type: "check-list",
          children: [
            {
              type: "check-list-item",
              taskId: "d",
              checked: true,
              children: [{ type: "paragraph", children: [{ text: "正文待办" }] }],
            },
          ],
        },
      ])
    );
    db.prepare(
      "INSERT INTO articles(title,content_id,create_time,update_time) VALUES('文档',1,100,100)"
    ).run();
    reindexDocTasks(db, index, [1]);
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const result = queryTasks(db, index, "test", { pageSize: 1, ...(cursor ? { cursor } : {}) });
      found.push(...result.items.map(item => item.title));
      cursor = result.nextCursor ?? undefined;
    } while (cursor);
    expect(found.sort()).toEqual(["任务0", "任务1", "任务2", "正文待办"]);
    expect(
      queryTasks(db, index, "test", { completed: true }).items.map(item => item.title)
    ).toEqual(["正文待办"]);
  });
  it("日程查询动态投影周期实例，不增加物化事件", async () => {
    engine.execute(
      "create_todo",
      {
        requestId: "r",
        title: "每天",
        groupId,
        recurrence: { type: "daily", interval: 1, startDate: "2026-10-01" },
      },
      "b"
    );
    const before = db.prepare("SELECT count(*) n FROM calendar_event").get();
    const result = await queryEvents(db, "test", { start: "2026-10-10", end: "2026-10-12" }, index);
    expect(result.items).toHaveLength(3);
    expect(result.items.every(item => !item.writable && !!item.occurrence)).toBe(true);
    expect(db.prepare("SELECT count(*) n FROM calendar_event").get()).toEqual(before);
  });
  it("原生重复展开实例只读，持久主日程的查询身份仍可修改和删除", async () => {
    const calendar = CalendarTable.createCalendar(db, {
      title: "工作日历",
      color: "blue",
      descriptionContentId: 0,
      archived: false,
      pinned: false,
      visible: true,
      orderIndex: 0,
    });
    const master = CalendarEventTable.createEvent(db, {
      calendarId: calendar.id,
      title: "每日例会",
      detailContentId: 0,
      startDate: new Date(2026, 11, 1).getTime(),
      endDate: null,
      startTime: 540,
      endTime: 600,
      allDay: false,
      color: null,
      recurrence: { type: "daily", interval: 1 },
    });
    const query = { calendarIds: [calendar.id] };
    const display = await queryEvents(
      db,
      "test",
      {
        ...query,
        start: "2026-12-01",
        end: "2026-12-02",
      },
      index
    );
    expect(display.items.map(item => [item.series?.originalDate, item.writable])).toEqual([
      ["2026-12-01", false],
      ["2026-12-02", false],
    ]);

    const stored = await queryEvents(db, "test", { ...query, view: "stored" }, index);
    const target = must(
      stored.items.find(item => item.eventId === master.id),
      "持久主日程"
    );
    expect(target.writable).toBe(true);
    expect(
      engine.execute(
        "update_calendar_event",
        {
          requestId: "rename-master",
          eventId: target.eventId,
          createdAt: target.createdAt,
          revision: target.revision,
          patch: { title: "更新后的例会" },
        },
        "b"
      ).status
    ).toBe("succeeded");

    const updated = await queryEvents(db, "test", { ...query, view: "stored" }, index);
    const fresh = must(
      updated.items.find(item => item.eventId === master.id),
      "更新后的主日程"
    );
    expect(fresh.title).toBe("更新后的例会");
    expect(
      engine.execute(
        "delete_calendar_event",
        {
          requestId: "delete-master",
          eventId: fresh.eventId,
          createdAt: fresh.createdAt,
          revision: fresh.revision,
        },
        "b"
      ).status
    ).toBe("succeeded");
    expect((await queryEvents(db, "test", { ...query, view: "stored" }, index)).items).toEqual([]);
  });

  it("普通单次日程展示查询的可写身份可直接用于修改", async () => {
    const calendar = CalendarTable.createCalendar(db, {
      title: "工作日历",
      color: "blue",
      descriptionContentId: 0,
      archived: false,
      pinned: false,
      visible: true,
      orderIndex: 0,
    });
    CalendarEventTable.createEvent(db, {
      calendarId: calendar.id,
      title: "单次会议",
      detailContentId: 0,
      startDate: new Date(2026, 11, 1).getTime(),
      endDate: null,
      startTime: 540,
      endTime: 600,
      allDay: false,
      color: null,
    });
    const query = { start: "2026-12-01", end: "2026-12-01", calendarIds: [calendar.id] };
    const display = await queryEvents(db, "test", query, index);
    const target = must(display.items[0], "单次日程");
    expect(target.writable).toBe(true);
    expect(
      engine.execute(
        "update_calendar_event",
        {
          requestId: "rename-single-event",
          eventId: target.eventId,
          createdAt: target.createdAt,
          revision: target.revision,
          patch: { title: "更新后的单次会议" },
        },
        "b"
      ).status
    ).toBe("succeeded");
    expect((await queryEvents(db, "test", query, index)).items.map(item => item.title)).toEqual([
      "更新后的单次会议",
    ]);
  });

  it("目录单项和分页均保留真实角色，归档不改变用户项目角色", () => {
    const inbox = must(TodoGroupTable.getInboxGroup(db), "收件箱");
    const system = must(
      TodoGroupTable.getSystemGroups(db).find(group => group.systemType === "all"),
      "系统筛选目录"
    );
    const roles = [
      { id: inbox.id, kind: "inbox", editable: false },
      { id: groupId, kind: "user", editable: true },
      { id: system.id, kind: "system", editable: false },
    ];
    const page = TodoGroupTable.queryDirectoryItems(db, { afterId: 0, limit: 50 });
    for (const role of roles) {
      const item = TodoGroupTable.getDirectoryItem(db, role.id);
      expect(item).toMatchObject(role);
      expect(page.find(entry => entry.id === role.id)).toEqual(item);
    }

    TodoGroupTable.archiveGroup(db, { id: String(groupId), isArchived: true });
    const archived = TodoGroupTable.getDirectoryItem(db, groupId);
    expect(archived).toMatchObject({ kind: "user", editable: true, writable: false });
    expect(
      TodoGroupTable.queryDirectoryItems(db, { afterId: 0, archived: true, limit: 50 }).find(
        entry => entry.id === groupId
      )
    ).toEqual(archived);
  });
  it("目录分页游标绑定归档条件，避免混用时漏掉目录", () => {
    const first = queryDirectories(db, "todo-list", { limit: 1 });
    expect(first.items[0]).toMatchObject({ writable: true, archived: false });
    expect(first.cursor).toEqual(expect.any(String));
    const second = queryDirectories(db, "todo-list", { limit: 1, cursor: first.cursor });
    expect(second.items[0].id).not.toBe(first.items[0].id);
    expect(() =>
      queryDirectories(db, "todo-list", { archived: true, cursor: first.cursor })
    ).toThrow("游标");
  });
  it("目录单项、分页和写入资格一致，隐藏日历仍可写，系统后代不可写", () => {
    const calendar = CalendarTable.createCalendar(db, {
      title: "隐藏但可写",
      color: "blue",
      descriptionContentId: 0,
      archived: false,
      pinned: false,
      visible: false,
      orderIndex: 0,
    });
    const id = String(calendar.id);
    const first = readDirectory(db, "calendar", calendar.id);
    expect(first).toMatchObject({ id, writable: true, visible: false });
    expect(queryDirectories(db, "calendar", {}).items.find(item => item.id === id)).toEqual(first);
    expect(requireCalendar(db, calendar.id)).toBe(calendar.id);
    const root = db
      .prepare(
        "INSERT INTO calendar_group(name,is_system,create_time,update_time) VALUES('系统',1,1,1)"
      )
      .run().lastInsertRowid;
    const parent = db
      .prepare(
        "INSERT INTO calendar_group(name,parent_group_id,create_time,update_time) VALUES('子组',?,1,1)"
      )
      .run(root).lastInsertRowid;
    const child = db
      .prepare(
        "INSERT INTO calendar_group(name,parent_group_id,create_time,update_time) VALUES('后代',?,1,1)"
      )
      .run(parent).lastInsertRowid;
    db.prepare("UPDATE calendar SET group_id=? WHERE id=?").run(child, calendar.id);
    const changed = readDirectory(db, "calendar", calendar.id);
    expect(changed).toMatchObject({ id, writable: false, visible: false });
    expect(queryDirectories(db, "calendar", {}).items.find(item => item.id === id)).toEqual(
      changed
    );
    expect(() => requireCalendar(db, calendar.id)).toThrow("可写");
    db.prepare("UPDATE calendar SET group_id=NULL,archived=1 WHERE id=?").run(calendar.id);
    expect(
      queryDirectories(db, "calendar", { archived: false }).items.find(item => item.id === id)
    ).toBeUndefined();
    expect(
      queryDirectories(db, "calendar", { archived: true }).items.find(item => item.id === id)
    ).toMatchObject({ archived: true, writable: false });
  });

  it("持久日程按身份分页，不因日期顺序漏掉不同年份的安排", async () => {
    const calendar = CalendarTable.createCalendar(db, {
      title: "工作日历",
      color: "blue",
      descriptionContentId: 0,
      archived: false,
      pinned: false,
      visible: true,
      orderIndex: 0,
    });
    const expected = new Set<number>();
    for (const start of ["2027-01-01", "2025-01-01"]) {
      const result = engine.execute(
        "create_calendar_event",
        {
          requestId: start,
          title: start,
          calendarId: calendar.id,
          start,
          end: `${start.slice(0, 8)}02`,
          allDay: true,
        },
        "b"
      );
      expect(result.status).toBe("succeeded");
      expected.add((result.result as { eventId: number }).eventId);
    }
    const actual = new Set<number>();
    let cursor: string | undefined;
    do {
      const page = await queryEvents(db, "test", {
        view: "stored",
        calendarIds: [calendar.id],
        pageSize: 1,
        cursor,
      });
      page.items.forEach(event => actual.add(event.eventId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(actual).toEqual(expected);
  });
});
