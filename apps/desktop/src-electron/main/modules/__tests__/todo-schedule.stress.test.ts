import { mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { expect, it, vi } from "vitest";

vi.mock("electron");
vi.mock("../video-note-index-queue");

import { createTestDatabase } from "./todo-schedule-fixture";
import { executeDatabaseCommand } from "../database-command";
import TodoItemTable from "../tables/todo-item";
import TodoGroupTable from "../tables/todo-group";
import CalendarTable from "../tables/calendar";
import CalendarEventTable from "../tables/calendar-event";
import ContentTable from "../tables/content";
import ItemReminderTable from "../tables/item-reminder";

// TAU_TODO_SCHEDULE_STRESS=1；另设 TZ 与 EXPECTED_ZONE 可验证真实时区转换。
it.runIf(process.env.TAU_TODO_SCHEDULE_STRESS === "1")(
  "批量事务、失效撤销与时区边界不留下孤儿或损坏引用",
  () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(zone).toBe(process.env.TAU_TODO_SCHEDULE_EXPECTED_ZONE ?? zone);
    const iterations = Number(process.env.TAU_TODO_SCHEDULE_ITERATIONS ?? 1500);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 20_000)
      throw new Error("无效的压测轮数");
    const directory = mkdtempSync(join(tmpdir(), "tau-todo-schedule-"));
    if (
      dirname(resolve(directory)) !== resolve(tmpdir()) ||
      !basename(directory).startsWith("tau-todo-schedule-")
    )
      throw new Error("拒绝使用非压测目录");
    const db = createTestDatabase(join(directory, "stress.db"));
    db.pragma("journal_mode = WAL");
    const run = <T>(action: () => T) => executeDatabaseCommand(db, action);
    const group = TodoGroupTable.createGroup(db, { title: "压测", color: "blue" });
    if (!group) throw new Error("创建压测项目失败");
    const calendar = CalendarTable.createCalendar(db, {
      title: "压测",
      color: "blue",
      descriptionContentId: 0,
      archived: false,
      pinned: false,
      visible: true,
      orderIndex: 0,
    });
    const tables = [
      "todo_item",
      "calendar_event",
      "contents",
      "content_documents",
      "todo_note_link",
      "item_reminder",
      "todo_schedule_occurrence",
      "doc_task_calendar_link",
    ];
    const counts = () =>
      Object.fromEntries(
        tables.map(table => [
          table,
          (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n,
        ])
      );
    const baseline = counts();
    const timings: number[] = [];
    let rejected = 0;
    let transitions = 0;
    const began = performance.now();
    try {
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        const day = new Date(2026, 9, 1 + (i % 28)).getTime();
        if (i % 3 === 0) {
          const created = run(() =>
            TodoItemTable.createWithSchedule(db, {
              groupId: group.id,
              title: `新建 ${i}`,
              description: "随待办回收",
              schedule:
                i % 2
                  ? { calendarId: calendar.id, startDate: day, startTime: 540, endTime: 600 }
                  : { calendarId: calendar.id, startDate: day, allDay: true },
            })
          );
          run(() => TodoItemTable.undoCreateWithSchedule(db, created.undo));
          expect(
            db.prepare("SELECT id FROM calendar_event WHERE id=?").get(created.event.id)
          ).toBeUndefined();
        } else {
          const contentId = ContentTable.createContent(db, {
            content: [{ type: "paragraph", children: [{ type: "formatted", text: `备注 ${i}` }] }],
          });
          const original = CalendarEventTable.createEvent(db, {
            calendarId: calendar.id,
            title: `转换 ${i}`,
            detailContentId: contentId,
            startDate: day,
            endDate: null,
            startTime: 540,
            endTime: 600,
            allDay: false,
            color: null,
          });
          ItemReminderTable.replace(db, "event", original.id, [600_000, 3_600_000]);
          const converted = run(() =>
            TodoItemTable.convertEventToTodo(db, { eventId: original.id, groupId: group.id })
          );
          if (i % 3 === 1) {
            const restored = run(() => TodoItemTable.undoConvertEventToTodo(db, converted.undo));
            expect(restored.detailContentId).toBe(contentId);
            expect(ContentTable.getContentById(db, contentId)?.refCount).toBe(1);
            expect(ItemReminderTable.list(db, "event", original.id)).toEqual([600_000, 3_600_000]);
          } else {
            const child = run(() =>
              TodoItemTable.createItem(db, {
                groupId: group.id,
                parentId: converted.item.id,
                title: "后加子任务",
              })
            );
            expect(() =>
              run(() => TodoItemTable.undoConvertEventToTodo(db, converted.undo))
            ).toThrow(/UNDO_STALE/);
            rejected++;
            expect(TodoItemTable.getItemById(db, child.id).parentId).toBe(converted.item.id);
            run(() => TodoItemTable.unlinkSchedule(db, { eventId: original.id }));
            run(() => TodoItemTable.deleteItemCascade(db, { id: converted.item.id }));
          }
          run(() => CalendarEventTable.deleteEvent(db, original.id));
        }
        timings.push(performance.now() - start);
        if ((i + 1) % 250 === 0) expect(counts()).toEqual(baseline);
      }

      const step = 30 * 60_000;
      let previous = new Date(2026, 0, 1).getTime();
      for (
        let instant = previous + step;
        instant < new Date(2027, 0, 1).getTime();
        instant += step
      ) {
        const delta =
          new Date(instant).getTimezoneOffset() - new Date(previous).getTimezoneOffset();
        previous = instant;
        if (!delta) continue;
        transitions++;
        const day = new Date(instant).setHours(0, 0, 0, 0);
        const at = (hour: number, minute: number) => {
          const value = new Date(instant);
          value.setHours(hour, minute, 0, 0);
          return value.getTime();
        };
        const scheduled = run(() =>
          TodoItemTable.createWithSchedule(db, {
            groupId: group.id,
            title: "切换日的九点安排",
            schedule: { calendarId: calendar.id, startDate: day, startTime: 540, endTime: 600 },
          })
        );
        expect(
          CalendarEventTable.getTodoSchedules(db, {
            todoItemIds: [scheduled.item.id],
            now: at(9, 30),
          })[scheduled.item.id]?.next?.id
        ).toBe(scheduled.event.id);
        const after = CalendarEventTable.getTodoSchedules(db, {
          todoItemIds: [scheduled.item.id],
          now: at(10, 30),
        })[scheduled.item.id];
        expect(after?.last?.id).toBe(scheduled.event.id);
        expect(after?.next).toBeUndefined();
        run(() => TodoItemTable.releaseSchedules(db, scheduled.item.id, at(8, 30)));
        expect(
          db.prepare("SELECT id FROM calendar_event WHERE id=?").get(scheduled.event.id)
        ).toBeUndefined();
        run(() => TodoItemTable.deleteItemCascade(db, { id: scheduled.item.id }));
        if (delta > 0) {
          const first = instant - 5 * 60_000;
          const last = instant + 5 * 60_000;
          const point = new Date(first);
          const day = new Date(first).setHours(0, 0, 0, 0);
          const event = CalendarEventTable.createEvent(
            db,
            {
              calendarId: calendar.id,
              title: "回拨",
              detailContentId: 0,
              startDate: day,
              endDate: null,
              startTime: point.getHours() * 60 + point.getMinutes(),
              endTime: new Date(last).getHours() * 60 + new Date(last).getMinutes(),
              allDay: false,
              color: null,
            },
            { startInstant: first, endInstant: last, startTimeZone: zone, endTimeZone: zone }
          );
          expect(TodoItemTable.getEventConversionBlock(db, { eventId: event.id })).toBe(
            "invalidTime"
          );
          expect(() =>
            run(() =>
              TodoItemTable.convertEventToTodo(db, { eventId: event.id, groupId: group.id })
            )
          ).toThrow(/invalidTime/);
          run(() => CalendarEventTable.deleteEvent(db, event.id));
        } else {
          const current = new Date(instant);
          const missing = current.getHours() * 60 + current.getMinutes() + delta / 2;
          expect(() =>
            run(() =>
              TodoItemTable.createWithSchedule(db, {
                groupId: group.id,
                title: "不存在的时刻",
                schedule: {
                  calendarId: calendar.id,
                  startDate: new Date(instant).setHours(0, 0, 0, 0),
                  startTime: missing,
                  endTime: missing + 5,
                },
              })
            )
          ).toThrow(/INVALID_SCHEDULE/);
        }
      }
      expect(counts()).toEqual(baseline);
      expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      timings.sort((a, b) => a - b);
      console.info(
        "TODO_SCHEDULE_STRESS",
        JSON.stringify({
          zone,
          iterations,
          rejected,
          transitions,
          elapsedMs: Math.round(performance.now() - began),
          scenarioP50Ms: timings[Math.floor(timings.length * 0.5)],
          scenarioP95Ms: timings[Math.floor(timings.length * 0.95)],
          scenarioMaxMs: timings.at(-1),
          tablesRestored: true,
          integrity: "ok",
        })
      );
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  180_000
);
