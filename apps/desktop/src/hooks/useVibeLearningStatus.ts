import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { computeVLResourceStatuses, getVLResourceStatuses } from "@/commands";
import { useMemoizedFn } from "ahooks";
import type {
  VLResource,
  VLResourceStatus,
  VLResourceTaskStatus,
  TaskProgress,
  VLResourceFailure,
} from "@/types/vibe-learning";
import { on, off } from "@/electron";

interface StatusChangeData {
  resourceId: number;
  mainDbName?: string;
  status: VLResourceTaskStatus["status"];
  error?: string;
  needsAssets?: boolean;
  taskProgress?: TaskProgress;
}

const normalizeDbName = (dbName: string | undefined): string =>
  (dbName ?? "").trim().replace(/\.db$/, "");

const normalizeQueueStatus = (status: unknown): VLResourceStatus | null => {
  if (status === "embedding") return "indexing";
  if (status === "need_embedding") return "need_index";
  if (status === null || status === undefined || status === "completed" || status === "cancelled")
    return null;
  if (typeof status === "string" && Object.hasOwn(statusConfig, status))
    return status as VLResourceStatus;
  console.warn("[Notebook] 收到未知资料处理状态", { status });
  return null;
};

const normalizeComputedStatus = (status: unknown): VLResourceStatus => {
  if (status === "embedding") return "indexing";
  if (status === "need_embedding") return "need_index";
  if (typeof status === "string" && Object.hasOwn(statusConfig, status)) {
    return status as VLResourceStatus;
  }
  return "pending";
};

const toStatusRequestItem = (resource: VLResource) => ({
  id: resource.id,
  projectId: resource.projectId,
  markdownPath: resource.markdownPath,
  originalPath: resource.originalPath,
  sourceType: resource.sourceType,
  sourceMetaInfo: resource.sourceMetaInfo,
});

const useIndexingStatus = (resourceIds?: number[], mainDbName?: string) => {
  const [statusMap, setStatusMap] = useState<Map<number, VLResourceStatus>>(new Map());
  const [progressMap, setProgressMap] = useState<Map<number, TaskProgress>>(new Map());
  const [failureMap, setFailureMap] = useState<Map<number, VLResourceFailure>>(new Map());
  const eventVersions = useRef(new Map<number, number>());
  const normalizedTargetDb = normalizeDbName(mainDbName);
  const normalizedResourceIds = useMemo(
    () =>
      Array.from(new Set(resourceIds || []))
        .filter(id => Number.isInteger(id) && id > 0)
        .sort((a, b) => a - b),
    [resourceIds]
  );
  const resourceIdsKey = normalizedResourceIds.join(",");

  useEffect(() => {
    const handler = (_: unknown, data: StatusChangeData) => {
      if (
        normalizedTargetDb &&
        data.mainDbName &&
        normalizeDbName(data.mainDbName) !== normalizedTargetDb
      ) {
        return;
      }
      eventVersions.current.set(
        data.resourceId,
        (eventVersions.current.get(data.resourceId) ?? 0) + 1
      );
      const status = normalizeQueueStatus(data.status);
      setFailureMap(prev => {
        const current = prev.get(data.resourceId);
        if (status === "failed" && data.error) {
          if (current?.error === data.error && current?.needsAssets === data.needsAssets) {
            return prev;
          }
          const next = new Map(prev);
          next.set(data.resourceId, { error: data.error, needsAssets: data.needsAssets });
          return next;
        }
        if (!current) return prev;
        const next = new Map(prev);
        next.delete(data.resourceId);
        return next;
      });
      setStatusMap(prev => {
        if (status === null) {
          if (!prev.has(data.resourceId)) return prev;
          const next = new Map(prev);
          next.delete(data.resourceId);
          return next;
        }
        if (prev.get(data.resourceId) === status) return prev;
        const next = new Map(prev);
        next.set(data.resourceId, status);
        return next;
      });

      const taskProgress = data.taskProgress;
      setProgressMap(prev => {
        const next = new Map(prev);
        if (status && status !== "failed" && taskProgress) {
          next.set(data.resourceId, taskProgress);
        } else {
          next.delete(data.resourceId);
        }
        return next;
      });
    };

    on("vibe-learning-status-change", handler);
    return () => {
      off("vibe-learning-status-change", handler);
    };
  }, [normalizedTargetDb]);

  useEffect(() => {
    if (normalizedResourceIds.length === 0) {
      return;
    }

    let disposed = false;
    const snapshotVersions = new Map(eventVersions.current);
    const syncSnapshot = async () => {
      try {
        const snapshot = await getVLResourceStatuses(normalizedResourceIds);

        if (disposed) {
          return;
        }

        // 查询期间收到的实时事件比快照更新，不能被旧快照覆盖。
        const items = normalizedResourceIds
          .filter(
            resourceId => eventVersions.current.get(resourceId) === snapshotVersions.get(resourceId)
          )
          .map(resourceId => ({
            resourceId,
            status: normalizeQueueStatus(snapshot[resourceId]?.status),
            taskProgress: snapshot[resourceId]?.taskProgress,
            error: snapshot[resourceId]?.error,
            needsAssets: snapshot[resourceId]?.needsAssets,
          }));

        setStatusMap(prev => {
          let changed = false;
          for (const { resourceId, status } of items) {
            if (status ? prev.get(resourceId) !== status : prev.has(resourceId)) {
              changed = true;
              break;
            }
          }
          if (!changed) return prev;
          const next = new Map(prev);
          for (const { resourceId, status } of items) {
            if (status) {
              next.set(resourceId, status);
            } else {
              next.delete(resourceId);
            }
          }
          return next;
        });

        setProgressMap(prev => {
          const next = new Map(prev);
          for (const { resourceId, status, taskProgress } of items) {
            if (status && status !== "failed" && taskProgress) {
              next.set(resourceId, taskProgress);
            } else {
              next.delete(resourceId);
            }
          }
          return next;
        });
        setFailureMap(prev => {
          const next = new Map(prev);
          for (const { resourceId, status, error, needsAssets } of items) {
            if (status === "failed" && error) next.set(resourceId, { error, needsAssets });
            else next.delete(resourceId);
          }
          return next;
        });
      } catch (error) {
        console.error("Failed to sync vibe learning status snapshot:", error);
      }
    };

    syncSnapshot();
    return () => {
      disposed = true;
    };
  }, [resourceIdsKey]);

  return { statusMap, progressMap, failureMap };
};

