import { getPluginRegistry } from "../services/plugin-workspaces";
import { prepareDurableDocuments, withDurableDocuments } from "./durable-document-lifecycle";
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  getLibraryCatalog,
  libraryExecution,
  libraryRegistry,
} from "../services/library-storage/host";
import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "@/types/database-connection";
import log from "electron-log";
import { recordIpcCall, recordDatabaseCommand } from "./perf-monitor";
import { withPerfTrace } from "./perf-record";
import { isTracedDatabaseCommand, parsePerfTrace } from "../../../shared/perf-diagnostics";
import { executeDatabaseCommand, executeDatabaseCommandWithReads } from "./database-command";
import { createContentAgentCommands } from "./content-runtime/agent/commands";
import { ContentIdentityTable } from "./tables/content-identity";
import { bindContentWriteConnection } from "./content-events";
import { setCommandBroadcastSink, type CommandContext } from "@tau/rpc";
import { Module } from "../types/module";
import { Table, SqliteRow } from "../types/table";
import CardTable from "./tables/card";
import ArticleTable from "./tables/article";
import WhiteboardTable from "./tables/whiteboard";
import ProjectTable from "./tables/project";
import PdfTable from "./tables/pdf";
import DailyNoteTable from "./tables/daily-note";
import DiaryTable from "./tables/diary";
import ChatSessionTable from "./tables/chat-session";
import ChatGroupTable from "./tables/chat-group";
import OperationTable from "./tables/operation";
import StatisticTable from "./tables/statistic";
import VecDocumentTable from "./tables/vec-document";
import FtsTable from "./tables/fts";
import VideoNoteTable from "./tables/video-note";
import VideoSourceTable from "./tables/video-source";
import VideoNoteItemTable from "./tables/video-note-item";
import AudioNoteTable from "./tables/audio-note";
import AudioNoteItemTable from "./tables/audio-note-item";
import ContentTable, { CONTENT_RELEASE_GRACE_MS } from "./tables/content";
import ContentLinkTable from "./tables/content-link";
import ComposeBoardTable from "./tables/compose-board";
import EntitySearchTable from "./tables/entity-search";
import CatalogSearchTable from "./tables/catalog-search";
import WhiteboardContentTable from "./tables/white-board-content";
import DataTableTable from "./tables/data-table";
import DatabaseItemTable from "./tables/database-item";
import ContentImportTable from "./tables/content-import";
import { closeImportTables } from "../services/import-table-stage";
import DataTableQueryTable from "./tables/data-table-query";
import VibeLearningProjectTable from "./tables/vibe-learning-project";
import DataTableViewTable from "./tables/data-table-view";
import TodoGroupTable from "./tables/todo-group";
import TodoItemTable from "./tables/todo-item";
import TodoNoteLinkTable from "./tables/todo-note-link";
import TodoRecurrenceTable from "./tables/todo-recurrence";
import TodoRecurrenceCompletionTable from "./tables/todo-recurrence-completion";
import TodoCalendarMappingTable from "./tables/todo-calendar-mapping";
import TodoCalendarSyncTable from "./tables/todo-calendar-sync";
import PomodoroPresetTable from "./tables/pomodoro-preset";
import PomodoroSessionTable from "./tables/pomodoro-session";
import PomodoroCalendarMappingTable from "./tables/pomodoro-calendar-mapping";
import CalendarGroupTable from "./tables/calendar-group";
import CalendarTable from "./tables/calendar";
import CalendarEventTable from "./tables/calendar-event";
import ItemReminderTable from "./tables/item-reminder";
import WebLinkTable from "./tables/web-link";
import WebClipTable from "./tables/web-clip";
import WebNoteTable from "./tables/web-note";
import WebViewPreferenceTable from "./tables/web-view-preference";
import HomeLayoutTable from "./tables/home-layout";
import WorkspacePreferencesTable from "./tables/workspace-preferences";
import EntityLineageTable from "./tables/entity-lineage";
import ExcerptTable from "./tables/excerpt";
import MaterialTable from "./tables/material";
import FlashcardTable from "./tables/flashcard";
import RandomWalkTable from "./tables/random-walk";
import ResourceSyncBlacklistTable from "./tables/resource-sync-blacklist";
import PublishSelectionTable from "./tables/publish-selection";
import PublishHistoryTable from "./tables/publish-history";
import TranscriptionTable from "./tables/transcription";
import VibeLearningResourceTable from "./tables/vibe-learning-resource";
import VLNoteTable from "./tables/vl-note";
import VLQuizTable from "./tables/vl-quiz";
import PluginDataTable from "./tables/plugin-data";
import PluginEntityTable from "./tables/plugin-entity";
import PluginKvTable from "./tables/plugin-kv";
import PluginRecordTable from "./tables/plugin-records";
import PluginLinkTable from "./tables/plugin-links";
import PluginTransactionTable from "./tables/plugin-transaction";
import PluginElementResourcesTable from "./tables/plugin-element-resources";
import PluginRefsTable from "./tables/plugin-refs";
import PluginReadonlyDataTable from "./tables/plugin-data-readonly";
import { shouldVacuumDatabase } from "./database-maintenance";
import mainContentIndexDBManager, {
  EnsureIndexReadyResult,
  IndexRebuildState,
  IndexRebuildTarget,
} from "./main-content-index-db";
import { loadSqliteVecExtension } from "../utils/sqlite-vec-loader";
import { executeReadOnlySql, type SqlQueryInput } from "./sql-query";
import { assertDatabaseNotSyncing } from "@tau/db-schema/sync";
import { ensureMainSchema } from "./main-schema";
import { broadcastScheduleChange, isScheduleWrite } from "./schedule-changes";
import { broadcastDatabaseChange } from "./database-notifications";
import { OperationPreparationService } from "./database-replication/operation-preparation-service";
import { DesktopReplicaHost } from "./database-replication/host";
import { readReplicaValidation } from "./database-replication/validation";
import { resourceContextForLocation } from "../services/library-storage/resource-context";

