import { app } from "electron";
import type Database from "better-sqlite3";
import log from "electron-log";
import {
  compactMarkdownOutline,
  extractMarkdownOutline,
  type MarkdownOutlineResult,
} from "../../utils/markdown-outline";
import databaseModule from "../database";
import { resolveUsageSlot, type LlmRef } from "../llm-usage-slot";
import userSettingModule from "../user-setting";
import PiAiRuntimeModule from "../pi-ai-runtime";
import VibeLearningResourceTable from "../tables/vibe-learning-resource";
import vibeLearningDBManager, {
  computeResourceContentHash,
  type VLIndexInvalidation,
} from "../vibe-learning-db";
import { normalizeMainDbBase } from "../utils/index-db-storage";
import { sendToAllWindows } from "./broadcast";
import {
  invalidateUpgradeBatches,
  isUpgradeTaskCancelled,
  notifyUpgradeStatusChanged,
  updateUpgradeTaskState,
} from "./upgrade-batches";

const SHORT_DOC_FULL_CHARS = 2_500;
const HEAD_EXCERPT_CHARS = 1_500;
const TAIL_EXCERPT_CHARS = 800;
const MAX_SUMMARY_CHARS = 160;
const MAX_KEYWORDS = 6;
const MAX_KEYWORD_CHARS = 24;
const MAX_CONCURRENCY = 2;

const DOCUMENT_CARD_SYSTEM_PROMPT = `你是学习资料索引助手。根据提供的资料标题、目录大纲与首尾摘录，生成一张极简的结构化资料名片，用于在对话中帮助快速判断该资料的主题与覆盖范围。

严格按以下 JSON 格式输出，不要输出任何额外说明或 Markdown 围栏：
{"summary":"一句话或两句话概括核心主题、主要论点或覆盖内容，不超过140字","keywords":["关键词1","关键词2","关键词3"]}

要求：
1. 只基于给定内容提炼，不要编造未出现的事实或数据；
2. summary 简明凝练、信息密度高，使用与资料正文一致的语言；
3. keywords 提取 3 到 6 个高辨识度术语、概念或实体名。`;

export interface ParsedDocumentCard {
  summary: string;
  keywords: string[];
}

export interface ResourceCardTask {
  mainDbName: string;
  projectId: number;
  resourceId: number;
  resourceName: string;
  content: string;
  outline?: MarkdownOutlineResult;
  force?: boolean;
  upgradeBatchId?: string;
  isCurrent: () => boolean;
}

export interface ResourceCardModelInfo {
  providerId: string;
  modelId: string;
  thinkingLevel?: LlmRef["thinkingLevel"];
  slot: "contentMetadata" | "chat";
}

/** 构造轻量名片输入：短文给全文，长文给压缩大纲 + 开头 1500 字 + 结尾 800 字 */
export function buildDocumentCardUserPrompt(
  resourceName: string,
  content: string,
  outline: MarkdownOutlineResult
): string {
  const cleanTitle = resourceName.trim();
  const normalized = content.trim();
  if (normalized.length <= SHORT_DOC_FULL_CHARS) {
    return `资料名称：${cleanTitle}\n总字符数：${normalized.length}\n\n正文：\n${normalized}`;
  }

  const compact = compactMarkdownOutline(outline, { maxSections: 40 });
  const outlineLines = compact.sections.map(section => {
    const indent = "  ".repeat(Math.max(0, section.level - 1));
    return `${indent}- ${section.title} (L${section.startLine}-L${section.endLine})`;
  });
  const head = normalized.slice(0, HEAD_EXCERPT_CHARS);
  const tail = normalized.slice(
    Math.max(HEAD_EXCERPT_CHARS, normalized.length - TAIL_EXCERPT_CHARS)
  );

  const parts = [
    `资料名称：${cleanTitle}`,
    `总行数：${outline.totalLines}，总字符数：${outline.totalChars}`,
  ];
  if (outlineLines.length > 0) {
    parts.push(`目录大纲：\n${outlineLines.join("\n")}`);
  }
  parts.push(`开头摘录：\n${head}`);
  if (tail.trim()) {
    parts.push(`结尾摘录：\n${tail}`);
  }
  return parts.join("\n\n");
}

