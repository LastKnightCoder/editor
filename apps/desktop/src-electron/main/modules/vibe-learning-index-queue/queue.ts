import { promises as fs } from "fs";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import { libraryRegistry } from "../../services/library-storage/host";
import { resourceContextForLocation } from "../../services/library-storage/resource-context";
import log from "electron-log";
import { ASRError } from "@tau/asr";
import databaseModule from "../database";
import markitdownModule from "../markitdown";
import vibeLearningDBManager, { computeResourceContentHash } from "../vibe-learning-db";
import VibeLearningResourceTable from "../tables/vibe-learning-resource";
import { isOnlineVideoSourceType } from "@/types/vibe-learning";
import type { VLResourceProcessingStatus } from "@/types/vibe-learning";
import type { VibeLearningIndexQueue } from "./index";
import {
  VL_TASK_STALE_ERROR_CODE,
  VibeLearningTaskStaleError,
  type AddTaskResult,
  type HandleEmbeddingSwitchByPolicyParams,
  type HandleEmbeddingSwitchByPolicyResult,
  type IndexTask,
  type RebuildQueueForEmbeddingSwitchParams,
  type RebuildQueueForEmbeddingSwitchResult,
  type TaskStatus,
} from "./types";
import { isRemoteUrl, isMediaFile } from "./utils";
import { downloadRemoteFile, buildSourceStableId } from "./media-download";
import {
  saveMarkdown,
  updateResourceMarkdownPath,
  getAbsoluteMarkdownPath,
} from "./markdown-store";
import { sendToAllWindows, resourceTaskStatus } from "./broadcast";
import { normalizeMainDbBase } from "../utils/index-db-storage";
import { scheduleResourceCardGeneration, cancelResourceCardGeneration } from "./resource-card";
import {
  invalidateUpgradeBatches,
  isUpgradeTaskCancelled,
  updateUpgradeTaskState,
} from "./upgrade-batches";

export function isTaskStale(
  manager: Pick<VibeLearningIndexQueue, "queueGeneration">,
  task: Pick<
    IndexTask,
    "resourceId" | "generation" | "superseded" | "mainDbName" | "connectionId"
  > &
    Partial<Pick<IndexTask, "projectId" | "upgradeBatchId">>
): boolean {
  if (task.superseded || task.generation !== manager.queueGeneration) return true;
  if (task.upgradeBatchId) {
    if (
      task.projectId === undefined ||
      isUpgradeTaskCancelled(
        {
          ...task,
          projectId: task.projectId,
        },
        "index"
      )
    )
      return true;
    const db = databaseModule.getDatabase(task.mainDbName);
    const resource = db?.open
      ? VibeLearningResourceTable.getResourceById(db, task.resourceId)
      : null;
    if (!resource || resource.projectId !== task.projectId) return true;
  }
  if (task.connectionId !== undefined) {
    const db = databaseModule.getDatabase(task.mainDbName);
    return (
      !db?.open ||
      databaseModule.commandConnection(task.mainDbName).connectionId !== task.connectionId
    );
  }
  return false;
}

export function throwIfTaskStale(
  manager: Pick<VibeLearningIndexQueue, "isTaskStale" | "queueGeneration">,
  task: Pick<IndexTask, "resourceId" | "generation" | "superseded" | "mainDbName" | "connectionId">,
  stage: string
): void {
  if (!manager.isTaskStale(task)) {
    return;
  }

  log.info(
    `[VibeLearningIndexQueue] Skip stale task at ${stage}: resource ${task.resourceId}, task generation ${task.generation}, current generation ${manager.queueGeneration}`
  );
  throw new VibeLearningTaskStaleError(task.resourceId, task.generation, manager.queueGeneration);
}

export function isTaskStaleError(error: unknown): boolean {
  if (error instanceof VibeLearningTaskStaleError) {
    return true;
  }

  if (typeof error === "object" && error !== null) {
    return (
      (error as { code?: string }).code === VL_TASK_STALE_ERROR_CODE ||
      (error as { name?: string }).name === "VibeLearningTaskStaleError"
    );
  }

  return false;
}