export type DatabaseConnectMode = "normal" | "maintenance";
export type DatabaseReconnectSource = "sync_upload_reconnect" | "sync_download_reconnect";
export type DatabaseConnectReason = "connect" | "switch" | "reconnect" | DatabaseReconnectSource;

/** 构造以指定窗口为来源端的命令上下文（排除来源窗口广播） */
function createWindowCommandContext(win: BrowserWindow | null): CommandContext {
  return {
    broadcastOthers: (channel, ...args) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window !== win && !window.isDestroyed()) {
          window.webContents.send(channel, ...args);
        }
      }
    },
    broadcastAll: (channel, ...args) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(channel, ...args);
        }
      }
    },
  };
}

// 数据库调用是主要的 IPC 流量（一次启动上万次），逐条记开始与完成会占满 session 日志：
// 只在耗时超过 SLOW_CALL_MS、超过 HANG_CALL_MS 仍未完成、或失败时留痕，快的交给性能快照
const SLOW_CALL_MS = 1000;
const HANG_CALL_MS = 5000;

function trackDatabaseCall(kind: "调用" | "索引调用", db: string, event: string) {
  const startedAt = Date.now();
  // 界面卡在某个调用上时不必等它结束就能看到卡在哪；
  // 同步阻塞期间定时器走不动，那种情况由完成行补上耗时
  const hang = setTimeout(
    () =>
      log.warn(
        `[database] ${kind}仍在执行: db=${db}, event=${event}, elapsedMs=${Date.now() - startedAt}`
      ),
    HANG_CALL_MS
  );
  hang.unref?.();
  return {
    /** 成功结束：返回耗时，慢调用补一条完成行 */
    done: () => {
      clearTimeout(hang);
      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs >= SLOW_CALL_MS)
        log.info(`[database] 慢${kind}完成: db=${db}, event=${event}, elapsedMs=${elapsedMs}`);
      return elapsedMs;
    },
    /** 失败结束：失败行自带耗时，这里只清理计时 */
    failed: () => {
      clearTimeout(hang);
      return Date.now() - startedAt;
    },
  };
}

interface DatabaseRegistries {
  tables: Table[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 异构事件注册表：any 参数位提供双向变体，具体 handler（含必选参数元组）才能赋入
  eventAndHandlers: Record<string, (db: Database.Database, ...args: any) => unknown>;
  indexEventAndHandlers: Record<
    string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 同 eventAndHandlers：异构索引事件注册表
    (mainDb: Database.Database, indexDb: Database.Database, ...args: any) => unknown
  >;
}

class DatabaseModule implements Module {
  name: string;

  databases: Map<string, Database.Database>;
  windowToDatabase: Map<number, string>;
  // 表与事件的注册表推迟到首次使用再汇总：表模块经索引队列回到本模块，存在静态循环，
  // 模块求值期从表一侧进入时尚未求值完的表是 undefined；首次使用发生在启动后，那时已全部就绪
  private registries: DatabaseRegistries | undefined;
  get tables(): Table[] {
    return this.loadRegistries().tables;
  }
  get eventAndHandlers(): DatabaseRegistries["eventAndHandlers"] {
    return this.loadRegistries().eventAndHandlers;
  }
  get indexEventAndHandlers(): DatabaseRegistries["indexEventAndHandlers"] {
    return this.loadRegistries().indexEventAndHandlers;
  }
  private currentDatabaseName = "";
  /** 普通关库与上传重连保留命令上下文，明确覆盖才使旧任务失效。 */
  private readonly connectionIds = new Map<string, string>();
  private readonly replacedWindows = new Map<number, string>();

  commandConnection(name: string): DatabaseConnection {
    const db = this.getDatabase(name);
    if (!db?.open) throw new Error("资料库尚未连接");
    const key = this.formatDatabaseName(name);
    let connectionId = this.connectionIds.get(key);
    if (!connectionId) {
      connectionId = randomUUID();
      this.connectionIds.set(key, connectionId);
    }
    return { databaseName: name, connectionId };
  }

  async ensureCommandConnection(name: string): Promise<DatabaseConnection> {
    const normalized = this.formatDatabaseName(name);
    const key =
      [...this.databases.keys()].find(
        candidate => this.formatDatabaseName(candidate) === normalized
      ) ?? this.addDbExtension(normalized);
    if (!this.getDatabase(key)?.open) await this.openReadyDatabase(key, "normal");
    return this.commandConnection(this.registeredDatabaseName(key));
  }

  private registeredDatabaseName(name: string): string {
    const normalized = this.formatDatabaseName(name);
    return (
      [...this.databases.keys(), ...this.readyDatabaseTasks.keys()].find(
        candidate => this.formatDatabaseName(candidate) === normalized
      ) ?? name
    );
  }

  private assertCommandConnection(name: string, connectionId: unknown): void {
    if (connectionId !== this.commandConnection(name).connectionId)
      throw new Error("DATABASE_CONNECTION_CHANGED: 原资料库连接已失效，请重新打开后再操作");
  }
  private databaseChangeCallbacks: Array<(dbName: string) => void> = [];
  private hasConnectedDatabase = false;
  private databaseConnectedCallbacks: Array<
    (dbName: string, reason: DatabaseConnectReason) => void
  > = [];
  private indexEnsurePromises: Map<string, Promise<EnsureIndexReadyResult | null>> = new Map();
  private readonly syncReconnectTasks = new Map<string, Promise<void>>();
  private readyDatabaseTasks: Map<string, Promise<Database.Database>> = new Map();
  private databaseWriteCallbacks: Array<(dbName: string, eventName: string) => void> = [];
  private readonly operationPreparation = new OperationPreparationService(() => this.databases);
  private readonly replicaHost = new DesktopReplicaHost(notice => {
    broadcastDatabaseChange("database:replica-committed", notice.databaseName, { ...notice });
    const database = this.databases.get(notice.databaseName);
    if (
      database &&
      notice.tables.some(table =>
        ["contents", "content_documents", "content_document_states"].includes(table)
      )
    )
      void import("./content-runtime/composition")
        .then(({ getLocalContentRuntime }) => {
          if (this.databases.get(notice.databaseName) !== database || !database.open) return;
          return getLocalContentRuntime(notice.databaseName).refreshReplicaContent({
            db: database,
            name: notice.databaseName,
          });
        })
        .catch(error => {
          log.warn("[database-replication] 正文会话合入尚未完成，原输入保留", {
            errorName: error instanceof Error ? error.name : "Error",
          });
        });
    if (
      database &&
      notice.tables.some(table =>
        ["whiteboard_documents", "whiteboard_document_pages", "white_board_contents"].includes(
          table
        )
      )
    )
      void import("./whiteboard-documents")
        .then(async ({ default: host }) => {
          const boards = await host.forLibrary(notice.databaseName);
          if (
            this.databases.get(notice.databaseName) !== database ||
            !database.open ||
            !boards.sessions
          )
            return;
          return boards.sessions.refreshReplica(notice.databaseName);
        })
        .then(results => {
          const failed = results?.filter(result => result.status === "failed");
          if (failed?.length)
            log.warn("[database-replication] 白板会话保留待处理输入", { documents: failed.length });
        })
        .catch(error =>
          log.warn("[database-replication] 白板会话合入尚未完成，原输入保留", {
            errorName: error instanceof Error ? error.name : "Error",
          })
        );
  });