/** 解析模型返回的 JSON 名片（兼容带代码块围栏与轻微格式噪声） */
export function parseDocumentCardOutput(raw: string): ParsedDocumentCard | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const texts = [...trimmed.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map(match => match[1]);
  texts.push(trimmed);
  for (const candidate of texts.flatMap(text => [...jsonObjects(text)])) {
    try {
      const parsed = JSON.parse(candidate) as {
        summary?: unknown;
        keywords?: unknown;
      };
      const summary =
        typeof parsed.summary === "string"
          ? parsed.summary.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_CHARS)
          : "";
      if (!summary) continue;

      const seen = new Set<string>();
      const keywords: string[] = [];
      if (Array.isArray(parsed.keywords)) {
        for (const item of parsed.keywords) {
          if (typeof item !== "string") continue;
          const clean = item.replace(/\s+/g, " ").trim().slice(0, MAX_KEYWORD_CHARS);
          const key = clean.toLowerCase();
          if (!clean || seen.has(key)) continue;
          seen.add(key);
          keywords.push(clean);
          if (keywords.length >= MAX_KEYWORDS) break;
        }
      }
      return { summary, keywords };
    } catch {
      continue;
    }
  }
  return null;
}

function* jsonObjects(text: string): Generator<string> {
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (start < 0) {
      if (char === "{") {
        start = i;
        depth = 1;
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted && char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        yield text.slice(start, i + 1);
        start = -1;
      }
    }
  }
}

export async function getResourceCardModelInfo(): Promise<ResourceCardModelInfo | null> {
  try {
    const setting = await userSettingModule.getSettingSnapshot();
    const metaSlot = resolveUsageSlot(setting, "contentMetadata");
    if (metaSlot) return { ...metaSlot, slot: "contentMetadata" };
    const chatSlot = resolveUsageSlot(setting, "chat");
    if (chatSlot) return { ...chatSlot, slot: "chat" };
    return null;
  } catch (error) {
    log.warn(`[VibeLearningResourceCard] Failed to resolve model: ${error}`);
    return null;
  }
}

const pendingQueue: string[] = [];
interface CardJob {
  task: ResourceCardTask;
  contentHash: string;
  controller: AbortController;
  mainDb: Database.Database;
  indexDb: Database.Database;
}
const pendingTasks = new Map<string, CardJob>();
const activeTasks = new Map<string, CardJob>();
let activeCount = 0;
let lifecycleInitialized = false;
let drainScheduled = false;

const taskKeyOf = (task: Pick<ResourceCardTask, "mainDbName" | "projectId" | "resourceId">) =>
  JSON.stringify([normalizeMainDbBase(task.mainDbName), task.projectId, task.resourceId]);

function reportCardState(task: ResourceCardTask, state: "queued" | "running" | CardOutcome): void {
  if (!updateUpgradeTaskState(task, "card", state)) notifyUpgradeStatusChanged(task);
}

export function cancelResourceCardGeneration(scope?: VLIndexInvalidation): void {
  for (const jobs of [pendingTasks, activeTasks]) {
    for (const [key, job] of jobs) {
      const { task } = job;
      if (
        scope &&
        (normalizeMainDbBase(scope.mainDbName) !== task.mainDbName ||
          (scope.projectId !== undefined && scope.projectId !== task.projectId) ||
          (scope.resourceId !== undefined && scope.resourceId !== task.resourceId) ||
          (scope.contentHash !== undefined && scope.contentHash === job.contentHash))
      )
        continue;
      job.controller.abort();
      if (jobs === pendingTasks) {
        pendingTasks.delete(key);
        reportCardState(task, "cancelled");
      }
    }
  }
  for (let index = pendingQueue.length - 1; index >= 0; index -= 1) {
    if (!pendingTasks.has(pendingQueue[index])) pendingQueue.splice(index, 1);
  }
}

export function initializeResourceCardQueue(): void {
  if (lifecycleInitialized) return;
  lifecycleInitialized = true;
  vibeLearningDBManager.onIndexInvalidated(scope => {
    if (scope.resourceId === undefined) invalidateUpgradeBatches(scope);
    cancelResourceCardGeneration(scope);
    if (scope.projectId !== undefined && scope.resourceId !== undefined) {
      sendToAllWindows("vibe-learning-resource-updated", {
        mainDbName: normalizeMainDbBase(scope.mainDbName),
        projectId: scope.projectId,
        resourceId: scope.resourceId,
        cardInvalidated: true,
      });
    }
  });
  databaseModule.onDatabaseClosing(mainDbName => {
    vibeLearningDBManager.closeAllForMainDB(mainDbName);
  });
  app.on("before-quit", () => {
    cancelResourceCardGeneration();
    invalidateUpgradeBatches();
  });
}