export function clearQueueForNewGeneration(manager: VibeLearningIndexQueue): {
  droppedPending: number;
} {
  cancelResourceCardGeneration();
  invalidateUpgradeBatches();
  const droppedPending = manager.queue.filter(task => task.status === "pending").length;

  for (const task of manager.queue)
    sendToAllWindows("vibe-learning-status-change", resourceTaskStatus(task, "cancelled"));

  manager.queue = [];
  manager.processingStatus.clear();
  manager.resourceFailures.clear();
  manager.taskProgressMap.clear();

  return { droppedPending };
}

export function getCurrentGenerationQueuedCount(manager: VibeLearningIndexQueue): number {
  return manager.queue.filter(task => task.generation === manager.queueGeneration).length;
}

export async function rebuildQueueForEmbeddingSwitch(
  manager: VibeLearningIndexQueue,
  params: RebuildQueueForEmbeddingSwitchParams
): Promise<RebuildQueueForEmbeddingSwitchResult> {
  const reason = params.reason || "model_switch";
  const targetDimensions = Math.floor(params.dimensions);
  const targetDbName = params.mainDbName || databaseModule.getCurrentDatabaseName();
  const previousGeneration = manager.queueGeneration;

  const result = await manager.handleEmbeddingSwitchByPolicy({
    mainDbName: targetDbName,
    dimensions: targetDimensions,
    fingerprintChanged: true,
    provider: "local",
    reason,
  });

  return {
    reinitOk: result.reinitOk,
    queued: result.queued,
    droppedPending: result.droppedPending,
    previousGeneration,
    currentGeneration: result.currentGeneration,
    reason,
  };
}

/**
 * 立即使当前队列中的所有任务失效，
 * 用于数据库切换时在 orchestrator 链外部快速中止旧任务
 */
export function abortCurrentRun(manager: VibeLearningIndexQueue): void {
  manager.queueGeneration++;
  const { droppedPending } = manager.clearQueueForNewGeneration();
  log.info(
    `[VibeLearningIndexQueue] Abort current run, generation=${manager.queueGeneration}, droppedPending=${droppedPending}`
  );
}

export async function handleEmbeddingSwitchByPolicy(
  manager: VibeLearningIndexQueue,
  params: HandleEmbeddingSwitchByPolicyParams
): Promise<HandleEmbeddingSwitchByPolicyResult> {
  const previousGeneration = manager.queueGeneration;
  manager.queueGeneration += 1;
  const currentGeneration = manager.queueGeneration;
  const { droppedPending } = manager.clearQueueForNewGeneration();

  log.info(
    `[VibeLearningIndexQueue] Handle embedding switch by policy: reason=${params.reason}, provider=${params.provider}, dimensions=${params.dimensions}, fingerprintChanged=${params.fingerprintChanged}, generation=${previousGeneration}->${currentGeneration}, droppedPending=${droppedPending}`
  );

  if (!Number.isFinite(params.dimensions) || params.dimensions <= 0) {
    log.warn(`[VibeLearningIndexQueue] Invalid dimensions for queue rebuild: ${params.dimensions}`);
    return {
      reinitOk: false,
      queued: 0,
      droppedPending,
      previousGeneration,
      currentGeneration,
    };
  }

  let reinitOk = true;
  if (params.fingerprintChanged) {
    reinitOk = await manager.reinitAllVecTables(Math.floor(params.dimensions), params.mainDbName);
  }

  if (reinitOk) {
    await manager.checkAndRecoverResources(params.mainDbName, {
      forceEmbedding: params.fingerprintChanged,
    });
  }

  return {
    reinitOk,
    queued: manager.getCurrentGenerationQueuedCount(),
    droppedPending,
    previousGeneration,
    currentGeneration,
  };
}

/**
 * 添加任务到队列
 */
