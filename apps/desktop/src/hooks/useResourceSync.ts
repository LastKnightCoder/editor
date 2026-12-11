import { SyncOperationError } from "@/features/settings/sync/errors";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { normalizeLargeFileThresholdMB } from "@tau/shared/sync-large-files";
import {
  addLocalSkipDownloads,
  cancelResourceSync,
  downloadSingleResourceFile,
  getResourceSyncSnapshot,
  listLocalSkipDownloads,
  planResourceSync,
  refreshResourceSyncStatuses,
  removeLocalSkipDownloads,
  retryFailedResourceSync,
  scanLocalLargeResources,
  startResourceSync,
} from "@/commands";
import type { IResourceSyncProgress, LocalSkipDownloadItem, ResourceSyncOptions } from "@/types";
import useSettingStore, { ESync } from "@/stores/useSettingStore";
import { useBackendWebsocketStore } from "@/stores/useBackendWebsocketStore";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";

const resourceCommands = {
  addLocalSkipDownloads,
  cancelResourceSync,
  downloadSingleResourceFile,
  getResourceSyncSnapshot,
  listLocalSkipDownloads,
  planResourceSync,
  refreshResourceSyncStatuses,
  removeLocalSkipDownloads,
  retryFailedResourceSync,
  scanLocalLargeResources,
  startResourceSync,
};

const emptyProgress: IResourceSyncProgress = {
  totalFiles: 0,
  processedFiles: 0,
  currentFile: null,
  status: "idle",
  uploadCount: 0,
  downloadCount: 0,
  skippedCount: 0,
  errorCount: 0,
  startTime: null,
};

type Action = "sync" | "retry" | "refresh";