function isJobCurrent(job: CardJob): boolean {
  return (
    !job.controller.signal.aborted &&
    job.mainDb.open &&
    job.indexDb.open &&
    databaseModule.getDatabase(job.task.mainDbName) === job.mainDb &&
    !isUpgradeTaskCancelled(job.task, "card") &&
    job.task.isCurrent()
  );
}

type CardOutcome = "completed" | "failed" | "cancelled";

async function runCardTask(job: CardJob): Promise<CardOutcome> {
  if (!isJobCurrent(job)) return "cancelled";
  const { task, contentHash, controller } = job;
  const current = VibeLearningResourceTable.getResourceById(job.mainDb, task.resourceId);
  if (!current || current.projectId !== task.projectId || !current.markdownPath) return "cancelled";
  const indexed = vibeLearningDBManager
    .getResourceOutlines(task.mainDbName, task.projectId, [task.resourceId])
    .get(task.resourceId)?.outline;
  if (indexed?.contentHash !== contentHash) return "cancelled";
  if (!task.force) {
    const existing = vibeLearningDBManager
      .getResourceCards(task.mainDbName, task.projectId, [task.resourceId])
      .get(task.resourceId);
    if (existing && existing.contentHash === contentHash) {
      return "completed";
    }
  }

  const llm = await getResourceCardModelInfo();
  if (!isJobCurrent(job)) return "cancelled";
  if (!llm) return "failed";

  const outline = task.outline ?? extractMarkdownOutline(task.content);
  const userPrompt = buildDocumentCardUserPrompt(task.resourceName, task.content, outline);
  const isKimiModel = llm.modelId.startsWith("kimi");
  const noTemperature = ["o1", "o3", "o4", "gpt-5"].some(prefix => llm.modelId.startsWith(prefix));

  const result = await PiAiRuntimeModule.complete(
    {
      providerId: llm.providerId,
      modelId: llm.modelId,
      system: DOCUMENT_CARD_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userPrompt }],
      ...(llm.thinkingLevel ? { thinking: llm.thinkingLevel } : {}),
      ...(isKimiModel ? { temperature: 0.6 } : noTemperature ? {} : { temperature: 0.2 }),
      source: {
        feature: "vibeLearningResourceCard",
        library: task.mainDbName,
        entityId: String(task.resourceId),
      },
    },
    controller.signal
  );

  if (!isJobCurrent(job)) return "cancelled";

  if (!result.ok) {
    log.warn(
      `[VibeLearningResourceCard] LLM failed for resource=${task.resourceId}: ${result.error ?? "unknown"}`
    );
    return "failed";
  }

  const parsed = parseDocumentCardOutput(result.text);
  if (!parsed) {
    log.warn(
      `[VibeLearningResourceCard] Failed to parse card JSON for resource=${task.resourceId}`
    );
    return "failed";
  }

  // 确认资源在后台生成期间未被删除，避免写入孤儿名片
  const latest = VibeLearningResourceTable.getResourceById(job.mainDb, task.resourceId);
  if (!latest || latest.projectId !== task.projectId || !latest.markdownPath) return "cancelled";

  const saved = vibeLearningDBManager.upsertResourceCard(
    task.mainDbName,
    task.projectId,
    task.resourceId,
    {
      summary: parsed.summary,
      keywords: parsed.keywords,
      model: `${llm.providerId}/${llm.modelId}`,
      contentHash,
    }
  );
  if (saved) {
    sendToAllWindows("vibe-learning-resource-updated", {
      resourceId: task.resourceId,
      projectId: task.projectId,
      mainDbName: task.mainDbName,
    });
  }
  return saved ? "completed" : "failed";
}

function drainQueue(): void {
  while (activeCount < MAX_CONCURRENCY && pendingQueue.length > 0) {
    const key = pendingQueue.shift();
    if (!key) break;
    if (activeTasks.has(key)) continue;
    const next = pendingTasks.get(key);
    if (!next) continue;
    pendingTasks.delete(key);
    activeTasks.set(key, next);
    activeCount += 1;
    reportCardState(next.task, "running");
    let outcome: CardOutcome = "failed";
    void runCardTask(next)
      .then(result => {
        outcome = result;
      })
      .catch(error => {
        if (next.controller.signal.aborted) return;
        log.warn(
          `[VibeLearningResourceCard] Unexpected error for resource=${next.task.resourceId}: ${error}`
        );
      })
      .finally(() => {
        activeCount -= 1;
        activeTasks.delete(key);
        const replacement = pendingTasks.get(key);
        if (!replacement || replacement.task.upgradeBatchId !== next.task.upgradeBatchId) {
          reportCardState(next.task, next.controller.signal.aborted ? "cancelled" : outcome);
        }
        if (pendingTasks.has(key)) {
          pendingQueue.push(key);
        }
        scheduleDrain();
      });
  }
}

