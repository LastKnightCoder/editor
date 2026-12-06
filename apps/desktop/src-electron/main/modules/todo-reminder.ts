import { ipcMain } from "electron";
import type Database from "better-sqlite3";
import {
  isDateOnlyTimestamp,
  joinTodoReminders,
  reminderBody,
  reminderInstant,
  type ReminderOpenTarget,
} from "@tau/shared/reminders";
import { addCalendarDays, localEventInstant } from "@tau/shared/calendar-utils";
import { getMainWindows, routeNotification, showOrCreateMainWindow } from "../windows";
import { notificationLocale, notificationT } from "./notification-locale";
import { Module } from "../types/module";
import databaseModule from "./database";
import ItemReminderTable from "./tables/item-reminder";
import TodoItemTable from "./tables/todo-item";
import CalendarEventTable from "./tables/calendar-event";
import {
  expandRecurringCalendarEvents,
  prepareRecurringEventHolidays,
} from "./tables/calendar-event-recurrence";
import type { SqliteRow } from "../types/table";
import log from "electron-log";
import { assistantReminders, assistantReminderKey } from "./task-assistant/reminders";
import { taskKey, type TaskRef, type TaskOccurrenceRef } from "@tau/shared/task-assistant";

interface PendingReminder {
  todoItem: unknown; // todo_item 表行，主进程不解引用，经 IPC 交给渲染层
  recurrenceDate?: number; // 对于周期任务，这是具体的计划日期
  remindAt: number;
  taskRef?: TaskRef;
}

interface InternalReminder {
  todoId?: number;
  eventId?: number;
  taskRef?: TaskRef;
  occurrence?: TaskOccurrenceRef;
  title: string;
  /** 待办为截止时间，日程为开始时间（全天为当天零点）；没有截止时间的文档待办为 null */
  dueAt: number | null;
  remindAt: number;
  type: "deadline" | "recurring" | "event";
  recurrenceDate?: number;
  allDay?: boolean;
  endAt?: number | null;
}

const MINUTE = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_DELIVERY_MS = 7 * DAY_MS;

export type SnoozePreset = "10m" | "30m" | "1h" | "tomorrow9";

export function computeSnoozeUntil(preset: SnoozePreset, now = Date.now()): number {
  if (preset === "10m") return now + 10 * MINUTE;
  if (preset === "30m") return now + 30 * MINUTE;
  if (preset === "1h") return now + 60 * MINUTE;
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next.getTime();
}

export function shouldDeliverReminder(
  db: Database.Database,
  reminderKey: string,
  now: number
): boolean {
  const row = db
    .prepare(`SELECT status, snooze_until FROM reminder_delivery WHERE reminder_key = ?
      UNION ALL SELECT status, snooze_until FROM document_reminder_delivery WHERE reminder_key = ?`)
    .get(reminderKey, reminderKey) as { status: string; snooze_until: number | null } | undefined;
  if (!row) return true;
  if (row.status === "dismissed" || row.status === "delivered") return false;
  if (row.status === "snoozed") {
    return row.snooze_until != null && row.snooze_until <= now;
  }
  return false;
}

export function upsertReminderDelivery(
  db: Database.Database,
  entry: {
    reminderKey: string;
    ownerType: "todo" | "event" | "document";
    ownerId: number;
    occurrenceDate?: number | null;
    status: "delivered" | "snoozed" | "dismissed";
    snoozeUntil?: number | null;
    now?: number;
  }
): void {
  const ts = entry.now ?? Date.now();
  const table = entry.ownerType === "document" ? "document_reminder_delivery" : "reminder_delivery";
  db.prepare(
    `INSERT INTO ${table}
      (reminder_key, owner_type, owner_id, occurrence_date, status, snooze_until, fired_at, update_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(reminder_key) DO UPDATE SET
      status = excluded.status,
      snooze_until = excluded.snooze_until,
      fired_at = CASE WHEN excluded.status = 'delivered' THEN excluded.fired_at ELSE ${table}.fired_at END,
      update_time = excluded.update_time`
  ).run(
    entry.reminderKey,
    entry.ownerType,
    entry.ownerId,
    entry.occurrenceDate ?? null,
    entry.status,
    entry.snoozeUntil ?? null,
    ts,
    ts
  );
}