export function addTask(
  manager: Pick<VibeLearningIndexQueue, "queue" | "queueGeneration" | "processQueue">,
  task: Omit<IndexTask, "status" | "retryCount" | "generation">
): AddTaskResult {
  // 检查是否已存在相同资源的任务
  const targetDb = normalizeMainDbBase(task.mainDbName);
  const existingTask = manager.queue.find(
    t =>
      t.resourceId === task.resourceId &&
      normalizeMainDbBase(t.mainDbName) === targetDb &&
      !t.superseded
  );

  if (existingTask) {
    if (existingTask.status !== "pending" && task.replaceRunning) {
      existingTask.superseded = true;
      updateUpgradeTaskState(existingTask, "index", "cancelled");
      manager.queue.push({
        ...task,
        status: "pending",
        retryCount: 0,
        generation: manager.queueGeneration,
      });
      manager.processQueue();
      return { accepted: true, reason: "queued_new" };
    }
    if (existingTask.status !== "pending") {
      log.info(
        `[VibeLearningIndexQueue] Skip duplicate task for running resource ${task.resourceId}, currentStatus=${existingTask.status}`
      );
      return {
        accepted: false,
        reason: "already_running",
        currentStatus: existingTask.status,
      };
    }

    // pending 任务就地更新，避免替换对象导致运行引用错乱
    if (existingTask.upgradeBatchId !== task.upgradeBatchId) {
      updateUpgradeTaskState(existingTask, "index", "cancelled");
    }
    existingTask.upgradeBatchId = task.upgradeBatchId;
    existingTask.connectionId = task.connectionId ?? existingTask.connectionId;
    existingTask.replaceRunning = task.replaceRunning;
    existingTask.skipCardGeneration = task.skipCardGeneration ?? existingTask.skipCardGeneration;
    existingTask.forceCardRefresh = task.forceCardRefresh ?? existingTask.forceCardRefresh;
    existingTask.projectId = task.projectId;
    existingTask.mainDbName = task.mainDbName;
    existingTask.originalPath = task.originalPath;
    existingTask.resourceName = task.resourceName;
    existingTask.markdownPath = task.markdownPath;
    existingTask.type = task.type;
    existingTask.retryCount = 0;
    existingTask.error = undefined;
    existingTask.generation = manager.queueGeneration;
    existingTask.status = "pending";

    log.info(
      `[VibeLearningIndexQueue] Updated pending task for resource ${task.resourceId}, type: ${task.type}`
    );

    manager.processQueue();
    return {
      accepted: true,
      reason: "updated_pending",
    };
  } else {
    const newTask: IndexTask = {
      ...task,
      status: "pending",
      retryCount: 0,
      generation: manager.queueGeneration,
    };
    manager.queue.push(newTask);

    log.info(
      `[VibeLearningIndexQueue] Added task for resource ${task.resourceId}, type: ${task.type}`
    );

    // 开始处理队列
    manager.processQueue();
    return {
      accepted: true,
      reason: "queued_new",
    };
  }
}

/**
 * 获取资源的处理状态
 */
export function getResourceStatus(
  manager: VibeLearningIndexQueue,
  resourceId: number
): TaskStatus | null {
  return manager.processingStatus.get(resourceId) || null;
}

export function getResourceStatuses(
  manager: VibeLearningIndexQueue,
  resourceIds: number[]
): Record<number, VLResourceProcessingStatus> {
  const result: Record<number, VLResourceProcessingStatus> = {};

  for (const resourceId of resourceIds) {
    const status = manager.getResourceStatus(resourceId);
    const progressEntry = manager.taskProgressMap.get(resourceId);
    result[resourceId] = {
      status,
      ...(status === "failed" ? manager.resourceFailures.get(resourceId) : {}),
      ...(status && progressEntry && progressEntry.status === status && progressEntry.taskProgress
        ? { taskProgress: progressEntry.taskProgress }
        : {}),
    };
  }

  return result;
}

/**
 * 获取队列状态
 */
export function getQueueStatus(manager: VibeLearningIndexQueue): {
  pending: number;
  processing: number;
} {
  const pending = manager.queue.filter(t => t.status === "pending").length;
  const processing = manager.activeTaskCount;
  return { pending, processing };
}

/**
 * 开始处理队列
 */