function scheduleDrain(): void {
  if (drainScheduled) return;
  drainScheduled = true;
  setImmediate(() => {
    drainScheduled = false;
    drainQueue();
  });
}

/** 异步调度轻量文档名片生成（不阻塞资料就绪状态；同资源合并为最新版本、内容未变自动跳过） */
export function scheduleResourceCardGeneration(task: ResourceCardTask): boolean {
  initializeResourceCardQueue();
  if (
    !Number.isSafeInteger(task.resourceId) ||
    task.resourceId <= 0 ||
    !task.isCurrent() ||
    isUpgradeTaskCancelled(task, "card")
  )
    return false;
  task = { ...task, mainDbName: normalizeMainDbBase(task.mainDbName) };
  const contentHash = computeResourceContentHash(task.content);
  if (!task.content.trim()) {
    vibeLearningDBManager.invalidateResourceCard(task.mainDbName, task.projectId, task.resourceId);
    return false;
  }
  const mainDb = databaseModule.getDatabase(task.mainDbName);
  if (!mainDb?.open) return false;
  const indexDb = vibeLearningDBManager.getExistingDatabase(task.mainDbName, task.projectId);
  if (!indexDb) return false;
  const key = taskKeyOf(task);
  const active = activeTasks.get(key);
  const pending = pendingTasks.get(key);
  if (
    !task.force &&
    ((active?.contentHash === contentHash && isJobCurrent(active)) ||
      (pending?.contentHash === contentHash && isJobCurrent(pending)))
  )
    return true;
  active?.controller.abort();
  pending?.controller.abort();
  if (pending && pending.task.upgradeBatchId !== task.upgradeBatchId)
    reportCardState(pending.task, "cancelled");
  const alreadyQueued = pendingTasks.has(key);
  pendingTasks.set(key, { task, contentHash, mainDb, indexDb, controller: new AbortController() });
  reportCardState(task, "queued");
  if (!alreadyQueued && !activeTasks.has(key)) {
    pendingQueue.push(key);
  }
  scheduleDrain();
  return true;
}

/** 仅取消该项目尚未开始执行的名片排队任务，正在运行中的任务保持完成 */
export function cancelPendingResourceCardTasks(
  mainDbName: string,
  projectId: number,
  batchId: string
): number {
  const targetDb = normalizeMainDbBase(mainDbName);
  let cancelled = 0;
  for (const [key, job] of pendingTasks) {
    if (
      job.task.mainDbName !== targetDb ||
      job.task.projectId !== projectId ||
      job.task.upgradeBatchId !== batchId
    )
      continue;
    job.controller.abort();
    pendingTasks.delete(key);
    updateUpgradeTaskState(job.task, "card", "cancelled");
    cancelled += 1;
  }
  for (let index = pendingQueue.length - 1; index >= 0; index -= 1) {
    if (!pendingTasks.has(pendingQueue[index])) pendingQueue.splice(index, 1);
  }
  if (cancelled > 0) notifyUpgradeStatusChanged({ mainDbName, projectId });
  return cancelled;
}

/** 返回该项目当前正在生成或排队等待生成名片的资料 ID */
export function getProjectCardTaskStates(
  mainDbName: string,
  projectId: number
): { activeIds: number[]; queuedIds: number[] } {
  const targetDb = normalizeMainDbBase(mainDbName);
  const activeIds: number[] = [];
  const queuedIds: number[] = [];
  for (const job of activeTasks.values()) {
    if (job.task.mainDbName === targetDb && job.task.projectId === projectId) {
      activeIds.push(job.task.resourceId);
    }
  }
  for (const job of pendingTasks.values()) {
    if (job.task.mainDbName === targetDb && job.task.projectId === projectId) {
      queuedIds.push(job.task.resourceId);
    }
  }
  return { activeIds, queuedIds };
}