export function pruneStaleDeliveries(db: Database.Database, now = Date.now()): void {
  for (const table of ["reminder_delivery", "document_reminder_delivery"]) {
    db.prepare(`DELETE FROM ${table} WHERE fired_at < ? AND status != 'snoozed'`).run(
      now - STALE_DELIVERY_MS
    );
  }
}

/** 日程提醒（含独立日程与用户日历里的待办安排；排除系统日历及已完成/归档待办的安排） */
export function eventReminders(db: Database.Database, from: number, to: number) {
  const eligible = new Set(
    (
      db
        .prepare(`WITH RECURSIVE system_groups(id) AS (
      SELECT id FROM calendar_group WHERE is_system = 1
      UNION SELECT g.id FROM calendar_group g JOIN system_groups s ON g.parent_group_id = s.id
    ) SELECT e.id FROM calendar_event e JOIN calendar c ON c.id = e.calendar_id
    WHERE c.archived = 0
      AND (c.group_id IS NULL OR c.group_id NOT IN (SELECT id FROM system_groups))
      AND (e.todo_item_id IS NULL OR EXISTS (
        SELECT 1 FROM todo_item t
        WHERE t.id = e.todo_item_id AND t.is_completed = 0 AND t.is_archived = 0
      ))`)
        .all() as Array<{ id: number }>
    ).map(row => row.id)
  );
  const offsets = new Map(
    [...ItemReminderTable.extrasByOwner(db, "event")].filter(([id]) => eligible.has(id))
  );
  if (!offsets.size) return [];
  const values = [...offsets.values()].flat();
  const rows = db
    .prepare(`SELECT e.* FROM calendar_event e
      WHERE EXISTS (SELECT 1 FROM item_reminder r WHERE r.owner_type='event' AND r.owner_id=e.id)
      AND NOT EXISTS (SELECT 1 FROM calendar_event_recurrence r WHERE r.event_id=e.id)`)
    .all() as SqliteRow[];
  const events = [
    ...rows.map(row => CalendarEventTable.parseCalendarEvent(row)),
    ...expandRecurringCalendarEvents(
      db,
      addCalendarDays(from + Math.min(...values), -1),
      addCalendarDays(to + Math.max(...values), 1),
      undefined,
      row => CalendarEventTable.parseCalendarEvent(row)
    ),
  ];
  const result: Array<Omit<InternalReminder, "type">> = [];
  for (const event of events) {
    if (event.recurrence && event.todoItemId != null) continue;
    const eventId = event.recurringMasterId ?? event.id;
    const allDay = event.allDay || event.startTime == null;
    const dueAt =
      event.startInstant ?? localEventInstant(event.startDate, allDay ? 0 : (event.startTime ?? 0));
    for (const offset of offsets.get(eventId) ?? []) {
      const remindAt = reminderInstant(dueAt, offset, allDay);
      if (remindAt == null || remindAt <= from || remindAt > to) continue;
      result.push({
        eventId,
        title: event.title,
        dueAt,
        remindAt,
        allDay,
        ...(event.recurrence ? { recurrenceDate: event.occurrenceDate ?? event.startDate } : {}),
        endAt:
          allDay || event.endTime == null
            ? null
            : (event.endInstant ??
              localEventInstant(event.endDate ?? event.startDate, event.endTime)),
      });
    }
  }
  return result;
}

class TodoReminderModule implements Module {
  name: string;
  private checkInterval: NodeJS.Timeout | null = null;
  private checking = false;
  private generation = 0;
  private remindedItems: Set<string> = new Set(); // 已提醒的任务（避免重复提醒）
  private readonly CHECK_INTERVAL = 60 * 1000; // 每分钟检查一次

  constructor() {
    this.name = "todo-reminder";
  }