export const computeResourceStatus = async (
  resource: VLResource,
  mainDbName: string,
  queueStatus: VLResourceStatus | null
): Promise<VLResourceStatus> => {
  if (queueStatus) {
    return queueStatus;
  }
  const result = await computeVLResourceStatuses({
    mainDbName,
    resources: [toStatusRequestItem(resource)],
  });
  return normalizeComputedStatus(result[resource.id]);
};

export const useResourceStatus = (resource: VLResource | null, mainDbName: string) => {
  const [status, setStatus] = useState<VLResourceStatus>("pending");
  const [loading, setLoading] = useState(true);
  const requestSeqRef = useRef(0);

  const { statusMap: indexingStatus, failureMap } = useIndexingStatus(
    resource ? [resource.id] : [],
    mainDbName
  );
  const queueStatus = resource ? indexingStatus.get(resource.id) || null : null;

  const computeStatus = useMemoizedFn(async () => {
    const seq = ++requestSeqRef.current;
    if (!resource) {
      setStatus("pending");
      setLoading(false);
      return;
    }
    if (queueStatus) {
      setStatus(queueStatus);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const computed = await computeResourceStatus(resource, mainDbName, queueStatus);
      if (seq !== requestSeqRef.current) return;
      setStatus(computed);
    } catch (error) {
      if (seq !== requestSeqRef.current) return;
      console.error("Failed to compute resource status:", error);
      setStatus("pending");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  });

  // 当资源或队列状态变化时重新计算
  useEffect(() => {
    computeStatus();
  }, [resource?.id, resource?.markdownPath, mainDbName, queueStatus, computeStatus]);

  return {
    status,
    loading,
    refresh: computeStatus,
    failure: resource ? failureMap.get(resource.id) : undefined,
  };
};

interface UseResourcesStatusOptions {
  onResourceUpdate?: (data: { resourceId: number; projectId: number; mainDbName: string }) => void;
  projectId?: number;
}

export const useResourcesStatus = (
  resources: VLResource[],
  mainDbName: string,
  options?: UseResourcesStatusOptions
) => {
  const [statusMap, setStatusMap] = useState<Map<number, VLResourceStatus>>(new Map());
  const [loading, setLoading] = useState(true);
  const requestSeqRef = useRef(0);

  const resourceIds = useMemo(() => resources.map(resource => resource.id), [resources]);
  const {
    statusMap: indexingStatus,
    progressMap,
    failureMap,
  } = useIndexingStatus(resourceIds, mainDbName);

  const computeAllStatus = useMemoizedFn(async () => {
    const seq = ++requestSeqRef.current;
    if (resources.length === 0) {
      setStatusMap(new Map());
      setLoading(false);
      return;
    }

    const nextMap = new Map<number, VLResourceStatus>();
    const pendingLookup: VLResource[] = [];
    for (const resource of resources) {
      const queueStatus = indexingStatus.get(resource.id);
      if (queueStatus) {
        nextMap.set(resource.id, queueStatus);
      } else {
        pendingLookup.push(resource);
      }
    }

    if (pendingLookup.length === 0) {
      setStatusMap(nextMap);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const computed = await computeVLResourceStatuses({
        mainDbName,
        resources: pendingLookup.map(toStatusRequestItem),
      });
      if (seq !== requestSeqRef.current) return;
      for (const resource of pendingLookup) {
        nextMap.set(resource.id, normalizeComputedStatus(computed[resource.id]));
      }
      setStatusMap(nextMap);
    } catch (error) {
      if (seq !== requestSeqRef.current) return;
      console.error("Failed to compute resources status:", error);
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  });

  // 当资源列表或队列状态变化时重新计算
  useEffect(() => {
    computeAllStatus();
  }, [resources, mainDbName, indexingStatus, computeAllStatus]);

  // 解构 options 以便在 useEffect 中使用
  const { projectId: filterProjectId, onResourceUpdate } = options || {};
  const normalizedTargetDb = normalizeDbName(mainDbName);

  // 监听资源更新完成事件（后端完成转换/索引后触发）
  useEffect(() => {
    const handler = (
      _: unknown,
      data: { resourceId: number; projectId: number; mainDbName: string }
    ) => {
      if (
        normalizedTargetDb &&
        data.mainDbName &&
        normalizeDbName(data.mainDbName) !== normalizedTargetDb
      ) {
        return;
      }
      // 如果指定了 projectId，只处理匹配的项目
      if (filterProjectId !== undefined && data.projectId !== filterProjectId) {
        return;
      }
      onResourceUpdate?.(data);
    };

    on("vibe-learning-resource-updated", handler);
    return () => {
      off("vibe-learning-resource-updated", handler);
    };
  }, [filterProjectId, normalizedTargetDb, onResourceUpdate]);

  const getStatus = useCallback(
    (resourceId: number): VLResourceStatus => {
      // 优先使用队列状态
      const queueStatus = indexingStatus.get(resourceId);
      if (queueStatus) {
        return queueStatus;
      }
      return statusMap.get(resourceId) || "pending";
    },
    [statusMap, indexingStatus]
  );

  const getProgress = useCallback(
    (resourceId: number): TaskProgress | undefined => {
      return progressMap.get(resourceId);
    },
    [progressMap]
  );

  return {
    statusMap,
    loading,
    getStatus,
    getProgress,
    getFailure: (resourceId: number) => failureMap.get(resourceId),
    refresh: computeAllStatus,
  };
};

export const statusConfig: Record<
  VLResourceStatus,
  {
    text: string;
    color: string;
    spin: boolean;
  }
> = {
  pending: { text: "待处理", color: "gray", spin: false },
  downloading: { text: "下载中", color: "blue", spin: true },
  transcribing: { text: "转录中", color: "cyan", spin: true },
  converting: { text: "转换中", color: "blue", spin: true },
  optimizing_transcript: {
    text: "断句优化中",
    color: "purple",
    spin: true,
  },
  indexing: { text: "索引中", color: "orange", spin: true },
  completed: { text: "已完成", color: "green", spin: false },
  need_download: { text: "需要下载", color: "purple", spin: false },
  need_convert: { text: "需要重建", color: "orange", spin: false },
  need_index: { text: "需要索引", color: "yellow", spin: false },
  failed: { text: "失败", color: "red", spin: false },
};

export default useResourceStatus;
