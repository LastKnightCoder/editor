import { syncCount, syncErrorText, useSyncI18n } from "../sync/i18n";
import { useMemo } from "react";
import { toast } from "@tau/ui";
import { isLargeResourceFile, type LargeFileCandidate } from "@tau/shared/sync-large-files";
import useResourceSync from "@/hooks/useResourceSync";
import useResourceSyncBlacklist from "@/hooks/useResourceSyncBlacklist";
import { ResourceSyncStatus } from "@/types";

const FILE_STATUS_ORDER: Record<ResourceSyncStatus, number> = {
  [ResourceSyncStatus.Syncing]: 0,
  [ResourceSyncStatus.Error]: 1,
  [ResourceSyncStatus.Pending]: 2,
  [ResourceSyncStatus.Synced]: 3,
};

export type FileFilter = "all" | "upload" | "download" | "error";

export function useResourceSyncModel() {
  useSyncI18n();
  const sync = useResourceSync();
  const blacklist = useResourceSyncBlacklist();
  const { progress, statusFile, thresholdMB, localSkipDownloads } = sync;
  const issues = useMemo(() => statusFile?.issues ?? [], [statusFile]);
  const isSyncing =
    sync.submitting || progress.status === "scanning" || progress.status === "syncing";
  const entries = useMemo(
    () =>
      Object.entries(statusFile?.files ?? {}).sort(([aName, a], [bName, b]) => {
        const orderDiff = FILE_STATUS_ORDER[a.syncStatus] - FILE_STATUS_ORDER[b.syncStatus];
        return orderDiff || aName.localeCompare(bName);
      }),
    [statusFile]
  );

  const blacklistSet = useMemo(
    () => new Set(blacklist.items.map(item => item.fileName)),
    [blacklist.items]
  );
  const skipDownloadSet = useMemo(
    () => new Set(localSkipDownloads.map(item => item.fileName)),
    [localSkipDownloads]
  );

  const largePending = useMemo<LargeFileCandidate[]>(() => {
    const list: LargeFileCandidate[] = [];
    for (const [name, file] of entries) {
      if (file.syncStatus !== ResourceSyncStatus.Pending || !file.syncDirection) continue;
      if (blacklistSet.has(name)) continue;
      if (file.syncDirection === "download" && skipDownloadSet.has(name)) continue;
      if (isLargeResourceFile(file.fileSize, thresholdMB)) {
        list.push({ name, direction: file.syncDirection, size: file.fileSize ?? 0 });
      }
    }
    return list.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
  }, [entries, blacklistSet, skipDownloadSet, thresholdMB]);

  const counts = useMemo(() => {
    const result = {
      all: entries.length + issues.length,
      upload: 0,
      download: 0,
      error: issues.length,
      skipped: 0,
      pending: 0,
      uploaded: 0,
      downloaded: 0,
    };
    for (const [, file] of entries) {
      if (file.syncDirection) result[file.syncDirection]++;
      else if (file.syncStatus === ResourceSyncStatus.Synced) result.skipped++;
      if (file.syncStatus === ResourceSyncStatus.Synced && file.syncDirection) {
        if (file.syncDirection === "upload") result.uploaded++;
        else result.downloaded++;
      }
      if (file.syncStatus === ResourceSyncStatus.Error) result.error++;
      if (file.syncStatus === ResourceSyncStatus.Pending) result.pending++;
    }
    return result;
  }, [entries, issues]);
  const reportError = (error: unknown) => toast.error(syncErrorText(error));

  return {
    progress,
    statusFile,
    entries,
    issues,
    counts,
    thresholdMB,
    largePending,
    blacklist,
    localSkipDownloads: {
      items: localSkipDownloads,
      addItems: sync.addSkipDownloads,
      removeItems: sync.removeSkipDownloads,
    },
    isSyncing,
    refreshing: sync.refreshing,
    stopping: sync.stopping,
    readError: sync.error ? syncErrorText(sync.error) : undefined,
    handleSync: (fileName?: string, approvedLargeFiles?: string[]) =>
      sync
        .run(
          entries.some(([, file]) => file.syncStatus === ResourceSyncStatus.Error) &&
            !approvedLargeFiles
            ? "retry"
            : "sync",
          fileName,
          approvedLargeFiles
        )
        .then(result => {
          if (result?.failedCount)
            toast.warning(syncCount("feedback.resourceFailures", result.failedCount));
        })
        .catch(reportError),
    handleSyncStart: (approvedLargeFiles?: string[]) =>
      sync.run("sync", undefined, approvedLargeFiles),
    handleDownloadFile: (fileName: string) => sync.downloadFile(fileName),
    scanLocalLarge: sync.scanLocalLarge,
    planSync: sync.plan,
    handleCancel: () => sync.cancel().catch(reportError),
    handleRefresh: () => sync.run("refresh").catch(reportError),
  };
}

export type ResourceSyncModel = ReturnType<typeof useResourceSyncModel>;
