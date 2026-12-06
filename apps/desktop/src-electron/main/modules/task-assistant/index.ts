import { writePluginDirectory } from "../plugin-directories";
import type { DirectoryWrite } from "@tau/plugins/host";
import { writeAsPlugin } from "../domain-event-origin";
import {
  readTaskInstance,
  queryOccurrenceStates,
  readOccurrenceStatePage,
  assertPluginTaskVisible,
} from "./occurrences";
import { stat } from "node:fs/promises";
import DataChangesTable from "../tables/data-changes";
import { getPluginRegistry } from "../../services/plugin-workspaces";
import { warnThrottled } from "../../utils/throttled-log";
import { getPluginPermissionStore } from "../plugin-permissions";
import type { DataChangesReadRequest } from "@tau/plugins/host";
import { DEFAULT_CARD_CONTENT } from "@/constants/card";
import { queryDirectories, readDirectory } from "./catalog";
import { readCalendarEvent, readCalendarEventOccurrence } from "./calendar";
import { readTask } from "./engine";
import { resolvePluginContent } from "../tables/plugin-content-input";
import { replayPluginCreate } from "./create-receipts";
import { revision } from "./common";
import { BrowserWindow, ipcMain } from "electron";
import {
  TaskAssistantError,
  TASK_READ_SCHEMAS,
  TASK_WRITE_SCHEMAS,
  taskKey,
  validateTaskTool,
  type TaskReadName,
  type TaskWriteName,
} from "@tau/shared/task-assistant";
import databaseModule from "../database";
import { broadcastDatabaseChange } from "../database-notifications";
import { reindexDocTasks } from "../doc-tasks/indexer";
import { onContentWritten } from "../content-events";
import { readTaskContent, taskNode } from "../content-task-patches";
import { TaskAssistantEngine, type TaskInput } from "./engine";
import { queryEvents, queryOperations, queryTasks } from "./query";
import { descendantIds } from "./independent";
import { fail } from "./common";
import { syncDocumentSchedules } from "./calendar";
import { readDocumentTask } from "./documents";
import { resolveDocTaskSources } from "../doc-tasks/sources";
import holidayService from "../holiday-service";
import { dateTime, localDate } from "./common";

function notify(databaseName: string) {
  for (const channel of ["task-assistant:changed", "schedule:changed", "doc-tasks:changed"])
    broadcastDatabaseChange(channel, databaseName);
}

