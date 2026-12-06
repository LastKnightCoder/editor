/**
 * 主题与全局层 AI 洞见、项目回顾的后台调度与 IPC（KL-062 / KL-065）。
 *
 * 后台：连库 2 分钟后、每 30 分钟、项目有改动（归档）半分钟后检查一次；地图过时先重算，
 * 元信息覆盖率够了才按变化量分析主题，再写到期的项目回顾。点「AI 洞见」/「回顾」时立即做。
 * 串行执行；切库、换槽作废进行中的一轮。
 */

import type Database from "better-sqlite3";
import { BrowserWindow, ipcMain } from "electron";
import log from "electron-log";
import type { KnowledgeMap } from "@/knowledge-map/types";
import type { InsightActionRequest } from "@/types/insight-actions";
import type { DatabaseConnection } from "@/types/database-connection";
import { onContentWritten } from "./content-events";
import { performInsightAction, completeInsightOutput } from "./insight-actions";
import type { InsightStatus } from "@/types/content-insights";
import type {
  KnowledgeInsightNode,
  KnowledgeInsightsPayload,
  KnowledgeInsightsPhase,
} from "@/types/knowledge-insights";
import type { Module } from "../types/module";
import databaseModule from "./database";
import mainContentIndexDBManager from "./main-content-index-db";
import { isAppQuitting } from "../app-quit-state";
import { broadcastDatabaseChange } from "./database-notifications";
import { ENTITY_CONTEXT_CHANGED } from "./entity-context";
import knowledgeMapBuilder from "./knowledge-map-builder";
import { resolveUsageSlot, type LlmRef, type SettingForLlmSlots } from "./llm-usage-slot";
import PiAiRuntimeModule from "./pi-ai-runtime";
import { readPromptExchanges } from "./chat-prompt-exchanges";
import { createPatternCard, discardPatternCard } from "./pattern-card";
import { projectsDue, reviewProject } from "./project-review";
import KnowledgeAiInsightsTable, {
  linkCardsMutually,
  type KnowledgeAiInsightsRow,
} from "./tables/knowledge-ai-insights";
import CardTable from "./tables/card";
import KnowledgeMapTable from "./tables/knowledge-map";
import {
  COVERAGE_GATE,
  KNOWLEDGE_INSIGHTS_CHANGED_EVENT,
  TOPIC_INSIGHTS_SLOT,
  analyzeKnowledge,
  buildContext,
  metaCoverage,
  readKnowledgeInsights,
  type TopicInsightsDeps,
} from "./topic-insights";
import userSettingModule from "./user-setting";

/** 连库后等这么久再检查一次（让元信息队列与向量先跑） */
const CONNECT_DELAY_MS = 2 * 60_000;
const CHECK_INTERVAL_MS = 30 * 60_000;
const PROJECT_WRITE_DELAY_MS = 30_000;
const EMPTY_MAP: KnowledgeMap = { nodes: [], topics: [], computedAt: 0 };

const projectNode = (row: KnowledgeAiInsightsRow | null): KnowledgeInsightNode | null =>
  row
    ? {
        id: row.id,
        scope: row.scope,
        parentId: row.parentId,
        projectId: row.projectId,
        label: row.label,
        topicId: null,
        result: row.result,
        model: row.model,
        updateTime: row.updateTime,
      }
    : null;

class KnowledgeInsightsModule implements Module {
  name = "topic-insights";
  private slot: LlmRef | null = null;
  private dbName: string | null = null;
  private generation = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private abort: AbortController | null = null;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly deps: TopicInsightsDeps = {
    complete: (request, signal) => PiAiRuntimeModule.complete(request, signal),
    now: () => Date.now(),
  };