export default function useResourceSync() {
  const client = useBackendWebsocketStore(state => state.client);
  const sync = useSettingStore(state => state.setting.sync);
  const databaseName = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(resourceCommands, databaseName);
  const id = sync.active === ESync.Plugin ? sync.plugin?.id : undefined;
  const config = id ? sync.plugin?.configurations[id] : undefined;
  const thresholdMB = normalizeLargeFileThresholdMB(sync.largeFileThresholdMB);
  // 查询按配置实例隔离，避免把服务密钥写入查询键。
  const { options, queryId } = useMemo(
    () => ({
      options:
        id && config !== undefined
          ? ({ provider: "plugin", pluginId: id, config } satisfies ResourceSyncOptions)
          : null,
      queryId: crypto.randomUUID(),
    }),
    [id, config]
  );
  const withThreshold = useCallback(
    (approvedLargeFiles?: string[]): ResourceSyncOptions | null =>
      options
        ? {
            ...options,
            largeFileThresholdMB: thresholdMB,
            ...(approvedLargeFiles?.length ? { approvedLargeFiles } : {}),
          }
        : null,
    [options, thresholdMB]
  );
  const identity = JSON.stringify([databaseName, connectionId, queryId]);
  const lock = useRef(false);
  const [action, setAction] = useState<Action | null>(null);
  const [stopping, setStopping] = useState(false);
  const [skipDownloadsState, setSkipDownloadsState] = useState<{
    identity: string;
    items: LocalSkipDownloadItem[];
  } | null>(null);
  const localSkipDownloads =
    skipDownloadsState?.identity === identity ? skipDownloadsState.items : [];
  const latest = useRef(identity);
  latest.current = identity;

  const refreshSkipDownloads = useCallback(async () => {
    if (typeof commands.listLocalSkipDownloads !== "function") return;
    try {
      const list = await commands.listLocalSkipDownloads();
      if (latest.current === identity && Array.isArray(list)) {
        setSkipDownloadsState({ identity, items: list });
      }
    } catch (error) {
      console.warn("[resource-sync] 读取本机跳过名单失败", error);
    }
  }, [commands, identity]);

  useEffect(() => {
    lock.current = false;
    setAction(null);
    setStopping(false);
    void refreshSkipDownloads();
  }, [identity, refreshSkipDownloads]);

  const { data, refetch, error } = useQuery({
    queryKey: ["settings", "resource-sync", databaseName, connectionId, queryId],
    gcTime: 0,
    enabled: !!options,
    queryFn: () => {
      if (!options) throw new SyncOperationError("RESOURCE_SYNC_CONFIG_MISSING", "同步配置不完整");
      return commands.getResourceSyncSnapshot(options);
    },
    refetchInterval: query => {
      const phase = query.state.data?.progress.status;
      return action || phase === "checking" || phase === "scanning" || phase === "syncing"
        ? 500
        : false;
    },
    retry: false,
  });

  // 其他窗口启动或结束时唤醒此页；传输中按固定频率合并读取进度和文件状态。
  useEffect(() => {
    if (!client || !options) return;
    const onProgress = (payload: unknown) => {
      if (
        payload &&
        typeof payload === "object" &&
        "databaseName" in payload &&
        String(payload.databaseName).replace(/\.db$/, "") !== databaseName.replace(/\.db$/, "")
      )
        return;
      void refetch();
    };
    client.registerNotificationHandler("resource-sync:progress-update", onProgress);
    return () => client.unregisterNotificationHandler("resource-sync:progress-update", onProgress);
  }, [client, options, refetch, databaseName]);

  const run = async (next: Action, fileName?: string, approvedLargeFiles?: string[]) => {
    const requestOptions = withThreshold(approvedLargeFiles);
    if (!requestOptions || lock.current || latest.current !== identity) return;
    lock.current = true;
    setAction(next);
    setStopping(false);
    try {
      if (next === "refresh") {
        await commands.refreshResourceSyncStatuses(requestOptions);
      } else {
        const result = await (next === "retry"
          ? commands.retryFailedResourceSync(requestOptions, fileName)
          : commands.startResourceSync(requestOptions));
        if (!result.ok && !result.cancelled && !result.failedCount)
          throw new SyncOperationError(
            "RESOURCE_SYNC_FAILED",
            result.message || "资源同步失败",
            result.message ? { reason: result.message } : undefined
          );
        return result;
      }
    } finally {
      try {
        await refetch({ throwOnError: true });
      } finally {
        if (latest.current === identity) {
          lock.current = false;
          setAction(null);
          setStopping(false);
        }
      }
    }
  };

  const scanLocalLarge = useCallback(async () => {
    const requestOptions = withThreshold();
    if (!requestOptions || typeof commands.scanLocalLargeResources !== "function") return null;
    return commands.scanLocalLargeResources(requestOptions);
  }, [commands, withThreshold]);

  const plan = useCallback(async () => {
    const requestOptions = withThreshold();
    if (!requestOptions || typeof commands.planResourceSync !== "function") return null;
    const summary = await commands.planResourceSync(requestOptions);
    await refetch();
    return summary;
  }, [commands, withThreshold, refetch]);

  const downloadFile = useCallback(
    async (fileName: string) => {
      const requestOptions = withThreshold();
      if (!requestOptions || typeof commands.downloadSingleResourceFile !== "function") {
        return { ok: false, message: "同步配置不完整" };
      }
      const result = await commands.downloadSingleResourceFile(requestOptions, fileName);
      await Promise.all([refetch(), refreshSkipDownloads()]);
      return result;
    },
    [commands, withThreshold, refetch, refreshSkipDownloads]
  );

  const addSkipDownloads = useCallback(
    async (items: Array<{ fileName: string; fileSize?: number | null }>) => {
      if (latest.current !== identity || !items.length) return;
      const next = await commands.addLocalSkipDownloads(items);
      if (latest.current === identity && Array.isArray(next)) {
        setSkipDownloadsState({ identity, items: next });
      }
    },
    [commands, identity]
  );

  const removeSkipDownloads = useCallback(
    async (fileNames: string[]) => {
      if (latest.current !== identity || !fileNames.length) return;
      const next = await commands.removeLocalSkipDownloads(fileNames);
      if (latest.current === identity && Array.isArray(next)) {
        setSkipDownloadsState({ identity, items: next });
      }
    },
    [commands, identity]
  );

  const cancel = async () => {
    setStopping(true);
    try {
      const result = await commands.cancelResourceSync();
      if (!result.ok)
        throw new SyncOperationError(
          "RESOURCE_SYNC_STOP_FAILED",
          result.message || "停止同步失败",
          result.message ? { reason: result.message } : undefined
        );
    } catch (error) {
      if (latest.current === identity) setStopping(false);
      throw error;
    }
  };

  const progress = data?.progress ?? emptyProgress;
  const submitting = action === "sync" || action === "retry";
  return {
    progress,
    statusFile: data?.statusFile,
    error,
    submitting,
    refreshing: action === "refresh" || progress.status === "checking",
    stopping:
      stopping && (submitting || progress.status === "scanning" || progress.status === "syncing"),
    thresholdMB,
    localSkipDownloads,
    run,
    scanLocalLarge,
    plan,
    downloadFile,
    addSkipDownloads,
    removeSkipDownloads,
    cancel,
  };
}
