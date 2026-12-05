import { randomUUID } from "node:crypto";
import type { VLProjectUpgradeBatch, VLUpgradePhase } from "@/types/vibe-learning";
import { normalizeMainDbBase } from "../utils/index-db-storage";
import type { VLIndexInvalidation } from "../vibe-learning-db";
import { sendToAllWindows } from "./broadcast";

type Stage = "index" | "card";
type State = "queued" | "running" | "completed" | "failed" | "cancelled";
interface BatchResource {
  resourceId: number;
  name: string;
  index?: State;
  card?: State;
}
interface UpgradeBatch {
  id: string;
  mainDbName: string;
  projectId: number;
  revision: number;
  stopped: boolean;
  resources: BatchResource[];
}
export interface UpgradeTaskScope {
  mainDbName: string;
  projectId: number;
  resourceId: number;
  upgradeBatchId?: string;
}

const batches = new Map<string, UpgradeBatch>();
const scopeKey = (mainDbName: string, projectId: number) =>
  JSON.stringify([normalizeMainDbBase(mainDbName), projectId]);

function phaseOf(resource: BatchResource): VLUpgradePhase {
  if (resource.index === "running") return "indexing";
  if (resource.card === "running") return "card";
  if (resource.index === "queued" || resource.card === "queued") return "queued";
  if (resource.index === "failed" || resource.card === "failed") return "failed";
  if (resource.index === "cancelled" || resource.card === "cancelled") return "cancelled";
  return "completed";
}

function snapshot(batch: UpgradeBatch): VLProjectUpgradeBatch {
  return {
    id: batch.id,
    mainDbName: batch.mainDbName,
    projectId: batch.projectId,
    revision: batch.revision,
    resources: batch.resources.map(resource => ({
      resourceId: resource.resourceId,
      name: resource.name,
      phase: phaseOf(resource),
    })),
  };
}

export function notifyUpgradeStatusChanged(scope: { mainDbName: string; projectId: number }): void {
  sendToAllWindows("vibe-learning-upgrade-status-change", {
    mainDbName: normalizeMainDbBase(scope.mainDbName),
    projectId: scope.projectId,
  });
}

function changed(batch: UpgradeBatch): void {
  batch.revision += 1;
  notifyUpgradeStatusChanged(batch);
}

export function getProjectUpgradeBatch(
  mainDbName: string,
  projectId: number
): VLProjectUpgradeBatch | null {
  const batch = batches.get(scopeKey(mainDbName, projectId));
  return batch ? snapshot(batch) : null;
}

export function createUpgradeBatch(
  mainDbName: string,
  projectId: number,
  resources: Array<{ resourceId: number; name: string; index: boolean; card: boolean }>
): string {
  const key = scopeKey(mainDbName, projectId);
  const existing = batches.get(key);
  if (
    existing?.resources.some(resource => ["queued", "indexing", "card"].includes(phaseOf(resource)))
  ) {
    throw new Error("该 Notebook 已有升级任务正在执行");
  }
  const batch: UpgradeBatch = {
    id: randomUUID(),
    mainDbName: normalizeMainDbBase(mainDbName),
    projectId,
    revision: 0,
    stopped: false,
    resources: resources.map(resource => ({
      resourceId: resource.resourceId,
      name: resource.name,
      ...(resource.index ? { index: "queued" as const } : {}),
      ...(resource.card ? { card: "queued" as const } : {}),
    })),
  };
  batches.set(key, batch);
  changed(batch);
  return batch.id;
}

function findResource(scope: UpgradeTaskScope) {
  const batch = batches.get(scopeKey(scope.mainDbName, scope.projectId));
  if (!scope.upgradeBatchId || batch?.id !== scope.upgradeBatchId) return null;
  const resource = batch.resources.find(item => item.resourceId === scope.resourceId);
  return resource ? { batch, resource } : null;
}

export function isUpgradeTaskCancelled(scope: UpgradeTaskScope, stage: Stage): boolean {
  if (!scope.upgradeBatchId) return false;
  const entry = findResource(scope);
  return !entry || entry.resource[stage] === undefined || entry.resource[stage] === "cancelled";
}

export function updateUpgradeTaskState(
  scope: UpgradeTaskScope,
  stage: Stage,
  state: State
): boolean {
  const entry = findResource(scope);
  if (!entry) return false;
  const { batch, resource } = entry;
  const current = resource[stage];
  if (!current || current === state || ["completed", "failed", "cancelled"].includes(current))
    return false;
  resource[stage] = state === "queued" && batch.stopped ? "cancelled" : state;
  if (stage === "index" && ["failed", "cancelled"].includes(resource[stage])) {
    if (resource.card === "queued") resource.card = "cancelled";
  }
  changed(batch);
  return true;
}

export function stopPendingUpgradeTasks(
  mainDbName: string,
  projectId: number,
  batchId: string
): boolean {
  const batch = batches.get(scopeKey(mainDbName, projectId));
  if (batch?.id !== batchId) return false;
  batch.stopped = true;
  for (const resource of batch.resources) {
    if (resource.index === "queued") resource.index = "cancelled";
    if (resource.card === "queued") resource.card = "cancelled";
  }
  changed(batch);
  return true;
}

export function invalidateUpgradeBatches(scope?: VLIndexInvalidation): void {
  for (const [key, batch] of batches) {
    if (
      scope &&
      (normalizeMainDbBase(scope.mainDbName) !== batch.mainDbName ||
        (scope.projectId !== undefined && scope.projectId !== batch.projectId))
    )
      continue;
    batches.delete(key);
    notifyUpgradeStatusChanged(batch);
  }
}