  async init() {
    const applySetting = (setting: SettingForLlmSlots) => {
      const next = resolveUsageSlot(setting, TOPIC_INSIGHTS_SLOT);
      if (next?.providerId === this.slot?.providerId && next?.modelId === this.slot?.modelId)
        return;
      this.slot = next;
      this.invalidate();
    };
    applySetting(await userSettingModule.getSettingSnapshot());
    userSettingModule.onSettingChanged(({ newSetting }) => applySetting(newSetting));
    databaseModule.onDatabaseChange(() => this.invalidate());
    databaseModule.onDatabaseConnected(dbName => {
      if (databaseModule.getCurrentDatabaseName() === dbName) this.onConnected(dbName);
    });
    databaseModule.onDatabaseWrite((dbName, eventName) => {
      // 归档即结项：项目一改就稍后检查一次，回顾很快出现在今日页
      if (eventName === "update-project" && dbName === this.dbName) {
        this.scheduleBackground(PROJECT_WRITE_DELAY_MS);
      }
    });
    const current = databaseModule.getCurrentDatabase();
    if (current?.open) this.onConnected(databaseModule.getCurrentDatabaseName());
    setInterval(() => this.scheduleBackground(0), CHECK_INTERVAL_MS).unref?.();

    ipcMain.handle("knowledge-insights:get", async event => {
      const { mainDb, indexDb } = await this.databases(event.sender);
      const map = KnowledgeMapTable.load(indexDb);
      return readKnowledgeInsights(map ? buildContext(mainDb, indexDb, map) : null, mainDb, {
        configured: this.slot !== null,
        running: this.running,
      });
    });
    ipcMain.handle("knowledge-insights:analyze", async event => {
      const slot = this.requireSlot();
      const sender = event.sender;
      const { dbName } = await this.databases(sender);
      const generation = this.generation;
      return this.enqueue(async () => {
        if (generation !== this.generation || databaseModule.getCurrentDatabaseName() !== dbName)
          throw new DOMException("分析请求已失效", "AbortError");
        const result = await this.runTopics(dbName, slot, true, phase => {
          if (!sender.isDestroyed()) sender.send("knowledge-insights:phase", phase);
        });
        if (!result) throw new Error("知识地图还没有准备好");
        return result;
      });
    });
    ipcMain.handle("knowledge-insights:project", async (event, projectId: unknown) => {
      const { mainDb } = await this.databases(event.sender);
      return projectNode(KnowledgeAiInsightsTable.getProject(mainDb, Number(projectId)));
    });
    ipcMain.handle("knowledge-insights:review-project", async (event, projectId: unknown) => {
      const slot = this.requireSlot();
      const { mainDb, indexDb, dbName } = await this.databases(event.sender);
      const generation = this.generation;
      return this.enqueue(async () => {
        if (generation !== this.generation || databaseModule.getCurrentDatabaseName() !== dbName)
          throw new DOMException("分析请求已失效", "AbortError");
        const ctx = this.context(
          dbName,
          mainDb,
          indexDb,
          KnowledgeMapTable.load(indexDb) ?? EMPTY_MAP
        );
        const row = await this.withAbort(signal =>
          reviewProject(this.deps, ctx, Number(projectId), slot, signal)
        );
        if (!row) throw new Error("项目不存在");
        broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
        return projectNode(row);
      });
    });
    // 地图上的呼应 / 重复两端都是卡片时直接连上
    ipcMain.handle(
      "knowledge-insights:link-cards",
      async (event, input: { a: number; b: number }) => {
        const { mainDb, dbName } = await this.databases(event.sender);
        const linked = linkCardsMutually(mainDb, Number(input?.a), Number(input?.b));
        if (linked) this.afterContentLinksChanged(dbName);
        return linked;
      }
    );
    // 同一思路「写成卡片」：建一张空卡片连上用到它的几处；离开时还空着就撤回
    ipcMain.handle(
      "knowledge-insights:write-pattern-card",
      async (event, input: { id: number; itemId: string }) => {
        const { mainDb, dbName } = await this.databases(event.sender);
        const result = createPatternCard(mainDb, Number(input?.id), String(input?.itemId));
        this.afterPatternCard(dbName, "create-card", result.linked);
        return result.card;
      }
    );
    ipcMain.handle(
      "knowledge-insights:discard-pattern-card",
      async (event, input: { id: number; itemId: string; cardId: number }) => {
        const { mainDb, dbName } = await this.databases(event.sender);
        const result = discardPatternCard(
          mainDb,
          Number(input?.id),
          String(input?.itemId),
          Number(input?.cardId)
        );
        if (result) this.afterPatternCard(dbName, "delete-card", result.linked);
        return result?.card ?? null;
      }
    );
    // 打开回顾、今日卡点「知道了」：记下看过，按钮与今日卡上的小点随之消失
    ipcMain.handle("knowledge-insights:seen", async (event, id: unknown) => {
      const { mainDb, dbName } = await this.databases(event.sender);
      const ok = KnowledgeAiInsightsTable.markSeen(mainDb, Number(id));
      if (ok) broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
      return ok;
    });
    ipcMain.handle("knowledge-insights:cancel", async () => {
      this.abort?.abort();
      return true;
    });
    ipcMain.handle("knowledge-insights:read-prompt-exchanges", async (event, prompts: unknown) => {
      const { mainDb } = await this.databases(event.sender);
      return readPromptExchanges(mainDb, prompts);
    });
    ipcMain.handle(
      "knowledge-insights:set-status",
      async (event, input: { id: number; itemId: string; status: InsightStatus }) => {
        const { mainDb, dbName } = await this.databases(event.sender);
        const ok = KnowledgeAiInsightsTable.setStatus(
          mainDb,
          Number(input?.id),
          String(input?.itemId),
          input?.status
        );
        if (ok) broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
        return ok;
      }
    );
    ipcMain.handle(
      "knowledge-insights:action",
      (event, request: InsightActionRequest & { scope: DatabaseConnection }) => {
        const win = BrowserWindow.fromWebContents(event.sender);
        const dbName = win && databaseModule.windowToDatabase.get(win.id);
        if (
          !dbName ||
          typeof request?.scope?.databaseName !== "string" ||
          dbName.replace(/\.db$/, "") !== request?.scope?.databaseName?.replace(/\.db$/, "") ||
          databaseModule.commandConnection(dbName).connectionId !== request?.scope?.connectionId
        )
          throw new Error("DATABASE_CONNECTION_CHANGED");
        const db = databaseModule.getDatabase(dbName);
        if (!db?.open) throw new Error("DATABASE_CONNECTION_CHANGED");
        const result = performInsightAction(db, request);
        if (request.kind === "composition") return result;
        broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
        broadcastDatabaseChange("content-insights:changed", dbName);
        this.afterContentLinksChanged(dbName);
        if (request.kind === "defer" || request.kind === "undoDefer")
          databaseModule.notifyExternalWrite(
            request.kind === "defer" ? "todo:create-item" : "todo:delete-item",
            dbName
          );
        if (request.kind === "compose")
          databaseModule.notifyExternalWrite("create-article", dbName);
        return result;
      }
    );
    const completeWritten = (dbName: string, contentId: number) => {
      const db = databaseModule.getDatabase(dbName);
      queueMicrotask(() => {
        if (!db?.open || databaseModule.getDatabase(dbName) !== db) return;
        try {
          if (completeInsightOutput(db, contentId))
            broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
        } catch (error) {
          log.warn("[KnowledgeInsights] 完成回写失败，保留待完成记录", error);
        }
      });
    };
    onContentWritten(event => {
      if (event.action !== "delete") completeWritten(event.dbName, event.contentId);
    });
    databaseModule.onDatabaseConnected(dbName => {
      const db = databaseModule.getDatabase(dbName);
      if (db?.open)
        for (const row of KnowledgeAiInsightsTable.list(db)) {
          for (const mark of row.result.marks)
            if (mark.composition?.pending) completeWritten(dbName, mark.composition.contentId);
            else if (mark.draftCardId) {
              const card = CardTable.getCardById(db, mark.draftCardId);
              if (card) completeWritten(dbName, card.contentId);
            }
        }
    });
    if (current?.open)
      for (const row of KnowledgeAiInsightsTable.list(current)) {
        for (const mark of row.result.marks)
          if (mark.composition?.pending)
            completeWritten(databaseModule.getCurrentDatabaseName(), mark.composition.contentId);
          else if (mark.draftCardId) {
            const card = CardTable.getCardById(current, mark.draftCardId);
            if (card) completeWritten(databaseModule.getCurrentDatabaseName(), card.contentId);
          }
      }
    log.info("[KnowledgeInsights] Module initialized");
  }