export async function processQueue(manager: VibeLearningIndexQueue): Promise<void> {
  if (manager.isProcessing) return;
  manager.isProcessing = true;

  try {
    while (manager.queue.length > 0 && manager.activeTaskCount < manager.maxConcurrency) {
      const task = manager.queue.find(
        t =>
          t.status === "pending" &&
          !manager.queue.some(
            other =>
              other !== t &&
              other.resourceId === t.resourceId &&
              normalizeMainDbBase(other.mainDbName) === normalizeMainDbBase(t.mainDbName) &&
              !["pending", "completed", "failed"].includes(other.status)
          )
      );
      if (!task) break;

      task.status = "converting";
      manager.activeTaskCount++;

      // 异步处理任务
      manager
        .processTask(task)
        .catch(error => {
          log.error(
            `[VibeLearningIndexQueue] Task failed for resource ${task.resourceId}: ${error}`
          );
        })
        .finally(() => {
          manager.activeTaskCount--;
          // 重新排队的任务仍需占据队列，直到成功或重试耗尽。
          if (task.status !== "pending") {
            const index = manager.queue.indexOf(task);
            if (index >= 0) {
              manager.queue.splice(index, 1);
            }
          }
          // 继续处理队列
          manager.processQueue();
        });
    }
  } finally {
    manager.isProcessing = false;
  }
}

/**
 * 处理单个任务
 */
