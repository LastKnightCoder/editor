import { invoke } from "@/electron";
import { queryClient } from "@/queryClient";
import type {
  VLResource,
  VLResourceStatus,
  CreateVLResource,
  UpdateVLResource,
  VLNote,
  CreateVLNote,
  UpdateVLNote,
  VLNoteType,
  VLResourceTaskStatus,
  VLResourceProcessingStatus,
  VLResourceCardSummary,
  VLResourceOutlineItem,
  VLProjectUpgradeCancelResult,
  VLProjectUpgradeCancelRequest,
  VLProjectUpgradeRequest,
  VLProjectUpgradeResult,
  VLProjectUpgradeStatus,
} from "@/types/vibe-learning";

export type VLAddTaskResult =
  | { accepted: true; reason: "queued_new" | "updated_pending" }
  | {
      accepted: false;
      reason: "already_running";
      currentStatus: VLResourceStatus;
    };

export const createVLResource = async (params: CreateVLResource): Promise<VLResource> => {
  const resource = await invoke<VLResource>("vl-create-resource", params);
  invalidateResourceCount();
  return resource;
};

export const ensureVLOnlineVideoResources = async (
  params: CreateVLResource[]
): Promise<VLResource[]> => {
  const resources = await invoke<VLResource[]>("vl-ensure-online-video-resources", params);
  invalidateResourceCount();
  return resources;
};

function invalidateResourceCount() {
  void queryClient.invalidateQueries({ queryKey: ["vibe-learning", "list"] });
}

export const ensureVLNoteResource = async (params: {
  projectId: number;
  mainDbName: string;
  contentId: number;
  title: string;
  noteType: VLNoteType | string;
  originalId: number;
  enqueueIndex?: boolean;
}): Promise<{ resource: VLResource; created: boolean }> => {
  const result = await invoke<{ resource: VLResource; created: boolean }>(
    "vl-ensure-note-resource",
    {
      projectId: params.projectId,
      contentId: params.contentId,
      title: params.title,
      noteType: params.noteType,
      originalId: params.originalId,
    }
  );

  // 资源已落库，即使后续索引入队失败，列表数量也应刷新。
  if (result.created) invalidateResourceCount();

  if (result.created && params.enqueueIndex !== false) {
    await addVLIndexTask({
      resourceId: result.resource.id,
      projectId: params.projectId,
      mainDbName: params.mainDbName,
      originalPath: result.resource.originalPath,
      resourceName: result.resource.name,
      type: "full",
    });
  }

  return result;
};

export const updateVLResource = async (params: UpdateVLResource): Promise<VLResource | null> => {
  return await invoke("vl-update-resource", params);
};

export const deleteVLResource = async (id: number): Promise<boolean> => {
  const deleted = await invoke<boolean>("vl-delete-resource", id);
  if (deleted) invalidateResourceCount();
  return deleted;
};

export const deleteVLResourceComplete = async (params: {
  resourceId: number;
  projectId: number;
  mainDbName: string;
  markdownPath?: string;
}): Promise<boolean> => {
  const deleted = await invoke<boolean>("vl-delete-resource-complete", params);
  if (deleted) invalidateResourceCount();
  return deleted;
};

/**
 * 根据项目 ID 获取所有资源
 */
export const getVLResourcesByProjectId = async (projectId: number): Promise<VLResource[]> => {
  return await invoke("vl-get-resources-by-project", projectId);
};

export const reorderVLResources = async (
  projectId: number,
  orderedIds: number[]
): Promise<number> => {
  return await invoke("vl-reorder-resources", { projectId, orderedIds });
};

/**
 * 添加索引任务到队列
 */
export const addVLIndexTask = async (params: {
  resourceId: number;
  projectId: number;
  mainDbName: string;
  originalPath: string;
  resourceName: string;
  markdownPath?: string;
  type: "full" | "convert_only" | "index_only";
}): Promise<VLAddTaskResult> => {
  return await invoke("vl-add-index-task", params);
};

export const getVLResourceStatuses = async (
  resourceIds: number[]
): Promise<Record<number, VLResourceProcessingStatus>> => {
  return await invoke("vl-get-resource-statuses", resourceIds);
};

export const computeVLResourceStatuses = async (params: {
  mainDbName: string;
  resources: Array<{
    id: number;
    projectId: number;
    markdownPath: string | null;
    originalPath?: string;
    sourceType?: string | null;
    sourceMetaInfo?: string | null;
  }>;
}): Promise<Record<number, VLResourceStatus>> => {
  return await invoke("vl-compute-resource-statuses", params);
};

export const getVLActiveTasks = async (): Promise<VLResourceTaskStatus[]> => {
  const { withModule } = await import("./module-init");
  return withModule("vibe-learning-index-queue", () => invoke("vl-get-active-tasks"));
};

/**
 * 搜索 Vibe Learning 内容
 */
export const searchVLContent = async (params: {
  projectId: number;
  mainDbName: string;
  query: string;
  limit?: number;
  resourceIds?: number[];
}): Promise<
  Array<{
    resourceId: number;
    resourceName: string;
    content: string;
    displayContent?: string;
    searchContent?: string;
    score: number;
    chunkIndex?: number;
    chunkLevel?: "resource" | "passage";
    chunkStartLine?: number;
    chunkEndLine?: number;
    startOffset?: number;
    endOffset?: number;
    charCount?: number;
    headingPath?: string;
    whyMatched?: string;
    rrfScore?: number;
  }>
> => {
  return await invoke("vl-search-content", params);
};

export type VLEmbeddingSwitchReason = "config_switch" | "model_switch";