  replicaIncludes(name: string, table: string): boolean {
    return this.replicaHost.includes(name, table);
  }
  replicaResourceContext(name: string) {
    return resourceContextForLocation(libraryRegistry.location(name));
  }
  importReplicaResource(name: string, path: string, check: () => void) {
    return this.replicaHost.importResource(name, path, check);
  }
  resolveReplicaResource(name: string, reference: string, check: () => void = () => undefined) {
    return this.replicaHost.resolveResource(name, reference, check);
  }

  /** 渲染进程发起的数据库写命令提交成功后回调（索引调度等据此感知内容变化） */
  onDatabaseWrite(callback: (dbName: string, eventName: string) => void): () => void {
    this.databaseWriteCallbacks.push(callback);
    return () => {
      this.databaseWriteCallbacks = this.databaseWriteCallbacks.filter(cb => cb !== callback);
    };
  }

  /** 不经 eventAndHandlers 的写入（如自有 IPC 的模块）提交后，补发写事件给订阅方 */
  notifyExternalWrite(eventName: string, dbName = this.getCurrentDatabaseName()): void {
    if (dbName) this.notifyDatabaseWrite(dbName, eventName);
  }

  private notifyDatabaseWrite(dbName: string, eventName: string): void {
    if (isScheduleWrite(eventName)) broadcastScheduleChange(dbName);
    if (/^vl-quiz:(create|update|delete)(-|$)/.test(eventName)) {
      broadcastDatabaseChange("vl-quiz:changed", dbName);
    }
    for (const cb of this.databaseWriteCallbacks) {
      try {
        cb(dbName, eventName);
      } catch (error) {
        log.warn(`[database] write callback failed: event=${eventName}`, error);
      }
    }
  }

  private openReadOnlyDatabase(name: string): Database.Database {
    const dbPath = libraryRegistry.databasePath(name);
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  }

  getDatabase(name: string): Database.Database | undefined {
    return this.databases.get(this.registeredDatabaseName(name));
  }

  getCurrentDatabase(): Database.Database | undefined {
    return this.getDatabase(this.currentDatabaseName);
  }

  getCurrentDatabaseName(): string {
    return this.currentDatabaseName;
  }

  getIndexDatabase(name: string): Database.Database | undefined {
    name = this.registeredDatabaseName(name);
    try {
      return mainContentIndexDBManager.getDatabase(name);
    } catch (error) {
      log.error("[database] getIndexDatabase failed:", error);
      return undefined;
    }
  }

  getCurrentIndexDatabase(): Database.Database | undefined {
    return this.getIndexDatabase(this.currentDatabaseName);
  }

  getIndexRebuildState(name: string, target: IndexRebuildTarget = "aggregate"): IndexRebuildState {
    return mainContentIndexDBManager.getRebuildState(name, target);
  }

  setIndexRebuildState(
    name: string,
    state: IndexRebuildState,
    target: IndexRebuildTarget = "aggregate"
  ) {
    mainContentIndexDBManager.setRebuildState(name, state, target);
  }

  onDatabaseChange(callback: (dbName: string) => void): () => void {
    this.databaseChangeCallbacks.push(callback);
    return () => {
      this.databaseChangeCallbacks = this.databaseChangeCallbacks.filter(cb => cb !== callback);
    };
  }

  onDatabaseConnected(
    callback: (dbName: string, reason: DatabaseConnectReason) => void
  ): () => void {
    this.databaseConnectedCallbacks.push(callback);
    return () => {
      this.databaseConnectedCallbacks = this.databaseConnectedCallbacks.filter(
        cb => cb !== callback
      );
    };
  }

  private notifyDatabaseChange(dbName: string): void {
    this.databaseChangeCallbacks.forEach(cb => cb(dbName));
  }

  private notifyDatabaseConnected(dbName: string, reason: DatabaseConnectReason): void {
    if (reason === "sync_download_reconnect")
      for (const [id, name] of this.replacedWindows) {
        if (name !== dbName) continue;
        if (!this.windowToDatabase.has(id)) this.windowToDatabase.set(id, name);
      }
    for (const cb of this.databaseConnectedCallbacks) {
      try {
        cb(dbName, reason);
      } catch (error) {
        log.warn("[database] 连接通知失败", error);
      }
    }
    if (reason === "sync_download_reconnect")
      broadcastDatabaseChange("database:sync-reconnected", dbName, {
        connectionId: this.commandConnection(dbName).connectionId,
      });
  }

  constructor() {
    this.name = "database";
    this.databases = new Map();
    this.windowToDatabase = new Map();
  }

