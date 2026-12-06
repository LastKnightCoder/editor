import { promises as fs } from "node:fs";
import { extractMarkdownOutline } from "../../utils/markdown-outline";
import databaseModule from "../database";
import VibeLearningResourceTable from "../tables/vibe-learning-resource";
import vibeLearningDBManager, {
  computeResourceContentHash,
  CURRENT_VL_INDEX_VERSION,
} from "../vibe-learning-db";
import type {
  VLProjectUpgradeCancelRequest,
  VLProjectUpgradeCancelResult,
  VLProjectUpgradeRequest,
  VLProjectUpgradeResult,
  VLProjectUpgradeStatus,
} from "@/types/vibe-learning";
import type { VibeLearningIndexQueue } from "./index";
import { normalizeMainDbBase } from "../utils/index-db-storage";
import {
  createUpgradeBatch,
  getProjectUpgradeBatch,
  isUpgradeTaskCancelled,
  stopPendingUpgradeTasks,
  updateUpgradeTaskState,
} from "./upgrade-batches";
import { getAbsoluteMarkdownPath } from "./markdown-store";
import { cancelPendingProjectTasks } from "./queue";
import { shouldForceFullOnUpgrade } from "./source-registry";
import {
  cancelPendingResourceCardTasks,
  getProjectCardTaskStates,
  getResourceCardModelInfo,
  initializeResourceCardQueue,
  scheduleResourceCardGeneration,
} from "./resource-card";

type UpgradeHost = Pick<
  VibeLearningIndexQueue,
  "queue" | "queueGeneration" | "processingStatus" | "addTask" | "getEmbeddingConfig"
>;
type CancelHost = Pick<
  VibeLearningIndexQueue,
  "queue" | "processingStatus" | "taskProgressMap" | "resourceFailures"
>;
const normalizeDb = normalizeMainDbBase;

/** 查询当前 Notebook 资料的新版索引与轻量名片覆盖情况，以及将使用的模型配置 */
export async function getProjectUpgradeStatus(
  manager: Pick<UpgradeHost, "queue" | "processingStatus" | "getEmbeddingConfig">,
  params: { projectId: number; mainDbName: string }
): Promise<VLProjectUpgradeStatus> {
  const { projectId, mainDbName } = params;
  const db = databaseModule.getDatabase(mainDbName);
  const [embeddingConfig, cardModel] = await Promise.all([
    manager.getEmbeddingConfig(),
    getResourceCardModelInfo(),
  ]);

  if (!db?.open || databaseModule.getDatabase(mainDbName) !== db) {
    return {
      currentIndexVersion: CURRENT_VL_INDEX_VERSION,
      embeddingModel: embeddingConfig?.model ?? null,
      cardModel: cardModel ? { modelId: cardModel.modelId, slot: cardModel.slot } : null,
      resources: [],
      batch: null,
    };
  }

  const resources = VibeLearningResourceTable.getResourcesByProjectId(db, projectId);
  const readyIds = resources.filter(r => Boolean(r.markdownPath)).map(r => r.id);
  const indexVersions = vibeLearningDBManager.getResourceIndexVersions(
    mainDbName,
    projectId,
    readyIds
  );
  const cards = vibeLearningDBManager.getResourceCards(mainDbName, projectId, readyIds);
  const cardTasks = getProjectCardTaskStates(mainDbName, projectId);
  const activeCardSet = new Set(cardTasks.activeIds);
  const queuedCardSet = new Set(cardTasks.queuedIds);

  const targetDb = normalizeDb(mainDbName);
  const queuedIndexSet = new Set(
    manager.queue
      .filter(
        task =>
          task.projectId === projectId &&
          normalizeDb(task.mainDbName) === targetDb &&
          !task.superseded &&
          task.status === "pending"
      )
      .map(task => task.resourceId)
  );
  const runningIndexMap = new Map(
    manager.queue
      .filter(
        task =>
          task.projectId === projectId &&
          normalizeDb(task.mainDbName) === targetDb &&
          !task.superseded &&
          task.status !== "pending" &&
          task.status !== "completed" &&
          task.status !== "failed"
      )
      .map(task => [task.resourceId, manager.processingStatus.get(task.resourceId) ?? task.status])
  );

  return {
    currentIndexVersion: CURRENT_VL_INDEX_VERSION,
    embeddingModel: embeddingConfig?.model ?? null,
    cardModel: cardModel ? { modelId: cardModel.modelId, slot: cardModel.slot } : null,
    batch: getProjectUpgradeBatch(mainDbName, projectId),
    resources: resources.map(resource => {
      const ready = Boolean(resource.markdownPath);
      const version = indexVersions.get(resource.id) ?? 0;
      const indexUpToDate = ready && version >= CURRENT_VL_INDEX_VERSION;
      const hasCard = ready && cards.has(resource.id);
      const runningStatus = runningIndexMap.get(resource.id);
      const activePhase = runningStatus
        ? "indexing"
        : activeCardSet.has(resource.id)
          ? "card"
          : queuedIndexSet.has(resource.id) || queuedCardSet.has(resource.id)
            ? "queued"
            : undefined;
      return {
        resourceId: resource.id,
        name: resource.name,
        resourceType: resource.resourceType,
        ready,
        indexUpToDate,
        hasCard,
        ...(activePhase ? { activePhase } : {}),
      };
    }),
  };
}