  async init(): Promise<void> {
    // 注册 IPC 事件
    ipcMain.handle("todo-reminder:get-pending", async () => {
      return this.getPendingReminders();
    });

    ipcMain.handle(
      "todo-reminder:dismiss",
      async (_event, { todoId, recurrenceDate }: { todoId: number; recurrenceDate?: number }) => {
        this.dismissReminder(todoId, recurrenceDate);
      }
    );

    ipcMain.handle("todo-reminder:dismiss-all", async () => {
      this.dismissAllReminders();
    });

    // 监听数据库变化
    databaseModule.onDatabaseChange(() => {
      this.remindedItems.clear();
      const db = databaseModule.getCurrentDatabase();
      if (db) {
        try {
          pruneStaleDeliveries(db);
        } catch (error) {
          log.warn("Failed to prune reminder_delivery:", error);
        }
      }
    });

    // 启动定时检查
    await this.startChecking();

    log.info("TodoReminderModule initialized");
  }

  private async startChecking(): Promise<void> {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
    }

    // 立即执行一次检查
    await this.checkReminders();

    // 设置定时检查
    this.checkInterval = setInterval(() => {
      void this.checkReminders();
    }, this.CHECK_INTERVAL);
  }

  private stopChecking(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
  }

  private async checkReminders(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    const generation = this.generation;
    try {
      const db = databaseModule.getCurrentDatabase();
      if (!db) return;

      const now = Date.now();
      await this.prepareEventHolidays(db, now);
      if (generation !== this.generation || db !== databaseModule.getCurrentDatabase()) return;
      try {
        pruneStaleDeliveries(db, now);
      } catch {
        // ignore pruning error on transient db state
      }

      const pendingReminders = this.getInternalRemindersFromDb(db, now);
      const matchedKeys = new Set<string>();

      for (const reminder of pendingReminders) {
        const reminderId = this.reminderKey(reminder);
        matchedKeys.add(reminderId);

        // 检查是否到了提醒时间
        if (reminder.remindAt > now || this.remindedItems.has(reminderId)) continue;

        // 优先以持久化 reminder_delivery 去重（支持重启不重发与 Snooze 到点唤醒）
        const deliverable = (() => {
          try {
            return shouldDeliverReminder(db, reminderId, now);
          } catch {
            return !this.remindedItems.has(reminderId);
          }
        })();
        if (!deliverable) continue;

        this.sendReminder(reminder, reminderId);
        this.remindedItems.add(reminderId);
        try {
          const ownerType =
            reminder.taskRef?.kind === "document"
              ? "document"
              : reminder.eventId != null
                ? "event"
                : "todo";
          const ownerId =
            reminder.taskRef?.kind === "document"
              ? reminder.taskRef.contentId
              : (reminder.eventId ?? reminder.todoId ?? 0);
          if (ownerId > 0) {
            upsertReminderDelivery(db, {
              reminderKey: reminderId,
              ownerType,
              ownerId,
              occurrenceDate: reminder.recurrenceDate ?? null,
              status: "delivered",
              snoozeUntil: null,
              now,
            });
          }
        } catch (error) {
          log.warn("Failed to record reminder_delivery:", error);
        }
      }

      // 处理已过期到点的 snoozed 记录（即使原提醒已超出 24h 扫描窗口，如「明早 9:00」）
      try {
        const dueSnoozed = db
          .prepare(
            `SELECT reminder_key, owner_type, owner_id, occurrence_date
           FROM (
             SELECT * FROM reminder_delivery
             UNION ALL SELECT * FROM document_reminder_delivery
           ) WHERE status = 'snoozed' AND snooze_until IS NOT NULL AND snooze_until <= ?`
          )
          .all(now) as Array<{
          reminder_key: string;
          owner_type: "todo" | "event" | "document";
          owner_id: number;
          occurrence_date: number | null;
        }>;
        for (const row of dueSnoozed) {
          if (matchedKeys.has(row.reminder_key)) continue;
          const rebuilt = this.rebuildSnoozedReminder(db, row);
          if (!rebuilt) {
            upsertReminderDelivery(db, {
              reminderKey: row.reminder_key,
              ownerType: row.owner_type,
              ownerId: row.owner_id,
              occurrenceDate: row.occurrence_date,
              status: "dismissed",
              now,
            });
            continue;
          }
          this.sendReminder(rebuilt, row.reminder_key);
          upsertReminderDelivery(db, {
            reminderKey: row.reminder_key,
            ownerType: row.owner_type,
            ownerId: row.owner_id,
            occurrenceDate: row.occurrence_date,
            status: "delivered",
            snoozeUntil: null,
            now,
          });
        }
      } catch (error) {
        log.warn("Failed to check snoozed reminders:", error);
      }
    } catch (error) {
      log.error("Failed to prepare event reminders:", error);
    } finally {
      this.checking = false;
    }
  }

  private prepareEventHolidays(db: Database.Database, now: number): Promise<void> {
    const offsets = [...ItemReminderTable.extrasByOwner(db, "event").values()].flat();
    return prepareRecurringEventHolidays(
      db,
      addCalendarDays(now - DAY_MS + Math.min(0, ...offsets), -1),
      addCalendarDays(now + Math.max(7 * DAY_MS, ...offsets), 1)
    );
  }

  private rebuildSnoozedReminder(
    db: Database.Database,
    row: { reminder_key: string }
  ): InternalReminder | null {
    // 按原触发窗口重算当前规则和完成状态，只有仍存在的同一个提醒可以唤醒。
    const time =
      row.reminder_key.match(/:(\d+)$/)?.[1] ??
      row.reminder_key.match(/^(?:event-)?\d+-(\d+)(?:-\d+)?$/)?.[1];
    const remindAt = time === undefined ? NaN : Number(time);
    if (!Number.isFinite(remindAt)) return null;
    return (
      this.getInternalRemindersFromDb(db, remindAt + 1).find(
        reminder => this.reminderKey(reminder) === row.reminder_key
      ) ?? null
    );
  }

  /** 提醒去重键：assistant 来源用共享 key，普通截止任务用 todoId + 提醒时间 */
  private reminderKey(reminder: InternalReminder): string {
    if (reminder.taskRef) return assistantReminderKey({ ...reminder, taskRef: reminder.taskRef });
    if (reminder.eventId != null)
      return `event-${reminder.eventId}-${reminder.remindAt}${reminder.recurrenceDate ? `-${reminder.recurrenceDate}` : ""}`;
    return `${reminder.todoId}-${reminder.remindAt}${reminder.recurrenceDate ? `-${reminder.recurrenceDate}` : ""}`;
  }

  private getInternalRemindersFromDb(
    db: ReturnType<typeof databaseModule.getDatabase>,
    now: number
  ): InternalReminder[] {
    if (!db) return [];

    try {
      // 查询需要提醒的截止任务和计划任务
      const rows = db
        .prepare(
          `SELECT
            id, title, type, due_at, start_at, remind_before
          FROM todo_item
          WHERE is_completed = 0
            AND is_archived = 0
            AND type = 'deadline'
            AND remind_before IS NOT NULL
            AND due_at IS NOT NULL`
        )
        .all() as Array<{
        id: number;
        title: string;
        type: string;
        due_at: number;
        start_at: number | null;
        remind_before: number;
      }>;

      const reminders: InternalReminder[] = [];
      const extras = ItemReminderTable.extrasByOwner(db, "todo");
      const inWindow = (remindAt: number) =>
        remindAt > now - 24 * 60 * 60 * 1000 && remindAt <= now + 24 * 60 * 60 * 1000;

      for (const row of rows) {
        const allDay = isDateOnlyTimestamp(row.due_at);
        for (const offset of joinTodoReminders(row.remind_before, extras.get(row.id) ?? [])) {
          const remindAt = reminderInstant(row.due_at, offset, allDay);
          if (remindAt != null && inWindow(remindAt))
            reminders.push({
              todoId: row.id,
              title: row.title,
              dueAt: row.due_at,
              remindAt,
              type: "deadline",
              allDay,
            });
        }
      }

      for (const event of eventReminders(db, now - 24 * 60 * 60 * 1000, now))
        reminders.push({ ...event, type: "event" });

      const name = databaseModule.getCurrentDatabaseName();
      const indexDb = name ? databaseModule.getIndexDatabase(name) : undefined;
      for (const reminder of assistantReminders(db, indexDb, now))
        reminders.push({
          ...reminder,
          todoId: reminder.taskRef.kind === "todo" ? reminder.taskRef.todoId : undefined,
          type: reminder.occurrence ? "recurring" : "deadline",
        });
      return reminders;
    } catch (error) {
      log.error("Failed to get pending reminders:", error);
      return [];
    }
  }

  private sendReminder(reminder: InternalReminder, reminderKey: string): void {
    // 系统级提醒经通知分流（失焦进系统通知窗口）：sticky 常驻到用户处理；
    // 待办支持「完成 / 推迟 ▾ / 查看」，日程支持「推迟 ▾ / 查看」
    const isEvent = reminder.type === "event";
    const canComplete = !isEvent && reminder.todoId != null && reminder.type !== "recurring";
    const databaseName = databaseModule.getCurrentDatabaseName();

    const snoozePresets: Array<{ preset: SnoozePreset; label: string }> = [
      { preset: "10m", label: notificationT("snooze.10m") },
      { preset: "30m", label: notificationT("snooze.30m") },
      { preset: "1h", label: notificationT("snooze.1h") },
      { preset: "tomorrow9", label: notificationT("snooze.tomorrow9") },
    ];

    const handlers: Array<() => Promise<void> | void> = [];
    const actions: Array<{
      label: string;
      primary?: boolean;
      reveal?: boolean;
      resolvedText?: string;
      menu?: Array<{ label: string; actionIndex: number; resolvedText?: string }>;
    }> = [];

    if (canComplete) {
      handlers.push(() => this.completeFromNotification(reminder, reminderKey, databaseName));
      actions.push({
        label: notificationT("action.complete"),
        resolvedText: notificationT("action.completed"),
      });
    }

    const snoozeMenuStartIndex = (canComplete ? 1 : 0) + 2; // 跳过 snooze 占位与 view
    handlers.push(() => undefined); // snooze button toggles inline menu in NotificationCard
    actions.push({
      label: notificationT("action.snooze"),
      menu: snoozePresets.map((item, idx) => ({
        label: item.label,
        actionIndex: snoozeMenuStartIndex + idx,
        resolvedText: notificationT("snooze.done", { label: item.label }),
      })),
    });

    handlers.push(() => this.openInMainWindow(reminder, databaseName));
    actions.push({ label: notificationT("action.view"), primary: true, reveal: true });

    for (const item of snoozePresets) {
      handlers.push(() =>
        this.snoozeFromNotification(reminder, reminderKey, item.preset, databaseName)
      );
    }

    routeNotification(
      {
        id: `todo-reminder:${reminderKey}`,
        title: reminder.title,
        body: reminderBody(
          {
            kind: isEvent ? "event" : "todo",
            anchor: reminder.dueAt,
            remindAt: Date.now(),
            allDay: reminder.allDay,
            end: reminder.endAt,
          },
          { locale: notificationLocale() }
        ),
        source: isEvent ? notificationT("source.schedule") : notificationT("source.todo"),
        icon: "calendarClock",
        tone: "neutral",
        sticky: true,
        actions,
      },
      { kind: "main", handlers }
    );

    log.info(
      "Sent reminder",
      reminder.taskRef
        ? taskKey(reminder.taskRef)
        : (reminder.todoId ?? `event-${reminder.eventId}`)
    );
  }

  private completeFromNotification(
    reminder: InternalReminder,
    reminderKey: string,
    databaseName: string
  ) {
    if (databaseName !== databaseModule.getCurrentDatabaseName())
      throw new Error("提醒来自其他资料库，请切回后重试");
    const db = databaseModule.getCurrentDatabase();
    if (!db || reminder.todoId == null) return;
    TodoItemTable.toggleCompleteCascade(db, { id: reminder.todoId, isCompleted: true });
    upsertReminderDelivery(db, {
      reminderKey,
      ownerType: "todo",
      ownerId: reminder.todoId,
      occurrenceDate: reminder.recurrenceDate ?? null,
      status: "dismissed",
    });
    for (const win of getMainWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("todo:mutation-broadcast", {
          entityType: "item",
          action: "toggle-complete",
          entityId: reminder.todoId,
        });
      }
    }
  }

  private snoozeFromNotification(
    reminder: InternalReminder,
    reminderKey: string,
    preset: SnoozePreset,
    databaseName: string
  ) {
    if (databaseName !== databaseModule.getCurrentDatabaseName())
      throw new Error("提醒来自其他资料库，请切回后重试");
    const db = databaseModule.getCurrentDatabase();
    if (!db) return;
    const ownerType =
      reminder.taskRef?.kind === "document"
        ? "document"
        : reminder.eventId != null
          ? "event"
          : "todo";
    const ownerId =
      reminder.taskRef?.kind === "document"
        ? reminder.taskRef.contentId
        : (reminder.eventId ?? reminder.todoId ?? 0);
    if (ownerId <= 0) return;
    const snoozeUntil = computeSnoozeUntil(preset);
    upsertReminderDelivery(db, {
      reminderKey,
      ownerType,
      ownerId,
      occurrenceDate: reminder.recurrenceDate ?? null,
      status: "snoozed",
      snoozeUntil,
    });
    this.remindedItems.delete(reminderKey);
  }

  private openInMainWindow(reminder: InternalReminder, databaseName: string) {
    showOrCreateMainWindow();
    const [win] = getMainWindows();
    if (!win || win.webContents.isLoadingMainFrame()) throw new Error("主窗口正在打开，请稍后重试");
    if (databaseName !== databaseModule.getCurrentDatabaseName())
      throw new Error("提醒来自其他资料库，请切回后重试");

    let target: ReminderOpenTarget;
    if (reminder.eventId != null) {
      target = { databaseName, page: "schedule", params: { eventId: reminder.eventId } };
    } else if (reminder.todoId != null) {
      target = { databaseName, page: "todos", params: { selectedId: reminder.todoId } };
    } else if (reminder.taskRef?.kind === "document") {
      const { contentId, taskId } = reminder.taskRef;
      target = { databaseName, documentTask: { contentId, taskId } };
    } else {
      throw new Error("找不到提醒对应的待办或日程");
    }
    win.webContents.send("reminder:open", target);
  }

  private async getPendingReminders(): Promise<PendingReminder[]> {
    const db = databaseModule.getCurrentDatabase();
    if (!db) return [];

    const now = Date.now();
    await this.prepareEventHolidays(db, now);
    if (db !== databaseModule.getCurrentDatabase()) return [];
    const internalReminders = this.getInternalRemindersFromDb(db, now);
    const pendingReminders: PendingReminder[] = [];

    for (const reminder of internalReminders) {
      // 获取完整的 TodoItem
      const todoItem = reminder.todoId
        ? db.prepare(`SELECT * FROM todo_item WHERE id = ?`).get(reminder.todoId)
        : null;

      if (todoItem || reminder.taskRef) {
        pendingReminders.push({
          todoItem,
          recurrenceDate: reminder.recurrenceDate,
          remindAt: reminder.remindAt,
          taskRef: reminder.taskRef,
        });
      }
    }

    return pendingReminders;
  }

  private dismissReminder(todoId: number, recurrenceDate?: number): void {
    // 将该任务的所有提醒标记为已忽略（修复 remind_before === 0 准点提醒被 truthiness 漏判）
    const db = databaseModule.getCurrentDatabase();
    if (!db) return;

    const row = db
      .prepare(`SELECT due_at, remind_before FROM todo_item WHERE id = ?`)
      .get(todoId) as { due_at: number | null; remind_before: number | null } | undefined;

    if (
      row &&
      row.due_at !== null &&
      row.remind_before !== null &&
      row.remind_before !== undefined
    ) {
      const remindAt = row.due_at - row.remind_before;
      const reminderId = `${todoId}-${remindAt}${recurrenceDate ? `-${recurrenceDate}` : ""}`;
      this.remindedItems.add(reminderId);
      try {
        upsertReminderDelivery(db, {
          reminderKey: reminderId,
          ownerType: "todo",
          ownerId: todoId,
          occurrenceDate: recurrenceDate ?? null,
          status: "dismissed",
        });
      } catch (error) {
        log.warn("Failed to persist dismissed reminder:", error);
      }
    }
  }

  private dismissAllReminders(): void {
    const db = databaseModule.getCurrentDatabase();
    if (!db) return;
    for (const reminder of this.getInternalRemindersFromDb(db, Date.now())) {
      this.remindedItems.add(this.reminderKey(reminder));
    }
  }

  destroy(): void {
    this.generation += 1;
    this.stopChecking();
    this.remindedItems.clear();
  }
}

export default new TodoReminderModule();