  private loadRegistries(): DatabaseRegistries {
    if (this.registries) return this.registries;
    const tables = [
      ContentTable,
      WhiteboardContentTable,
      WhiteboardTable,
      CardTable,
      ArticleTable,
      ProjectTable,
      PdfTable,
      DailyNoteTable,
      DiaryTable,
      ChatGroupTable,
      ChatSessionTable,
      OperationTable,
      StatisticTable,
      VideoNoteItemTable,
      VideoNoteTable,
      VideoSourceTable,
      AudioNoteItemTable,
      AudioNoteTable,
      ContentLinkTable,
      ComposeBoardTable,
      EntitySearchTable,
      CatalogSearchTable,
      DataTableTable,
      DatabaseItemTable,
      ContentImportTable,
      DataTableQueryTable,
      DataTableViewTable,
      TodoGroupTable,
      TodoItemTable,
      TodoNoteLinkTable,
      TodoRecurrenceTable,
      TodoRecurrenceCompletionTable,
      TodoCalendarMappingTable,
      PomodoroPresetTable,
      PomodoroSessionTable,
      PomodoroCalendarMappingTable,
      CalendarGroupTable, // 必须在 TodoCalendarSyncTable 和 PomodoroSessionTable 之前
      CalendarTable,
      CalendarEventTable,
      ItemReminderTable,
      TodoCalendarSyncTable, // 移到 CalendarGroupTable 之后
      WebLinkTable,
      WebClipTable,
      WebNoteTable,
      WebViewPreferenceTable,
      HomeLayoutTable,
      WorkspacePreferencesTable,
      EntityLineageTable,
      ExcerptTable,
      MaterialTable,
      FlashcardTable,
      RandomWalkTable,
      ResourceSyncBlacklistTable,
      PublishSelectionTable,
      PublishHistoryTable,
      TranscriptionTable,
      VibeLearningProjectTable,
      VibeLearningResourceTable,
      VLNoteTable,
      VLQuizTable,
      PluginDataTable,
      PluginEntityTable,
      PluginKvTable,
      PluginRecordTable,
      PluginLinkTable,
      PluginTransactionTable,
      PluginElementResourcesTable,
      PluginRefsTable,
      PluginReadonlyDataTable,
    ] as unknown as Table[];
    const eventAndHandlers = tables.reduce(
      (acc, table) => {
        const events = table.getListenEvents();
        return {
          ...acc,
          ...events,
        };
      },
      createContentAgentCommands(
        async () => (await import("./content-runtime/composition")).getLocalContentRuntime().agent
      ) as DatabaseRegistries["eventAndHandlers"]
    );
    return (this.registries = {
      tables,
      eventAndHandlers,
      indexEventAndHandlers: {
        ...FtsTable.getListenEvents(),
        ...VecDocumentTable.getListenEvents(),
      },
    });
  }

  formatDatabaseName(databaseName: string) {
    let newDatabaseName = databaseName;
    // 如果以 .db 结尾，则去掉
    if (databaseName.endsWith(".db")) {
      newDatabaseName = databaseName.slice(0, -3);
    }
    return newDatabaseName;
  }

  addDbExtension(databaseName: string) {
    let newDatabaseName = databaseName;
    // 如果没有 .db 结尾，则加上
    if (!databaseName.endsWith(".db")) {
      newDatabaseName = `${databaseName}.db`;
    }
    return newDatabaseName;
  }

  openDatabase(name: string, mode: DatabaseConnectMode = "maintenance", allowOwnedSync = false) {
    const startedAt = Date.now();
    const dbPath = libraryRegistry.databasePath(name);
    assertDatabaseNotSyncing(dbPath, allowOwnedSync);
    log.info(`[database] openDatabase start: db=${name}, mode=${mode}, dbPath=${dbPath}`);

    const openStartAt = Date.now();
    const database = new Database(dbPath, { fileMustExist: true });
    // 失败时配合最后一条 done 日志定位卡在哪一步
    let step = "sqlite-open";
    try {
      if (!database) throw new Error("No database found");
      const location = libraryRegistry.location(name);
      if (location.sourceId) {
        const hasIdentity = database
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_identity'")
          .get();
        if (!hasIdentity || ContentIdentityTable.library(database)?.sourceId !== location.sourceId)
          throw new Error("DATABASE_IDENTITY_CHANGED: 原位置的资料库身份已变化，不能接管或覆盖");
      }
      log.info(
        `[database] openDatabase sqlite open done: db=${name}, elapsedMs=${Date.now() - openStartAt}`
      );

      const extensionStartAt = Date.now();
      step = "load-sqlite-vec";
      loadSqliteVecExtension(database);
      log.info(
        `[database] openDatabase load sqlite-vec done: db=${name}, elapsedMs=${Date.now() - extensionStartAt}`
      );

      const vecVersionStartAt = Date.now();
      const { vec_version } = database
        .prepare("select vec_version() as vec_version;")
        .get() as SqliteRow;

      log.info(
        `[database] openDatabase vec_version read: db=${name}, vec_version=${vec_version}, elapsedMs=${Date.now() - vecVersionStartAt}`
      );

      const schemaStartAt = Date.now();
      step = "main-schema";
      ensureMainSchema(database);
      log.info(
        `[database] openDatabase main schema done: db=${name}, elapsedMs=${Date.now() - schemaStartAt}`
      );

      if (mode === "maintenance") {
        const maintenanceStartAt = Date.now();
        step = "maintenance";
        TodoGroupTable.ensureSystemGroups(database);
        DiaryTable.ensureDefaultTagSettings(database);
        TodoCalendarSyncTable.ensureTodoCalendars(database);
        try {
          TodoCalendarSyncTable.cleanupOrphanedEvents(database);
        } catch (error) {
          log.error("[database] 清理孤立日历事件失败:", error);
        }
        try {
          // 表回收先于正文回收：表按实际引用复活时 retain 正文，能救回同批待回收正文。
          const collectedTables = DataTableTable.collectPendingTables(database, {
            now: Date.now(),
            graceMs: CONTENT_RELEASE_GRACE_MS,
          });
          if (collectedTables > 0)
            log.info(`[database] 回收超宽限期数据表: db=${name}, count=${collectedTables}`);
        } catch (error) {
          log.error("[database] 回收待释放数据表失败:", error);
        }
        // 旧版本曾按本机安装清单标记数据；资料库可能仍在其他设备使用。
        database.transaction(() => {
          database
            .prepare(
              "UPDATE plugin_entities SET orphaned_time=NULL WHERE orphaned_time IS NOT NULL"
            )
            .run();
          database
            .prepare("UPDATE plugin_records SET orphaned_time=NULL WHERE orphaned_time IS NOT NULL")
            .run();
        })();
        try {
          // 白板页回收会释放页内嵌入的正文，排在正文回收之前
          const purgedPages = WhiteboardContentTable.collectPendingReleases(database, {
            now: Date.now(),
            graceMs: CONTENT_RELEASE_GRACE_MS,
          });
          if (purgedPages > 0)
            log.info(`[database] 回收超宽限期白板页: db=${name}, count=${purgedPages}`);
        } catch (error) {
          log.error("[database] 回收待释放白板页失败:", error);
        }
        try {
          const purgedContents = ContentTable.collectPendingReleases(database, {
            now: Date.now(),
            graceMs: CONTENT_RELEASE_GRACE_MS,
          });
          if (purgedContents > 0)
            log.info(`[database] 回收超宽限期正文: db=${name}, count=${purgedContents}`);
        } catch (error) {
          log.error("[database] 回收待释放正文失败:", error);
        }
        StatisticTable.doStatistic(database);
        log.info(
          `[database] openDatabase maintenance done: db=${name}, tableCount=${this.tables.length}, elapsedMs=${Date.now() - maintenanceStartAt}`
        );

        const pageCount = Number(database.pragma("page_count", { simple: true }));
        const freelistCount = Number(database.pragma("freelist_count", { simple: true }));
        const pageSize = Number(database.pragma("page_size", { simple: true }));
        if (shouldVacuumDatabase({ pageCount, freelistCount, pageSize })) {
          try {
            const vacuumStartAt = Date.now();
            database.exec("VACUUM");
            database.pragma("wal_checkpoint(TRUNCATE)");
            log.info(
              `[database] openDatabase vacuum done: db=${name}, reclaimedPages=${freelistCount}, elapsedMs=${Date.now() - vacuumStartAt}`
            );
          } catch (error) {
            console.error(`[database] openDatabase vacuum 失败: db=${name}`, error);
          }
        }
      }

      log.info(
        `[database] openDatabase done: db=${name}, mode=${mode}, totalElapsedMs=${Date.now() - startedAt}`
      );

      return database;
    } catch (error) {
      log.error(
        `[database] openDatabase 失败: db=${name}, mode=${mode}, step=${step}, elapsedMs=${Date.now() - startedAt}`,
        error
      );
      database.close();
      throw error;
    }
  }