class TaskAssistantModule {
  name = "task-assistant";
  private timer?: ReturnType<typeof setInterval>;
  private indexedDays = new Map<string, string>();
  async init() {
    const prepareStateHolidays = async (
      db: import("better-sqlite3").Database,
      ref: import("@tau/shared/task-assistant").TaskRef,
      limit: number,
      cursor?: string,
      scope = db.name
    ) => {
      const planned = readOccurrenceStatePage(db, ref, limit, cursor, scope);
      if (!planned.task.recurrence?.some(segment => segment.rule?.excludeHolidays)) return;
      const dates = new Set(
        planned.keys.slice(0, limit).map(key => key.slice(key.lastIndexOf("/") + 1))
      );
      for (const date of dates) await this.prepareHolidays(db, undefined, date, date, true);
      if (readTask(db, ref).revision !== planned.task.revision)
        fail("VERSION_CONFLICT", "实例状态已变化，请重新读取");
    };
    ipcMain.handle(
      "data-directory:write",
      (event, pluginId: string, write: DirectoryWrite, scope: { databaseName?: string }) => {
        const bound = this.bind(event.sender, scope);
        bound.check();
        const result = writeAsPlugin(pluginId, () =>
          writePluginDirectory(bound.db, pluginId, write)
        );
        bound.check();
        notify(bound.databaseName);
        return result;
      }
    );
    ipcMain.handle(
      "data-changes:read",
      async (
        event,
        pluginId: string,
        request: DataChangesReadRequest,
        scope: { databaseName?: string }
      ) => {
        const bound = this.bind(event.sender, scope);
        const file = await stat(bound.db.name);
        const workspace = await getPluginRegistry().changeScope(
          bound.databaseName,
          `${file.dev}:${file.ino}:${file.birthtimeMs}`
        );
        const revision = await getPluginPermissionStore().revision(workspace.id, pluginId);
        bound.check();
        const result = DataChangesTable.read(
          bound.db,
          request,
          JSON.stringify([workspace.id, workspace.epoch, revision])
        );
        bound.check();
        return result;
      }
    );
    ipcMain.handle(
      "data-occurrence-states:read",
      async (
        event,
        pluginId: string,
        query: {
          taskRef: import("@tau/shared/task-assistant").TaskRef;
          limit: number;
          cursor?: string;
        },
        scope: { databaseName?: string }
      ) => {
        const bound = this.bind(event.sender, scope);
        const file = await stat(bound.db.name);
        const workspace = await getPluginRegistry().changeScope(
          bound.databaseName,
          `${file.dev}:${file.ino}:${file.birthtimeMs}`
        );
        const grant = await getPluginPermissionStore().revision(workspace.id, pluginId);
        bound.check();
        if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100)
          fail("INVALID_ARGUMENT", "每页须为1-100条");
        const binding = JSON.stringify([workspace.id, workspace.epoch, pluginId, grant]);
        await prepareStateHolidays(bound.db, query.taskRef, query.limit, query.cursor, binding);
        bound.check();
        return queryOccurrenceStates(
          bound.db,
          query.taskRef,
          query.limit,
          query.cursor,
          JSON.stringify([workspace.id, workspace.epoch, pluginId, grant])
        );
      }
    );
    ipcMain.handle(
      "task-assistant:read",
      async (
        event,
        name: TaskReadName,
        args: Record<string, unknown>,
        scope: { databaseName?: string }
      ) => {
        if (!(name in TASK_READ_SCHEMAS)) fail("INVALID_ARGUMENT", "未知查询工具");
        validateTaskTool(name, args);
        const bound = this.bind(event.sender, scope);
        let indexDb = databaseModule.getIndexDatabase(bound.databaseName);
        let indexFailure = false;
        try {
          await databaseModule.ensureIndexDatabaseReady(bound.databaseName, "task-assistant:query");
          bound.check();
          indexDb = databaseModule.getIndexDatabase(bound.databaseName);
        } catch {
          bound.check();
          indexDb = undefined;
          indexFailure = true;
        }
        if (name === "query_todo_occurrence_states") {
          const ref = args.taskRef as import("@tau/shared/task-assistant").TaskRef;
          await prepareStateHolidays(
            bound.db,
            ref,
            Number(args.pageSize ?? 50),
            args.cursor as string | undefined
          );
          bound.check();
          return queryOccurrenceStates(
            bound.db,
            ref,
            Number(args.pageSize ?? 50),
            args.cursor as string | undefined
          );
        }
        if (name === "query_task_directories")
          return queryDirectories(bound.db, args.kind as "todo-list" | "calendar", {
            archived: args.archived as boolean | undefined,
            limit: args.pageSize as number | undefined,
            cursor: args.cursor as string | undefined,
          });
        if (name === "get_task_object") {
          if (args.kind === "todo-list" || args.kind === "calendar")
            return readDirectory(bound.db, args.kind, Number(args.id));
          if (args.kind === "event") {
            if (args.occurrenceDate) {
              return readCalendarEventOccurrence(
                bound.db,
                Number(args.id),
                Number(args.createdAt),
                String(args.occurrenceDate)
              );
            }
            const row = bound.db
              .prepare("SELECT create_time FROM calendar_event WHERE id=?")
              .get(args.id) as { create_time: number } | undefined;
            return row && row.create_time === args.createdAt
              ? readCalendarEvent(bound.db, Number(args.id))
              : null;
          }
          try {
            if (!args.taskRef) fail("INVALID_ARGUMENT", "读取待办需要稳定身份");
            const taskRef = args.taskRef as import("@tau/shared/task-assistant").TaskRef;
            assertPluginTaskVisible(bound.db, taskRef);
            if (!args.occurrenceDate) return readTask(bound.db, taskRef);
            await this.prepareHolidays(
              bound.db,
              indexDb,
              String(args.occurrenceDate),
              String(args.occurrenceDate)
            );
            bound.check();
            return readTaskInstance(bound.db, taskRef, String(args.occurrenceDate));
          } catch (error) {
            if (error instanceof TaskAssistantError && error.code === "NOT_FOUND") return null;
            throw error;
          }
        }
        if (
          (name === "query_calendar_events" && args.view !== "stored") ||
          args.view === "occurrences"
        )
          await this.prepareHolidays(bound.db, indexDb, String(args.start), String(args.end));
        bound.check();
        if (name === "query_todos") return queryTasks(bound.db, indexDb, bound.databaseName, args);
        if (name === "query_calendar_events")
          return queryEvents(
            bound.db,
            bound.databaseName,
            args as Parameters<typeof queryEvents>[2],
            indexDb
          );
        const result = queryOperations(bound.db, bound.databaseName, args);
        if (indexFailure) result.warnings.push("文档索引尚未就绪，操作回执不受影响");
        return result;
      }
    );
    ipcMain.handle(
      "task-assistant:preflight",
      (event, name: TaskWriteName, items: TaskInput[], scope: { databaseName?: string }) => {
        if (!(name in TASK_WRITE_SCHEMAS)) fail("INVALID_ARGUMENT", "未知写入工具");
        validateTaskTool(name, { items });
        const { db } = this.bind(event.sender, scope);
        const requests = new Set<string>(),
          targets = new Set<string>();
        for (const item of items) {
          if (requests.has(item.requestId)) fail("INVALID_ARGUMENT", "批量项 requestId 重复");
          requests.add(item.requestId);
          const target = item.taskRef
            ? `${taskKey(item.taskRef)}:${item.occurrence?.seriesId ?? ""}:${item.occurrence?.occurrenceDate ?? ""}`
            : item.eventId
              ? `event:${item.eventId}`
              : item.operationId
                ? `operation:${item.operationId}`
                : null;
          if (target && targets.has(target)) fail("INVALID_ARGUMENT", "同一批次重复操作相同目标");
          if (target) targets.add(target);
        }
        if (name === "delete_todo" || name === "set_todo_completed") {
          for (const item of items) {
            if (item.taskRef?.kind === "todo" && !item.occurrence) {
              const rootId = item.taskRef.todoId;
              const ids = descendantIds(db, rootId).filter(id => id !== rootId);
              if (
                items.some(
                  other => other.taskRef?.kind === "todo" && ids.includes(other.taskRef.todoId)
                )
              )
                fail("INVALID_ARGUMENT", "批次含重叠父子操作，请只保留父项或拆分");
            } else if (item.taskRef?.kind === "document" && name === "delete_todo") {
              const ref = item.taskRef;
              const root = taskNode(readTaskContent(db, ref.contentId, ref.createdAt), ref.taskId);
              if (
                root &&
                items.some(
                  other =>
                    other !== item &&
                    other.taskRef?.kind === "document" &&
                    other.taskRef.contentId === ref.contentId &&
                    !!taskNode([root], other.taskRef.taskId)
                )
              )
                fail("INVALID_ARGUMENT", "批次包含同一正文中重叠的父子删除");
            }
          }
        }
        if (name === "undo_task_operation") {
          const sequence = (item: TaskInput) =>
            (
              db
                .prepare("SELECT rowid AS n FROM task_assistant_operation WHERE id=?")
                .get(item.operationId) as { n: number } | undefined
            )?.n ?? -1;
          return [...items].sort((left, right) => sequence(right) - sequence(left));
        }
        return items;
      }
    );
    ipcMain.handle(
      "task-assistant:write",
      async (
        event,
        name: TaskWriteName,
        item: TaskInput,
        batchId: string,
        conversationKey: string | undefined,
        scope: { databaseName?: string }
      ) => {
        if (!(name in TASK_WRITE_SCHEMAS) || typeof batchId !== "string" || batchId.length > 128)
          fail("INVALID_ARGUMENT", "非法业务操作");
        const { db, databaseName, check } = this.bind(event.sender, scope);
        if (item.occurrence)
          await this.prepareHolidays(
            db,
            databaseModule.getIndexDatabase(databaseName),
            item.occurrence.occurrenceDate,
            item.occurrence.occurrenceDate
          );
        check();
        let preparedContent: Awaited<ReturnType<typeof resolvePluginContent>> | undefined;
        if (
          (name === "create_todo" && item.description) ||
          (name === "update_todo" && item.patch?.ensureDescription) ||
          (name === "create_calendar_event" && item.notes) ||
          (name === "update_calendar_event" && item.patch?.ensureNotes)
        ) {
          const owner = conversationKey?.startsWith("plugin:")
            ? conversationKey.slice(7)
            : undefined;
          const replay =
            owner && (name === "create_calendar_event" || name === "create_todo")
              ? replayPluginCreate(
                  db,
                  owner,
                  item.requestId,
                  item.requestHash ?? revision({ name, input: item })
                )
              : null;
          if (replay) return replay;
          preparedContent = await resolvePluginContent(
            db,
            item.description ?? item.notes,
            DEFAULT_CARD_CONTENT
          );
          check();
        }
        const result = new TaskAssistantEngine(db).execute(
          name,
          item,
          batchId,
          conversationKey,
          preparedContent
        );
        if (result.status === "succeeded" || result.status === "pending") {
          const indexDb = databaseModule.getIndexDatabase(databaseName);
          const contentId =
            item.taskRef?.kind === "document" ? item.taskRef.contentId : item.document?.contentId;
          if (indexDb && contentId) {
            try {
              reindexDocTasks(db, indexDb, [contentId]);
            } catch (error) {
              // 正文写入总线会重试可重建的索引；重试也失败时只有这里知道
              warnThrottled(
                `reindex:${databaseName}:${contentId}`,
                "[doc-tasks] 正文待办重建索引失败",
                error,
                { databaseName, contentId }
              );
            }
          }
          notify(databaseName);
        }
        return result;
      }
    );
    const recover = () => {
      for (const [name, db] of databaseModule.databases) {
        if (!db.open || db.inTransaction) continue;
        try {
          const before = (db.prepare("SELECT total_changes() n").get() as { n: number }).n;
          const engine = new TaskAssistantEngine(db);
          engine.recoverPending();
          engine.prune();
          const day = localDate(Date.now()),
            indexDb = databaseModule.getIndexDatabase(name);
          if (indexDb && this.indexedDays.get(name) !== day) {
            const rows = indexDb
              .prepare("SELECT DISTINCT content_id FROM doc_task_attributes WHERE recurring=1")
              .all() as Array<{ content_id: number }>;
            for (let offset = 0; offset < rows.length; offset += 50)
              reindexDocTasks(
                db,
                indexDb,
                rows.slice(offset, offset + 50).map(row => row.content_id)
              );
            this.indexedDays.set(name, day);
          }
          const links = db
            .prepare(
              "SELECT DISTINCT content_id,content_created_at,task_id FROM doc_task_calendar_link"
            )
            .all() as Array<{ content_id: number; content_created_at: number; task_id: string }>;
          const sources = resolveDocTaskSources(
            db,
            links.map(link => link.content_id)
          );
          db.transaction(() => {
            for (const link of links) {
              const ref = {
                kind: "document" as const,
                contentId: link.content_id,
                createdAt: link.content_created_at,
                taskId: link.task_id,
              };
              const row = db
                .prepare("SELECT 1 FROM content_snapshots WHERE id=? AND create_time=?")
                .get(ref.contentId, ref.createdAt);
              const exists =
                row &&
                sources.has(ref.contentId) &&
                taskNode(readTaskContent(db, ref.contentId, ref.createdAt), ref.taskId);
              syncDocumentSchedules(db, ref, exists ? readDocumentTask(db, ref).title : null);
            }
          })();
          if ((db.prepare("SELECT total_changes() n").get() as { n: number }).n !== before)
            notify(name);
          void this.prepareHolidays(
            db,
            databaseModule.getIndexDatabase(name),
            new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
            new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
          ).catch(() => undefined);
        } catch (error) {
          console.error("[task-assistant] 恢复操作失败", { databaseName: name, error });
        }
      }
    };
    databaseModule.onDatabaseConnected(() => {
      recover();
    });
    onContentWritten(({ dbName, contentId }) => {
      // 正文通知可能发生在事务内，提交后读取最新状态再协调关联安排。
      setTimeout(() => {
        const db = databaseModule.getDatabase(dbName);
        if (!db?.open || db.inTransaction) return;
        const links = db
          .prepare(
            "SELECT DISTINCT content_created_at,task_id FROM doc_task_calendar_link WHERE content_id=?"
          )
          .all(contentId) as Array<{ content_created_at: number; task_id: string }>;
        if (!links.length) return;
        try {
          db.transaction(() => {
            for (const link of links) {
              const ref = {
                kind: "document" as const,
                contentId,
                createdAt: link.content_created_at,
                taskId: link.task_id,
              };
              let title: string | null = null;
              const exists = db
                .prepare("SELECT 1 FROM content_snapshots WHERE id=? AND create_time=?")
                .get(contentId, ref.createdAt);
              if (exists && taskNode(readTaskContent(db, contentId, ref.createdAt), ref.taskId))
                title = readDocumentTask(db, ref).title;
              syncDocumentSchedules(db, ref, title);
            }
          })();
          notify(dbName);
        } catch (error) {
          console.error("[task-assistant] 正文安排联动失败", { dbName, contentId, error });
        }
      }, 0);
    });
    this.timer = setInterval(recover, 60_000);
    this.timer.unref();
    recover();
  }
  private bind(sender: Electron.WebContents, scope: { databaseName?: string }) {
    const win = BrowserWindow.fromWebContents(sender);
    const databaseName = win ? databaseModule.windowToDatabase.get(win.id) : undefined;
    if (
      !win ||
      !databaseName ||
      !scope?.databaseName ||
      databaseModule.formatDatabaseName(scope.databaseName) !==
        databaseModule.formatDatabaseName(databaseName)
    )
      return fail("DATABASE_CHANGED", "数据库已切换，请重新操作");
    const db = databaseModule.getDatabase(databaseName);
    if (!db?.open) return fail("DATABASE_NOT_READY", "数据库尚未就绪");
    const check = () => {
      if (
        sender.isDestroyed() ||
        databaseModule.windowToDatabase.get(win.id) !== databaseName ||
        databaseModule.getDatabase(databaseName) !== db ||
        !db.open
      )
        fail("DATABASE_CHANGED", "数据库连接已变化");
    };
    return { db, databaseName, check };
  }
  private async prepareHolidays(
    db: import("better-sqlite3").Database,
    indexDb: import("better-sqlite3").Database | undefined,
    start: string,
    end: string,
    force = false
  ) {
    const needed =
      force ||
      db.prepare("SELECT 1 FROM todo_recurrence WHERE exclude_holidays=1 LIMIT 1").get() ||
      db
        .prepare(
          "SELECT 1 FROM todo_recurrence_history WHERE json_extract(rule_json,'$.excludeHolidays')=1 LIMIT 1"
        )
        .get() ||
      indexDb
        ?.prepare(
          "SELECT 1 FROM doc_task_attributes WHERE instr(attributes_json,'\"excludeHolidays\":true')>0 LIMIT 1"
        )
        .get();
    if (!needed) return;
    const from = dateTime(start) - 366 * 86_400_000,
      to = dateTime(end);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to - from > 733 * 86_400_000) return;
    const dates: number[] = [];
    for (const day = new Date(from); day.getTime() <= to; day.setDate(day.getDate() + 1))
      dates.push(day.getTime());
    await holidayService.areHolidays(dates);
  }
}
export default new TaskAssistantModule();