export interface VLRebuildAfterEmbeddingSwitchResult {
  reinitOk: boolean;
  queued: number;
  droppedPending: number;
  previousGeneration: number;
  currentGeneration: number;
  reason: VLEmbeddingSwitchReason;
}

/**
 * 读取资源的完整 Markdown 内容
 */
export const readVLResourceContent = async (
  projectId: number,
  resourceName: string | undefined,
  mainDbName: string,
  options?: {
    resourceId?: number;
    allowedResourceIds?: number[];
  }
): Promise<{
  success: boolean;
  content?: string;
  totalLines?: number;
  totalChars?: number;
  truncated?: boolean;
  outline?: {
    totalLines: number;
    totalChars: number;
    mode: "headings" | "transcript" | "segments";
    sections: VLResourceOutlineItem["sections"];
    truncated?: boolean;
    nextSection?: number;
  };
  resourceId?: number;
  resourceName?: string;
  error?: string;
}> => {
  return await invoke("vl-read-markdown-content", {
    projectId,
    ...(resourceName !== undefined ? { resourceName } : {}),
    ...(options?.resourceId !== undefined ? { resourceId: options.resourceId } : {}),
    ...(options?.allowedResourceIds !== undefined
      ? { allowedResourceIds: options.allowedResourceIds }
      : {}),
    mainDbName,
  });
};

/**
 * 按行范围读取资源的 Markdown 内容
 */
export const readVLResourceLines = async (params: {
  projectId: number;
  mainDbName: string;
  resourceId?: number;
  resourceName?: string;
  startLine: number;
  endLine: number;
  allowedResourceIds?: number[];
  maxChars?: number;
}): Promise<{
  success: boolean;
  content?: string;
  resourceId?: number;
  startLine?: number;
  endLine?: number;
  totalLines?: number;
  resourceName?: string;
  truncated?: boolean;
  startOffset?: number;
  endOffset?: number;
  partialLine?: boolean;
  nextLine?: number;
  nextOffset?: number;
  error?: string;
}> => {
  return await invoke("vl-read-resource-lines", params);
};

export const readVLResourceRange = async (params: {
  projectId: number;
  mainDbName: string;
  resourceId?: number;
  resourceName?: string;
  startOffset: number;
  endOffset: number;
  allowedResourceIds?: number[];
  maxChars?: number;
}): Promise<{
  success: boolean;
  content?: string;
  resourceId?: number;
  resourceName?: string;
  startOffset?: number;
  endOffset?: number;
  totalChars?: number;
  truncated?: boolean;
  error?: string;
}> => {
  return await invoke("vl-read-resource-range", params);
};

export const readVLResourceDocument = (
  params: import("../../shared/vibe-learning-reading").VLResourceDocumentRequest
): Promise<import("../../shared/vibe-learning-reading").VLResourceDocumentResult> =>
  invoke("vl-read-resource-document", params);

export const cancelVLResourceDocument = (requestId: string): Promise<void> =>
  invoke("vl-cancel-resource-document", requestId);

export const getVLResourceOutlines = async (params: {
  projectId: number;
  mainDbName: string;
  resourceIds?: number[];
  allowedResourceIds?: number[];
  maxDepth?: number;
  maxSections?: number;
  startSection?: number;
}): Promise<{
  success: boolean;
  totalChars: number;
  statsComplete?: boolean;
  resources: VLResourceOutlineItem[];
  error?: string;
}> => {
  return await invoke("vl-get-resource-outlines", params);
};

export const getVLResourceCards = async (params: {
  projectId: number;
  mainDbName: string;
  resourceIds?: number[];
  allowedResourceIds?: number[];
}): Promise<{
  success: boolean;
  cards: VLResourceCardSummary[];
  error?: string;
}> => {
  return await invoke("vl-get-resource-cards", params);
};

export const getVLProjectUpgradeStatus = async (params: {
  projectId: number;
  mainDbName: string;
}): Promise<VLProjectUpgradeStatus> => {
  return await invoke("vl-get-project-upgrade-status", params);
};

export const upgradeVLProjectResources = async (
  params: VLProjectUpgradeRequest
): Promise<VLProjectUpgradeResult> => {
  return await invoke("vl-upgrade-project-resources", params);
};

export const cancelVLProjectUpgrade = async (
  params: VLProjectUpgradeCancelRequest
): Promise<VLProjectUpgradeCancelResult> => {
  return await invoke("vl-cancel-project-upgrade", params);
};

export const grepVLResourceContent = async (params: {
  projectId: number;
  mainDbName: string;
  query: string;
  isRegex?: boolean;
  ignoreCase?: boolean;
  limit?: number;
  resourceIds?: number[];
}): Promise<{
  success: boolean;
  query: string;
  results: Array<{
    resourceId: number;
    resourceName: string;
    lineNumber: number;
    startOffset: number;
    endOffset: number;
    matchedText: string;
    preview: string;
  }>;
  error?: string;
}> => {
  return await invoke("vl-grep-content", params);
};

// ==================== VL 笔记相关 ====================

/**
 * 创建 VL 笔记
 */
export const createVLNote = async (params: CreateVLNote): Promise<VLNote> => {
  return await invoke("vl-note:create", params);
};

/**
 * 更新 VL 笔记
 */
export const updateVLNote = async (params: UpdateVLNote): Promise<VLNote | null> => {
  return await invoke("vl-note:update", params);
};

/**
 * 删除 VL 笔记
 */
export const deleteVLNote = async (id: number): Promise<number> => {
  return await invoke("vl-note:delete", id);
};

/**
 * 根据项目 ID 获取所有 VL 笔记
 */
export const getVLNotesByProjectId = async (projectId: number): Promise<VLNote[]> => {
  return await invoke("vl-note:list-by-project", projectId);
};