  forceCheckpoint(name: string) {
    const db = this.getDatabase(name);
    if (!db) return false;
    const indexDb = mainContentIndexDBManager.getExistingDatabase(name);

    try {
      const {
        busy,
        log: frames,
        checkpointed,
      } = (
        db.pragma("wal_checkpoint(FULL)") as {
          busy: number;
          log: number;
          checkpointed: number;
        }[]
      )[0];
      if (busy !== 0) throw new Error("存在未释放的数据库锁");
      if (checkpointed < frames) throw new Error("WAL 文件未完全合并");
      if (indexDb) {
        const indexCheckpoint = (
          indexDb.pragma("wal_checkpoint(FULL)") as {
            busy: number;
            log: number;
            checkpointed: number;
          }[]
        )[0];
        if (indexCheckpoint?.busy !== 0) {
          throw new Error("索引数据库存在未释放的数据库锁");
        }
        if (indexCheckpoint?.checkpointed < indexCheckpoint?.log) {
          throw new Error("索引数据库 WAL 文件未完全合并");
        }
      }
      return true;
    } catch (err) {
      // @ts-ignore
      log.error("检查点执行失败:", err.message);
      return false;
    }
  }

  ensureIndexDatabaseReady(
    name: string,
    reason = "unspecified"
  ): Promise<EnsureIndexReadyResult | null> {
    name = this.registeredDatabaseName(name);
    const existing = this.indexEnsurePromises.get(name);
    if (existing) {
      log.info(`[database] index ensureReady reuse in-flight task: db=${name}, reason=${reason}`);
      return existing;
    }

    log.info(`[database] index ensureReady enqueue: db=${name}, reason=${reason}`);

    const task = new Promise<EnsureIndexReadyResult | null>((resolve, reject) => {
      setImmediate(() => {
        log.info(`[database] index ensureReady task start: db=${name}, reason=${reason}`);
        const database = this.getDatabase(name);
        if (!database) {
          log.warn(
            `[database] index ensure skipped: db=${name}, reason=${reason}, main database missing`
          );
          this.indexEnsurePromises.delete(name);
          resolve(null);
          return;
        }

        const ensureStartAt = Date.now();
        try {
          const ensureResult = mainContentIndexDBManager.ensureReady(name);
          log.info(
            `[database] index ensureReady done: db=${name}, reason=${reason}, rebuildState=${ensureResult.rebuildState}, elapsedMs=${Date.now() - ensureStartAt}`
          );
          resolve(ensureResult);
        } catch (error) {
          log.error(`[database] index ensureReady failed: db=${name}, reason=${reason}`, error);
          reject(error);
        } finally {
          this.indexEnsurePromises.delete(name);
        }
      });
    });

    this.indexEnsurePromises.set(name, task);
    return task;
  }

  warmIndexDatabaseInBackground(name: string, reason: string) {
    void this.ensureIndexDatabaseReady(name, reason).catch(() => {
      // 已在 ensureIndexDatabaseReady 内记录日志
    });
  }