/** 按用户确认的清单调度；每次提交独立追踪索引和名片阶段。 */
export async function upgradeProjectResources(
  manager: UpgradeHost,
  params: VLProjectUpgradeRequest
): Promise<VLProjectUpgradeResult> {
  const { projectId, mainDbName, forceCardRefresh = false } = params;
  const result: VLProjectUpgradeResult = {
    queuedIndexIds: [],
    queuedCardOnlyIds: [],
    skippedIds: [],
    batch: null,
  };
  const db = databaseModule.getDatabase(mainDbName);
  if (!db?.open) return result;
  initializeResourceCardQueue();
  const generation = manager.queueGeneration;
  const connectionId = databaseModule.commandConnection(mainDbName).connectionId;
  const resources = VibeLearningResourceTable.getResourcesByProjectId(db, projectId);
  const byId = new Map(resources.map(resource => [resource.id, resource]));
  const indexSet = new Set(params.indexResourceIds);
  const cardSet = new Set(params.cardResourceIds);
  const isBusy = (resourceId: number) => {
    const cards = getProjectCardTaskStates(mainDbName, projectId);
    return (
      cards.activeIds.includes(resourceId) ||
      cards.queuedIds.includes(resourceId) ||
      manager.queue.some(
        task =>
          task.resourceId === resourceId &&
          !task.superseded &&
          normalizeDb(task.mainDbName) === normalizeDb(mainDbName) &&
          !["completed", "failed"].includes(task.status)
      )
    );
  };
  const candidates: typeof resources = [];
  for (const id of new Set([...indexSet, ...cardSet])) {
    const resource = byId.get(id);
    if (!Number.isSafeInteger(id) || id <= 0 || !resource?.markdownPath || isBusy(id)) {
      result.skippedIds.push(id);
    } else {
      candidates.push(resource);
    }
  }
  if (candidates.length === 0) return result;
  const batchId = createUpgradeBatch(
    mainDbName,
    projectId,
    candidates.map(resource => ({
      resourceId: resource.id,
      name: resource.name,
      index: indexSet.has(resource.id),
      card: cardSet.has(resource.id),
    }))
  );
  const scopeOf = (resourceId: number) => ({
    mainDbName,
    projectId,
    resourceId,
    upgradeBatchId: batchId,
  });
  const isCurrent = (resource: (typeof candidates)[number], stage: "index" | "card") => {
    if (
      manager.queueGeneration !== generation ||
      !db.open ||
      databaseModule.getDatabase(mainDbName) !== db ||
      isUpgradeTaskCancelled(scopeOf(resource.id), stage)
    )
      return false;
    const current = VibeLearningResourceTable.getResourceById(db, resource.id);
    return current?.projectId === projectId && current.markdownPath === resource.markdownPath;
  };

  for (const resource of candidates.filter(item => indexSet.has(item.id))) {
    const forceFull = shouldForceFullOnUpgrade(resource.sourceType);
    const queued = manager.addTask({
      ...scopeOf(resource.id),
      connectionId,
      originalPath: resource.originalPath,
      resourceName: resource.name,
      markdownPath: resource.markdownPath ?? undefined,
      type: forceFull ? "full" : "index_only",
      skipCardGeneration: !cardSet.has(resource.id),
      forceCardRefresh,
    });
    if (queued.accepted) result.queuedIndexIds.push(resource.id);
    else {
      updateUpgradeTaskState(scopeOf(resource.id), "index", "cancelled");
      result.skippedIds.push(resource.id);
    }
  }

  for (const resource of candidates.filter(item => !indexSet.has(item.id))) {
    const scope = scopeOf(resource.id);
    try {
      if (!resource.markdownPath || !isCurrent(resource, "card")) {
        updateUpgradeTaskState(scope, "card", "cancelled");
        result.skippedIds.push(resource.id);
        continue;
      }
      const snapshot = vibeLearningDBManager
        .getResourceOutlines(mainDbName, projectId, [resource.id])
        .get(resource.id);
      const absolutePath = getAbsoluteMarkdownPath(resource.markdownPath, mainDbName);
      const before = await fs.stat(absolutePath);
      const fingerprint = `${before.size}:${before.mtimeMs}:${before.ctimeMs}`;
      const content = await fs.readFile(absolutePath, "utf-8");
      const after = await fs.stat(absolutePath);
      if (!isCurrent(resource, "card")) {
        updateUpgradeTaskState(scope, "card", "cancelled");
        result.skippedIds.push(resource.id);
        continue;
      }
      if (`${after.size}:${after.mtimeMs}:${after.ctimeMs}` !== fingerprint) {
        throw new Error("资料已更新，请重新提交升级");
      }
      if (!content.trim()) throw new Error("资料正文为空");
      if (isBusy(resource.id)) {
        updateUpgradeTaskState(scope, "card", "cancelled");
        result.skippedIds.push(resource.id);
        continue;
      }
      const contentHash = computeResourceContentHash(content);
      let outline = {
        ...(snapshot?.outline?.contentHash === contentHash
          ? snapshot.outline
          : extractMarkdownOutline(content)),
        sourceFingerprint: fingerprint,
        contentHash,
      };
      const saved = vibeLearningDBManager.upsertResourceOutline(
        mainDbName,
        projectId,
        resource.id,
        outline,
        snapshot?.serialized ?? null
      );
      if (!saved) {
        const current = vibeLearningDBManager
          .getResourceOutlines(mainDbName, projectId, [resource.id])
          .get(resource.id)?.outline;
        if (!current || current.contentHash !== contentHash)
          throw new Error("大纲未能保存，请重新提交升级");
        outline = { ...current, sourceFingerprint: fingerprint, contentHash };
      }
      const accepted = scheduleResourceCardGeneration({
        ...scope,
        resourceName: resource.name,
        content,
        outline,
        force: forceCardRefresh,
        isCurrent: () => isCurrent(resource, "card"),
      });
      if (!accepted) throw new Error("名片任务未能加入队列");
      result.queuedCardOnlyIds.push(resource.id);
    } catch (error) {
      const current = isCurrent(resource, "card");
      updateUpgradeTaskState(scope, "card", current ? "failed" : "cancelled");
      if (current)
        console.warn(
          "[VibeLearningUpgrade] 资料名片升级失败",
          { projectId, resourceId: resource.id },
          error
        );
      result.skippedIds.push(resource.id);
    }
  }
  result.batch = getProjectUpgradeBatch(mainDbName, projectId);
  return result;
}

/** 停止本批次未开始的阶段，运行中的索引或名片继续收尾。 */
export function cancelProjectUpgrade(
  manager: CancelHost,
  params: VLProjectUpgradeCancelRequest
): VLProjectUpgradeCancelResult {
  const { mainDbName, projectId, batchId } = params;
  if (!stopPendingUpgradeTasks(mainDbName, projectId, batchId)) {
    return { cancelledIndexCount: 0, cancelledCardCount: 0 };
  }
  const cancelledIndexCount = cancelPendingProjectTasks(manager, mainDbName, projectId, batchId);
  const cancelledCardCount = cancelPendingResourceCardTasks(mainDbName, projectId, batchId);
  return { cancelledIndexCount, cancelledCardCount };
}