  /** 写成卡片 / 撤回之后：其他卡片的链接、标记状态、脉络与引用索引都要知道 */
  private afterPatternCard(dbName: string, eventName: string, linked: boolean) {
    broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
    if (linked) this.afterContentLinksChanged(dbName);
    if (databaseModule.getCurrentDatabaseName() === dbName) {
      databaseModule.notifyExternalWrite(eventName);
      databaseModule.notifyExternalWrite("lineage:record");
    }
  }

  /** 正文显式连接变化：失效脉络与连接列表（不进 database.ts 表包装，无自动广播） */
  private afterContentLinksChanged(dbName: string) {
    broadcastDatabaseChange(ENTITY_CONTEXT_CHANGED, dbName);
    broadcastDatabaseChange("content-links:changed", dbName);
  }

  private requireSlot(): LlmRef {
    if (!this.slot) throw new Error("还没有为「AI 洞见」配置模型");
    return this.slot;
  }

  private onConnected(dbName: string) {
    this.dbName = dbName;
    this.invalidate();
    const mainDb = databaseModule.getDatabase(dbName);
    if (mainDb?.open) {
      const removed = KnowledgeAiInsightsTable.removeOrphans(mainDb);
      if (removed) log.info(`[KnowledgeInsights] 清理孤儿结果 ${removed} 行`);
    }
    this.scheduleBackground(CONNECT_DELAY_MS);
  }

  private invalidate() {
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    // 挂起的后台检查一并清掉，避免旧库挂的 timer 缩短新库的连库静置
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async withAbort<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    this.abort = abort;
    this.running = true;
    try {
      return await run(abort.signal);
    } finally {
      if (this.abort === abort) this.abort = null;
      this.running = false;
    }
  }