  private openReadyDatabase(name: string, mode: DatabaseConnectMode, allowOwnedSync = false) {
    name = this.registeredDatabaseName(name);
    const open = this.getDatabase(name);
    if (open?.open) return Promise.resolve(open);
    const pending = this.readyDatabaseTasks.get(name);
    if (pending) return pending;
    const task = Promise.resolve()
      .then(async () => {
        (await import("./content-runtime/composition")).getLocalContentRuntime(name);
        await (await import("./whiteboard-documents")).default.forLibrary(name);
        const database = this.openDatabase(
          name,
          this.replicaHost.joining(name) ? "normal" : mode,
          allowOwnedSync
        );
        try {
          const key = this.formatDatabaseName(name);
          const connectionId = this.connectionIds.get(key) ?? randomUUID();
          this.connectionIds.set(key, connectionId);
          const managed = await this.replicaHost.open(name, database, {
            databaseName: name,
            connectionId,
          });
          bindContentWriteConnection(managed, name);
          this.databases.set(name, managed);
          // 先交付本机连接，再启动网络；离线不把资料库保持在加载状态。
          void this.replicaHost.start(name).catch(error => {
            log.warn("[database-replication] 首轮传输暂未完成，本机队列保留", {
              databaseName: name,
              errorName: error instanceof Error ? error.name : "Error",
            });
          });
          return managed;
        } catch (error) {
          if (database.open) database.close();
          throw error;
        }
      })
      .finally(() => {
        this.readyDatabaseTasks.delete(name);
      });
    this.readyDatabaseTasks.set(name, task);
    return task;
  }

  async reconnectForSync(name: string, source: DatabaseReconnectSource) {
    name = this.registeredDatabaseName(name);
    if (this.replicaHost.configured(name)) throw new Error("增量同步资料库不能使用整库替换重连");
    const key = JSON.stringify([this.formatDatabaseName(name), source]);
    const pending = this.syncReconnectTasks.get(key);
    if (pending) return pending;
    const task = withDurableDocuments({ databaseName: name, reason: "database-sync" }, async () => {
      log.info(`[database] reconnectForSync: db=${name}, source=${source}`);
      if (source === "sync_download_reconnect") await getPluginRegistry().invalidateChanges(name);
      const existingSync = this.databases.get(name);
      if (existingSync) {
        closeImportTables(existingSync);
        existingSync.close();
        this.databases.delete(name);
        await mainContentIndexDBManager.closeDatabase(name);
      }
      await this.openReadyDatabase(
        name,
        source === "sync_download_reconnect" ? "maintenance" : "normal",
        true
      );
      this.warmIndexDatabaseInBackground(name, "connect_or_reconnect");
      this.notifyDatabaseConnected(name, source);
      this.hasConnectedDatabase = true;
    }).finally(() => this.syncReconnectTasks.delete(key));
    this.syncReconnectTasks.set(key, task);
    return task;
  }

  async closeForSync(name: string, replace = false) {
    name = this.registeredDatabaseName(name);
    if (replace && this.replicaHost.configured(name))
      throw new Error("增量同步资料库需要显式分支恢复，不能覆盖原队列");
    const drain = await prepareDurableDocuments({
      databaseName: name,
      reason: "database-sync",
      replace,
    });
    try {
      if (replace) await getPluginRegistry().invalidateChanges(name);
      const db = this.databases.get(name);
      const { captureLibraryHistory } = await import("./content-runtime/library-history");
      const { withLocalHistoryStore } = await import("./content-runtime/composition");
      if (!db) {
        const path = libraryRegistry.databasePath(name);
        if (existsSync(path)) {
          const library = new Database(path, { fileMustExist: true });
          try {
            ensureMainSchema(library);
            withLocalHistoryStore(
              store => captureLibraryHistory(library, store, undefined, replace),
              name
            );
          } finally {
            library.close();
          }
        }
        drain.commit();
        return;
      }
      withLocalHistoryStore(store => captureLibraryHistory(db, store, undefined, replace), name);
      if (!this.forceCheckpoint(name)) throw new Error("数据库仍在使用，不能安全关闭和同步");
      closeImportTables(db);
      await this.replicaHost.close(name);
      if (db.open) db.close();
      this.databases.delete(name);
      if (replace) this.connectionIds.delete(this.formatDatabaseName(name));
      this.indexEnsurePromises.delete(name);
      await mainContentIndexDBManager.closeDatabase(name);
      for (const [id, dbName] of this.windowToDatabase)
        if (dbName === name) {
          if (replace) this.replacedWindows.set(id, name);
          this.windowToDatabase.delete(id);
        }
      drain.commit();
    } catch (error) {
      drain.rollback();
      throw error;
    }
  }