export async function processTask(
  manager: Pick<
    VibeLearningIndexQueue,
    | "throwIfTaskStale"
    | "resourceFailures"
    | "processingStatus"
    | "taskProgressMap"
    | "emit"
    | "processNoteResource"
    | "processMaterialResource"
    | "processOnlineVideo"
    | "processMediaResource"
    | "getImageDescriptionConfig"
    | "createIndex"
    | "createEmbeddingOnly"
    | "isTaskStale"
  >,
  task: IndexTask
): Promise<void> {
  const { resourceId, projectId, mainDbName, originalPath, resourceName, type } = task;
  const startedAt = Date.now();

  try {
    let markdownContent: string | null = null;
    let markdownPath = task.markdownPath;

    manager.throwIfTaskStale(task, "task_start");
    updateUpgradeTaskState(task, "index", "running");
    manager.resourceFailures.delete(resourceId);

    // 获取资源信息以检查 sourceType
    const db = databaseModule.getDatabase(mainDbName);
    const resource = db ? VibeLearningResourceTable.getResourceById(db, resourceId) : null;
    const sourceType = resource?.sourceType;
    const sourceMetaInfo = resource?.sourceMetaInfo;

    // 转换阶段
    if (type === "full" || type === "convert_only") {
      // 检查是否是来自笔记的资源
      if (sourceType === "note" && sourceMetaInfo) {
        markdownContent = await manager.processNoteResource(resourceId, sourceMetaInfo, mainDbName);
      } else if (sourceType === "material" && sourceMetaInfo) {
        markdownContent = await manager.processMaterialResource(
          resourceId,
          sourceMetaInfo,
          mainDbName
        );
      } else if (sourceType && isOnlineVideoSourceType(sourceType) && sourceMetaInfo) {
        markdownContent = await manager.processOnlineVideo(
          resourceId,
          sourceType,
          sourceMetaInfo,
          resourceName,
          mainDbName,
          originalPath
        );
      } else {
        // 普通资源处理流程
        log.info(`[VibeLearningIndexQueue] Converting resource ${resourceId}`);

        // 如果是远程 URL，先下载到本地
        let localFilePath = originalPath;
        let needCleanup = false;

        if (isRemoteUrl(originalPath)) {
          manager.processingStatus.set(resourceId, "downloading");
          manager.emit("status-change", resourceId, "downloading");
          log.info(`[VibeLearningIndexQueue] Downloading remote file: ${originalPath}`);
          localFilePath = await downloadRemoteFile(originalPath);
          needCleanup = true;
          log.info(`[VibeLearningIndexQueue] Downloaded to: ${localFilePath}`);
        } else {
          localFilePath = resolveLibraryResourcePath(
            localFilePath,
            resourceContextForLocation(libraryRegistry.location(mainDbName))
          );
        }

        try {
          // 检查是否为媒体文件（视频/音频），走统一媒体处理管线
          if (isMediaFile(localFilePath)) {
            const sourceStableId = await buildSourceStableId(originalPath, localFilePath);
            markdownContent = await manager.processMediaResource(
              localFilePath,
              resourceId,
              resourceName,
              mainDbName,
              sourceStableId
            );
          } else {
            // 非媒体文件走 MarkItDown（PDF、Word、PPT 等）
            manager.processingStatus.set(resourceId, "converting");
            manager.emit("status-change", resourceId, "converting");

            const imageDescConfig = await manager.getImageDescriptionConfig();

            const result = await markitdownModule.convertFile({
              filePath: localFilePath,
              fileName: originalPath.split("/").pop() || "file",
              imageLlm: imageDescConfig,
            });

            if (!result.success || !result.textContent) {
              throw new Error(result.error || "Conversion failed");
            }

            markdownContent = result.textContent;
          }
        } finally {
          // 清理临时下载的文件
          if (needCleanup) {
            try {
              await fs.unlink(localFilePath);
              log.info(`[VibeLearningIndexQueue] Cleaned up temp file: ${localFilePath}`);
            } catch (e) {
              log.warn(`[VibeLearningIndexQueue] Failed to cleanup temp file: ${e}`);
            }
          }
        }
      }

      manager.throwIfTaskStale(task, "before_markdown_save");
      vibeLearningDBManager.invalidateResourceCard(
        mainDbName,
        projectId,
        resourceId,
        computeResourceContentHash(markdownContent)
      );
      // 始终保存完整 Markdown；长文档不再经过 LLM 分章/摘要。
      markdownPath = await saveMarkdown(
        mainDbName,
        projectId,
        resourceId,
        resourceName,
        markdownContent
      );

      log.info(
        `[VibeLearningIndexQueue] Saved markdown for resource ${resourceId}: ${markdownPath}`
      );

      manager.throwIfTaskStale(task, "before_markdown_commit");
      // 更新数据库中的 markdown_path
      await updateResourceMarkdownPath(mainDbName, resourceId, markdownPath);
      log.info(
        `[VibeLearningIndexQueue] Updated markdown path in database for resource ${resourceId}`
      );
    }

    // 索引阶段
    if (type === "full" || type === "index_only") {
      manager.throwIfTaskStale(task, "before_indexing");
      manager.processingStatus.set(resourceId, "indexing");
      manager.emit("status-change", resourceId, "indexing");

      log.info(`[VibeLearningIndexQueue] Indexing resource ${resourceId}`);

      if (!markdownContent && markdownPath) {
        const absolutePath = getAbsoluteMarkdownPath(markdownPath, mainDbName);
        markdownContent = await fs.readFile(absolutePath, "utf-8");
      }

      if (!markdownContent) {
        vibeLearningDBManager.invalidateResourceCard(mainDbName, projectId, resourceId);
        throw new Error("No markdown content to index");
      }

      vibeLearningDBManager.invalidateResourceCard(
        mainDbName,
        projectId,
        resourceId,
        computeResourceContentHash(markdownContent)
      );
      await manager.createIndex(mainDbName, projectId, resourceId, markdownContent, task);

      log.info(`[VibeLearningIndexQueue] Indexed resource ${resourceId}`);
    }

    // 仅 embedding 阶段（已有 FTS 索引但缺少向量索引）
    if (type === "embedding_only") {
      manager.throwIfTaskStale(task, "before_embedding");
      manager.processingStatus.set(resourceId, "embedding");
      manager.emit("status-change", resourceId, "embedding");

      log.info(`[VibeLearningIndexQueue] Generating embedding for resource ${resourceId}`);

      await manager.createEmbeddingOnly(mainDbName, projectId, resourceId, task);

      log.info(`[VibeLearningIndexQueue] Generated embedding for resource ${resourceId}`);
    }

    manager.throwIfTaskStale(task, "before_completed");
    // 完成
    task.status = "completed";
    manager.processingStatus.delete(resourceId);
    manager.taskProgressMap.delete(resourceId);
    manager.emit("status-change", resourceId, "completed");

    // 通知前端资源已更新，需要刷新资源列表
    sendToAllWindows("vibe-learning-resource-updated", {
      resourceId,
      projectId,
      mainDbName,
    });

    updateUpgradeTaskState(task, "index", "completed");
    if (
      (type === "full" || type === "index_only") &&
      markdownContent &&
      !task.skipCardGeneration &&
      !isUpgradeTaskCancelled(task, "card")
    ) {
      const accepted = scheduleResourceCardGeneration({
        mainDbName,
        projectId,
        resourceId,
        resourceName,
        content: markdownContent,
        force: task.forceCardRefresh,
        upgradeBatchId: task.upgradeBatchId,
        isCurrent: () => !manager.isTaskStale(task),
      });
      if (!accepted) updateUpgradeTaskState(task, "card", "failed");
    }

    log.info(`[VibeLearningIndexQueue] Completed task for resource ${resourceId}`);
  } catch (error) {
    if (isTaskStaleError(error) || manager.isTaskStale(task)) {
      updateUpgradeTaskState(task, "index", "cancelled");
      manager.processingStatus.delete(resourceId);
      manager.taskProgressMap.delete(resourceId);
      return;
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    const failureContext = {
      resourceId,
      projectId,
      mainDbName,
      type,
      stage: manager.processingStatus.get(resourceId) ?? task.status,
      attempt: task.retryCount + 1,
      elapsedMs: Date.now() - startedAt,
    };
    task.error = errorMessage;
    // 缺本地转录资源时重试不会有结果，直接失败让用户去下载
    const needsAssets = error instanceof ASRError && error.code === "needs-assets";

    // 重试逻辑
    if (!needsAssets && task.retryCount < 2) {
      task.retryCount++;
      task.status = "pending";
      updateUpgradeTaskState(task, "index", "queued");
      if (isUpgradeTaskCancelled(task, "index")) {
        task.status = "failed";
        manager.processingStatus.delete(resourceId);
        manager.taskProgressMap.delete(resourceId);
        sendToAllWindows("vibe-learning-status-change", resourceTaskStatus(task, "cancelled"));
        return;
      }
      manager.processingStatus.set(resourceId, "pending");
      manager.taskProgressMap.delete(resourceId);
      manager.emit("status-change", resourceId, "pending");
      log.warn("[VibeLearningIndexQueue] 资料处理失败，重新排队", failureContext, errorMessage);
      return;
    }

    // 标记为失败
    task.status = "failed";
    updateUpgradeTaskState(task, "index", "failed");
    manager.processingStatus.set(resourceId, "failed");
    manager.resourceFailures.set(resourceId, { error: errorMessage, needsAssets });
    manager.taskProgressMap.delete(resourceId);
    manager.emit("status-change", resourceId, "failed", errorMessage, needsAssets);

    log.error("[VibeLearningIndexQueue] 资料处理失败，重试已用尽", failureContext, errorMessage);
  }
}

/** 项目删除或关库时，使匹配作用域的全部排队与在途任务失效，防止继续写回孤儿文件与索引 */
export function invalidateTasksForScope(
  manager: Pick<
    VibeLearningIndexQueue,
    "queue" | "processingStatus" | "taskProgressMap" | "resourceFailures"
  >,
  scope: { mainDbName: string; projectId?: number; resourceId?: number }
): number {
  const targetDb = normalizeMainDbBase(scope.mainDbName);
  let invalidated = 0;
  for (let i = manager.queue.length - 1; i >= 0; i -= 1) {
    const task = manager.queue[i];
    if (normalizeMainDbBase(task.mainDbName) !== targetDb) continue;
    if (scope.projectId !== undefined && task.projectId !== scope.projectId) continue;
    if (scope.resourceId !== undefined && task.resourceId !== scope.resourceId) continue;
    task.superseded = true;
    updateUpgradeTaskState(task, "index", "cancelled");
    manager.processingStatus.delete(task.resourceId);
    manager.taskProgressMap.delete(task.resourceId);
    manager.resourceFailures.delete(task.resourceId);
    sendToAllWindows("vibe-learning-status-change", resourceTaskStatus(task, "cancelled"));
    if (task.status === "pending") {
      manager.queue.splice(i, 1);
    }
    invalidated += 1;
  }
  return invalidated;
}

/** 取消该项目仍在排队（未开始执行）的索引任务，保留正在进行的任务 */
export function cancelPendingProjectTasks(
  manager: Pick<
    VibeLearningIndexQueue,
    "queue" | "processingStatus" | "taskProgressMap" | "resourceFailures"
  >,
  mainDbName: string,
  projectId: number,
  batchId: string
): number {
  const targetDb = normalizeMainDbBase(mainDbName);
  let cancelled = 0;
  for (let i = manager.queue.length - 1; i >= 0; i -= 1) {
    const task = manager.queue[i];
    if (
      task.projectId === projectId &&
      normalizeMainDbBase(task.mainDbName) === targetDb &&
      task.upgradeBatchId === batchId &&
      task.status === "pending"
    ) {
      manager.queue.splice(i, 1);
      task.superseded = true;
      updateUpgradeTaskState(task, "index", "cancelled");
      const hasRunningTask = manager.queue.some(
        other =>
          other.resourceId === task.resourceId &&
          normalizeMainDbBase(other.mainDbName) === targetDb &&
          !other.superseded &&
          !["pending", "completed", "failed"].includes(other.status)
      );
      if (!hasRunningTask) {
        manager.processingStatus.delete(task.resourceId);
        manager.taskProgressMap.delete(task.resourceId);
        manager.resourceFailures.delete(task.resourceId);
        sendToAllWindows("vibe-learning-status-change", resourceTaskStatus(task, "cancelled"));
      }
      cancelled += 1;
    }
  }
  return cancelled;
}

export async function deleteResourceComplete(
  manager: VibeLearningIndexQueue,
  params: {
    resourceId: number;
    projectId: number;
    mainDbName: string;
    markdownPath?: string;
  }
): Promise<boolean> {
  const { resourceId, projectId, mainDbName, markdownPath } = params;
  const targetDb = normalizeMainDbBase(mainDbName);

  log.info(
    `[VibeLearningIndexQueue] Deleting resource complete: resourceId=${resourceId}, projectId=${projectId}`
  );

  try {
    // 1. 使队列中所有匹配任务失效（含正在执行的任务），避免完成后写回孤儿文件与索引
    for (let index = manager.queue.length - 1; index >= 0; index -= 1) {
      const queued = manager.queue[index];
      if (queued.resourceId !== resourceId || normalizeMainDbBase(queued.mainDbName) !== targetDb)
        continue;
      queued.superseded = true;
      updateUpgradeTaskState(queued, "index", "cancelled");
      sendToAllWindows("vibe-learning-status-change", resourceTaskStatus(queued, "cancelled"));
      if (queued.status === "pending") {
        manager.queue.splice(index, 1);
      }
      log.info(`[VibeLearningIndexQueue] Invalidated task for deleted resource ${resourceId}`);
    }

    // 清除处理状态与进度缓存
    manager.processingStatus.delete(resourceId);
    manager.resourceFailures.delete(resourceId);
    manager.taskProgressMap.delete(resourceId);

    // 2. 删除 FTS 和向量索引
    try {
      vibeLearningDBManager.removeIndex(mainDbName, projectId, resourceId);
      log.info(`[VibeLearningIndexQueue] Removed index for resource ${resourceId}`);
    } catch (error) {
      log.warn(
        `[VibeLearningIndexQueue] Failed to remove index for resource ${resourceId}: ${error}`
      );
      // 继续执行，不中断删除流程
    }

    // 3. 删除 Markdown 文件
    if (markdownPath) {
      try {
        const absolutePath = getAbsoluteMarkdownPath(markdownPath, mainDbName);
        await fs.unlink(absolutePath);
        log.info(`[VibeLearningIndexQueue] Deleted markdown file: ${absolutePath}`);
      } catch (error) {
        log.warn(`[VibeLearningIndexQueue] Failed to delete markdown file: ${error}`);
        // 继续执行，不中断删除流程
      }
    }

    // 4. 删除数据库记录
    const db = databaseModule.getDatabase(mainDbName);
    if (db) {
      VibeLearningResourceTable.deleteResource(db, resourceId);
      log.info(`[VibeLearningIndexQueue] Deleted database record for resource ${resourceId}`);
    }

    log.info(`[VibeLearningIndexQueue] Successfully deleted resource ${resourceId} completely`);
    return true;
  } catch (error) {
    log.error(`[VibeLearningIndexQueue] Error deleting resource complete: ${error}`);
    return false;
  }
}