  /** 同一时间只挂一个待执行的后台检查：较早的那个生效 */
  private scheduleBackground(delay: number) {
    if (!this.slot || !this.dbName) return;
    if (this.timer) {
      if (delay > 0) return;
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      const dbName = this.dbName;
      const slot = this.slot;
      if (!dbName || !slot) return;
      void this.enqueue(() => this.runBackground(dbName, slot)).catch(error =>
        log.warn("[KnowledgeInsights] 后台分析失败", error)
      );
    }, delay);
    this.timer.unref?.();
  }

  private async runBackground(dbName: string, slot: LlmRef) {
    const payload = await this.runTopics(dbName, slot, false);
    if (!payload || databaseModule.getCurrentDatabaseName() !== dbName) return;
    const generation = this.generation;
    const mainDb = databaseModule.getDatabase(dbName);
    const indexDb = databaseModule.getIndexDatabase(dbName);
    const map = indexDb ? KnowledgeMapTable.load(indexDb) : null;
    if (!mainDb?.open || !indexDb || !map) return;
    const ctx = this.context(dbName, mainDb, indexDb, map);
    for (const due of projectsDue(ctx, this.deps.now())) {
      if (generation !== this.generation) return;
      try {
        await this.withAbort(signal => reviewProject(this.deps, ctx, due.projectId, slot, signal));
        log.info(`[KnowledgeInsights] ${due.kind} 回顾 project=${due.projectId}`);
        broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
      } catch (error) {
        log.warn(`[KnowledgeInsights] 项目回顾失败 project=${due.projectId}`, error);
        return;
      }
    }
  }

  /** 一轮主题分析；地图不可用返回 null。后台时元信息覆盖率不够就不跑 */
  private async runTopics(
    dbName: string,
    slot: LlmRef,
    force: boolean,
    onPhase?: (phase: KnowledgeInsightsPhase) => void
  ): Promise<KnowledgeInsightsPayload | null> {
    const generation = this.generation;
    if (databaseModule.getCurrentDatabaseName() !== dbName) return null;
    // 地图重算在 worker 线程里无法中断：等待也挂在 abort 上，切库/取消时放弃等待、释放串行链，
    // 不让旧库的重算卡住排在后面的任务（重算本身照常跑完，正确性由下面的 generation 检查兜底）
    const map = await this.withAbort(signal =>
      Promise.race([
        knowledgeMapBuilder.ensureFresh(dbName),
        new Promise<null>(resolve =>
          signal.addEventListener("abort", () => resolve(null), { once: true })
        ),
      ])
    );
    const mainDb = databaseModule.getDatabase(dbName);
    const indexDb = databaseModule.getIndexDatabase(dbName);
    if (!map || !mainDb?.open || !indexDb || generation !== this.generation) return null;
    const ctx = this.context(dbName, mainDb, indexDb, map);
    if (!force && metaCoverage(ctx) < COVERAGE_GATE) return null;
    const startedAt = Date.now();
    const outcome = await this.withAbort(signal =>
      analyzeKnowledge(this.deps, ctx, slot, {
        force,
        onPhase,
        signal,
        stale: () => generation !== this.generation || !(mainDb as Database.Database).open,
      })
    );
    log.info(
      `[KnowledgeInsights] ${force ? "点击" : "后台"} db=${dbName} subtopics=${outcome.subtopics} topics=${outcome.topics} global=${outcome.global} failures=${outcome.failures} elapsedMs=${Date.now() - startedAt}`
    );
    if (outcome.subtopics || outcome.topics || outcome.global) {
      broadcastDatabaseChange(KNOWLEDGE_INSIGHTS_CHANGED_EVENT, dbName);
    }
    return readKnowledgeInsights(ctx, mainDb, { configured: true, running: false });
  }

  private context(
    dbName: string,
    mainDb: Database.Database,
    indexDb: Database.Database,
    map: KnowledgeMap
  ) {
    const generation = this.generation;
    return buildContext(
      mainDb,
      indexDb,
      map,
      () =>
        !isAppQuitting() &&
        generation === this.generation &&
        databaseModule.getCurrentDatabaseName() === dbName &&
        databaseModule.getDatabase(dbName) === mainDb &&
        mainContentIndexDBManager.getExistingDatabase(dbName) === indexDb
    );
  }

  private async databases(sender: Electron.WebContents) {
    const win = BrowserWindow.fromWebContents(sender);
    const dbName = win ? databaseModule.windowToDatabase.get(win.id) : undefined;
    if (!dbName) throw new Error("No database name found");
    const mainDb = databaseModule.getDatabase(dbName);
    if (!mainDb?.open) throw new Error("数据库未就绪");
    await databaseModule.ensureIndexDatabaseReady(dbName, "topic-insights");
    const indexDb = databaseModule.getIndexDatabase(dbName);
    if (!indexDb) throw new Error("索引库未就绪");
    return { mainDb, indexDb, dbName };
  }
}

export default new KnowledgeInsightsModule();