  async init() {
    const validation = readReplicaValidation();
    if (validation) this.replicaHost.register(validation.database, validation.registration);
    ipcMain.handle("database-replica:status", (_event, name: string) =>
      this.replicaHost.status(name)
    );
    this.operationPreparation.start();
    // 无来源上下文（联动调用链）的全广播出口，须早于任何命令调用装配
    setCommandBroadcastSink((channel, args) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(channel, ...args);
        }
      }
    });

    const connectDatabase = async (
      event: IpcMainInvokeEvent,
      name: string,
      force?: boolean,
      mode?: DatabaseConnectMode,
      source?: DatabaseReconnectSource
    ) => {
      name = this.registeredDatabaseName(name);
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const previousName = ownerWindow ? this.windowToDatabase.get(ownerWindow.id) : undefined;
      const restoring = ownerWindow && this.replacedWindows.get(ownerWindow.id) === name;
      const run = async () => {
        const connectMode: DatabaseConnectMode = mode === "normal" ? "normal" : "maintenance";
        const dbPath = libraryRegistry.databasePath(name);
        const existedBeforeConnect = this.databases.has(name);

        // 检测数据库切换
        const oldDbName = this.currentDatabaseName;
        const dbChanged = oldDbName !== name && !restoring;

        if (force && source !== "sync_upload_reconnect")
          await getPluginRegistry().invalidateChanges(name);
        if (!this.databases.has(name) || force) {
          log.info(
            `[database] create-or-connect-database start: db=${name}, dbPath=${dbPath}, force=${Boolean(force)}, mode=${connectMode}`
          );
          if (this.databases.has(name)) {
            await this.replicaHost.close(name);
            const existing = this.databases.get(name);
            if (existing?.open) {
              closeImportTables(existing);
              existing.close();
            }
            this.databases.delete(name);
            await mainContentIndexDBManager.closeDatabase(name);
          }
          await this.openReadyDatabase(
            name,
            connectMode,
            source === "sync_upload_reconnect" || source === "sync_download_reconnect"
          );
        }

        name = this.registeredDatabaseName(name);
        const database = this.getDatabase(name);
        if (!database) {
          throw new Error(`No database found after connect: ${name}`);
        }

        const ensureMode = existedBeforeConnect && !force ? "warm_recheck" : "connect_or_reconnect";
        log.info(
          `[database] create-or-connect-database index ensureReady scheduled: db=${name}, mode=${ensureMode}`
        );
        this.warmIndexDatabaseInBackground(name, ensureMode);

        if (connectMode === "maintenance" && (!existedBeforeConnect || force)) {
          const checkpointStartAt = Date.now();
          const checkpointOk = this.forceCheckpoint(name);
          log.info(
            `[database] create-or-connect-database checkpoint result: db=${name}, success=${checkpointOk}, elapsedMs=${Date.now() - checkpointStartAt}`
          );
        }

        const sender = event.sender;
        const win = BrowserWindow.fromWebContents(sender);
        if (win) {
          this.windowToDatabase.set(win.id, name);
          this.replacedWindows.delete(win.id);
        }

        let connectReason: DatabaseConnectReason | null = null;
        if (source) {
          connectReason = source;
        } else if (!this.hasConnectedDatabase) {
          connectReason = "connect";
        } else if (dbChanged) {
          connectReason = "switch";
        } else if (force) {
          connectReason = "reconnect";
        } else if (!existedBeforeConnect) {
          connectReason = "connect";
        }

        if (connectReason) {
          if (!restoring) this.currentDatabaseName = name;
          if (dbChanged) {
            log.info(`Database changed from ${oldDbName} to ${name}`);
            this.notifyDatabaseChange(name);
          }
          this.notifyDatabaseConnected(name, connectReason);
          this.hasConnectedDatabase = true;
        }
        return this.commandConnection(name);
      };
      const connect = () =>
        force && this.databases.has(name)
          ? withDurableDocuments(
              {
                databaseName: name,
                reason: source ? "database-sync" : "database-change",
              },
              run
            )
          : run();
      if (previousName && previousName !== name)
        return withDurableDocuments(
          { databaseName: previousName, windowId: ownerWindow?.id, reason: "database-change" },
          connect
        );
      return connect();
    };

    ipcMain.handle(
      "create-or-connect-database",
      async (
        event,
        name,
        force?: boolean,
        mode?: DatabaseConnectMode,
        source?: DatabaseReconnectSource
      ) => {
        await (await getLibraryCatalog()).read();
        const location = libraryRegistry.location(name);
        return libraryExecution.run(location.name, location.locationId, () =>
          connectDatabase(event, location.name, force, mode, source)
        );
      }
    );

    ipcMain.handle(
      "reconnect-database-fast",
      async (event, name, source?: DatabaseReconnectSource) => {
        const location = libraryRegistry.location(name);
        return libraryExecution.run(location.name, location.locationId, () =>
          connectDatabase(event, location.name, true, "normal", source)
        );
      }
    );

    ipcMain.handle("force-checkpoint", async (_event, name) => {
      return this.forceCheckpoint(name);
    });

    ipcMain.handle(
      "sql-query",
      async (event, input: SqlQueryInput, scope?: { toolDatabaseName?: string }) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) throw new Error("No window found");
        const toolDatabaseName = scope?.toolDatabaseName;
        const dbName = toolDatabaseName
          ? [...this.databases.keys()].find(
              name => this.formatDatabaseName(name) === this.formatDatabaseName(toolDatabaseName)
            )
          : this.windowToDatabase.get(win.id);
        if (!dbName || !this.getDatabase(dbName)) {
          return {
            error: {
              code: "SQL_EXECUTION_ERROR",
              message: "当前没有已连接的数据库。",
              hint: "请先连接一个数据库后重试。",
            },
          };
        }
        const readOnlyDb = this.openReadOnlyDatabase(dbName);
        try {
          return { result: executeReadOnlySql(readOnlyDb, input) };
        } catch (error) {
          console.warn(`[database] 只读 SQL 查询执行失败: db=${dbName}`, error);
          return {
            error: {
              code: (error as { code?: string }).code ?? "SQL_EXECUTION_ERROR",
              message: error instanceof Error ? error.message : "SQL 查询执行失败。",
              hint: (error as { hint?: string }).hint,
            },
          };
        } finally {
          readOnlyDb.close();
        }
      }
    );

    Object.keys(this.eventAndHandlers).forEach(eventName => {
      ipcMain.handle(eventName, async (event, ...args) => {
        if (event.senderFrame?.isDestroyed()) throw new Error("资料库窗口已重新加载");
        const sender = event.sender;
        const win = BrowserWindow.fromWebContents(sender);
        if (!win) throw new Error("No window found");

        const scope = args.at(-1);
        const perfTrace = isTracedDatabaseCommand(eventName)
          ? parsePerfTrace(scope?.perfTrace)
          : undefined;
        if (!this.windowToDatabase.has(win.id)) throw new Error("资料库窗口尚未连接");
        const explicit =
          scope && typeof scope.toolDatabaseName === "string" ? scope.toolDatabaseName : undefined;
        const trackReads = explicit !== undefined && scope?.databaseReadTracking === 1;
        if (explicit !== undefined || perfTrace) args.pop();
        const dbName = explicit
          ? [...this.databases.keys()].find(
              name => this.formatDatabaseName(name) === this.formatDatabaseName(explicit)
            )
          : this.windowToDatabase.get(win.id);
        if (!dbName) throw new Error("No database name found");
        if (explicit !== undefined)
          this.assertCommandConnection(dbName, scope.toolDatabaseConnection);

        const db = this.getDatabase(dbName);
        if (!db) throw new Error("No database found");
        const readConnection = trackReads ? this.commandConnection(dbName) : undefined;

        const call = trackDatabaseCall("调用", dbName, eventName);
        try {
          const res = await withPerfTrace(
            perfTrace,
            {
              pid: process.pid,
              type: "main",
              windowId: win.id,
              webContentsId: sender.id,
            },
            () =>
              libraryExecution.run(dbName, libraryRegistry.location(dbName).locationId, () => {
                const handler = this.eventAndHandlers[eventName];
                if (!readConnection)
                  return executeDatabaseCommand(
                    db,
                    handler,
                    db,
                    ...args,
                    createWindowCommandContext(win)
                  );
                return executeDatabaseCommandWithReads(
                  db,
                  readConnection,
                  handler,
                  db,
                  ...args,
                  createWindowCommandContext(win)
                );
              })
          );
          const elapsedMs = call.done();
          withPerfTrace(
            perfTrace,
            {
              pid: process.pid,
              type: "main",
              windowId: win.id,
              webContentsId: sender.id,
            },
            () => recordDatabaseCommand(dbName, eventName, elapsedMs, true)
          );
          // database 事件是主要 IPC 流量，计入速率统计供洪水检测（聚焦刷新风暴等）
          recordIpcCall(eventName, elapsedMs, true);
          this.notifyDatabaseWrite(dbName, eventName);
          return res;
        } catch (e) {
          const elapsedMs = call.failed();
          withPerfTrace(
            perfTrace,
            {
              pid: process.pid,
              type: "main",
              windowId: win.id,
              webContentsId: sender.id,
            },
            () => recordDatabaseCommand(dbName, eventName, elapsedMs, false)
          );
          recordIpcCall(eventName, elapsedMs, false);
          log.error(
            `[database] event failed: db=${dbName}, event=${eventName}, elapsedMs=${elapsedMs}`,
            e
          );
          throw e;
        }
      });
    });

    const readOnlyIndexEvents = new Set([
      "search-hybrid-content",
      "fts-search-content",
      "fts-check-index-exists",
      "get-all-fts-results",
      "vec-document-search-content",
      "vec-document-check-index-exists",
      "get-all-vec-document-results",
    ]);

    Object.keys(this.indexEventAndHandlers).forEach(eventName => {
      ipcMain.handle(eventName, async (event, ...args) => {
        const sender = event.sender;
        const win = BrowserWindow.fromWebContents(sender);
        if (!win) throw new Error("No window found");

        const scope = args.at(-1);
        const explicit =
          typeof scope?.toolDatabaseName === "string" ? scope.toolDatabaseName : undefined;
        if (explicit !== undefined) args.pop();
        const dbName = explicit
          ? [...this.databases.keys()].find(
              name => this.formatDatabaseName(name) === this.formatDatabaseName(explicit)
            )
          : this.windowToDatabase.get(win.id);
        if (!dbName) throw new Error("No database name found");
        if (explicit !== undefined)
          this.assertCommandConnection(dbName, scope.toolDatabaseConnection);

        const mainDb = this.getDatabase(dbName);
        if (!mainDb) throw new Error("No main database found");
        const readConnection =
          explicit !== undefined && scope?.databaseReadTracking === 1
            ? this.commandConnection(dbName)
            : undefined;

        await this.ensureIndexDatabaseReady(dbName, `ipc:${eventName}`);

        if (this.getDatabase(dbName) !== mainDb || !mainDb.open)
          throw new Error("DATABASE_CONNECTION_CHANGED: 原资料库连接已失效");

        const indexDb = this.getIndexDatabase(dbName);
        if (!indexDb) throw new Error("No index database found");

        const call = trackDatabaseCall("索引调用", dbName, eventName);
        if (readOnlyIndexEvents.has(eventName)) {
          try {
            const res = await libraryExecution.run(
              dbName,
              libraryRegistry.location(dbName).locationId,
              () =>
                this.indexEventAndHandlers[eventName](
                  mainDb,
                  indexDb,
                  ...args,
                  createWindowCommandContext(win)
                )
            );
            const elapsedMs = call.done();
            recordDatabaseCommand(dbName, eventName, elapsedMs, true);
            recordIpcCall(eventName, elapsedMs, true);
            if (readConnection)
              return {
                databaseReadTracking: 1,
                receipt: { ...readConnection, tables: null },
                value: res,
              };
            return res;
          } catch (e) {
            const elapsedMs = call.failed();
            recordDatabaseCommand(dbName, eventName, elapsedMs, false);
            recordIpcCall(eventName, elapsedMs, false);
            log.error(
              `[database] index event failed: db=${dbName}, event=${eventName}, elapsedMs=${elapsedMs}`,
              e
            );
            throw e;
          }
        }

        try {
          const res = await libraryExecution.run(
            dbName,
            libraryRegistry.location(dbName).locationId,
            () =>
              executeDatabaseCommand(
                indexDb,
                this.indexEventAndHandlers[eventName],
                mainDb,
                indexDb,
                ...args,
                createWindowCommandContext(win)
              )
          );
          const elapsedMs = call.done();
          recordDatabaseCommand(dbName, eventName, elapsedMs, true);
          recordIpcCall(eventName, elapsedMs, true);
          if (readConnection)
            return {
              databaseReadTracking: 1,
              receipt: { ...readConnection, tables: null },
              value: res,
            };
          return res;
        } catch (e) {
          const elapsedMs = call.failed();
          recordDatabaseCommand(dbName, eventName, elapsedMs, false);
          recordIpcCall(eventName, elapsedMs, false);
          log.error(
            `[database] index event failed: db=${dbName}, event=${eventName}, elapsedMs=${elapsedMs}`,
            e
          );
          throw e;
        }
      });
    });

    ipcMain.handle("close-database", (_event, name, replace?: boolean) =>
      this.closeForSync(name, replace === true)
    );

    ipcMain.handle("close-all-database", async () =>
      withDurableDocuments({ reason: "database-change" }, async () => {
        for (const [name, database] of this.databases) {
          closeImportTables(database);
          await this.replicaHost.close(name);
          if (database.open) database.close();
          this.databases.delete(name);
          this.indexEnsurePromises.delete(name);
        }
        await mainContentIndexDBManager.closeAll();
        this.windowToDatabase.clear();
      })
    );

    ipcMain.handle("get-database-path", (_, name) => {
      return libraryRegistry.databasePath(name);
    });
  }
}

export default new DatabaseModule();
