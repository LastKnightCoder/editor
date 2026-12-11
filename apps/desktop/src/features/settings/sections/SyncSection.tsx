/** 统一云端同步：数据库、对话记录与资源文件合为一次同步流程，大文件按阈值温和拦截。 */

import { formatDatabaseSyncStatus, type DatabaseSyncStatus } from "@tau/shared/sync-progress";
import type { LargeFileCandidate } from "@tau/shared/sync-large-files";
import { syncCount, syncDisplayContext, syncTranslator, useSyncI18n } from "../sync/i18n";
import { formatSyncFileSize } from "../sync/format";
import { useEffect, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, CloudUpload, Download, RefreshCw, Square } from "lucide-react";
import { localDatabaseVersion } from "@tau/db-schema/sync-protocol";
import { Button, ConfirmDialog, Panel, ProgressStatus, toast } from "@tau/ui";
import { useDesktopPlugins } from "@/app/plugins/context";
import useSettingStore from "@/stores/useSettingStore";
import { download, getRemoteDatabaseVersion, upload } from "@/commands";
import { isSyncConfigured } from "@/utils/sync";
import { runUsageSync } from "@/services/usageSyncRunner";
import { useSyncProviderSwitch } from "@/hooks/useSyncProviderSwitch";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsTabs } from "../components/SettingsTabs";
import { StatusChip } from "../components/StatusChip";
import { SyncActions, SyncStats } from "../components/SyncCard";
import { LocalDatabasePanel } from "./LocalDatabasePanel";
import { isProviderSection, ProviderChoiceList } from "../components/ProviderChoiceList";
import { SyncRulesAndFiles } from "./ResourceSync";
import { LargeFileConfirmDialog, type LargeFileDecision } from "./LargeFileConfirmDialog";
import { useResourceSyncModel, type FileFilter } from "./useResourceSyncModel";

type SyncTab = "overview" | "database";

interface PendingLargePrompt {
  mode: "upload" | "download-resources" | "review";
  files: LargeFileCandidate[];
  normalCount: number;
}

export function SyncSection() {
  const { locale } = useSyncI18n();
  const queryClient = useQueryClient();
  const setting = useSettingStore(s => s.setting);
  const { sync, database } = setting;
  const active = sync.active;
  const runtime = useDesktopPlugins();
  const pluginSections =
    runtime?.listSettings().filter(section => isProviderSection(section, "sync")) ?? [];
  const switcher = useSyncProviderSwitch();
  const storedConfig = sync.plugin?.id ? sync.plugin.configurations[sync.plugin.id] : undefined;

  const [isDbSyncing, setIsDbSyncing] = useState(false);
  const [syncPercent, setSyncPercent] = useState(0);
  const [syncStatus, setSyncStatus] = useState<DatabaseSyncStatus | null>(null);
  const [syncDirection, setSyncDirection] = useState<"upload" | "download" | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [downloadedDatabase, setDownloadedDatabase] = useState<string | null>(null);
  const [downloadConfirmOpen, setDownloadConfirmOpen] = useState(false);
  const [forceSyncConfirmOpen, setForceSyncConfirmOpen] = useState(false);
  const [largePrompt, setLargePrompt] = useState<PendingLargePrompt | null>(null);

  const [tab, setTab] = useState<SyncTab>("overview");
  const [fileFilter, setFileFilter] = useState<FileFilter>("all");
  const resourceSync = useResourceSyncModel();

  const activeDatabase = database.databases.find(item => item.name === database.active);
  const localVersion = localDatabaseVersion(activeDatabase);
  const selectedId = sync.plugin?.id;
  const pluginState = runtime?.host.listPlugins().find(plugin => plugin.id === selectedId)?.state;
  const pluginEnabled =
    !!selectedId &&
    (runtime?.local?.owns(selectedId)
      ? runtime.local.enabled(selectedId)
      : pluginState === "active");
  const isConfigured = isSyncConfigured(active, sync) && pluginEnabled;
  // 启用意图先于异步激活完成，检查与同步必须等待当前窗口的插件就绪。
  const isReady = isConfigured && pluginState === "active";

  const remoteKey = [
    "settings",
    "sync",
    "remote-version",
    database.active,
    sync.plugin?.id ?? "",
    JSON.stringify(storedConfig ?? null),
  ];
  const remoteQuery = useQuery({
    queryKey: remoteKey,
    queryFn: getRemoteDatabaseVersion,
    enabled: isReady,
    staleTime: Infinity,
    retry: false,
  });
  const remoteKnown = isReady && remoteQuery.data !== undefined;
  const remoteVersion = remoteQuery.data?.version ?? 0;
  const hasUpdate = remoteKnown && remoteVersion > localVersion;
  const canPull = remoteKnown && remoteVersion > 0;

  const isAnySyncing = isDbSyncing || resourceSync.isSyncing;

  const showResourceResult = (
    result: Awaited<ReturnType<typeof resourceSync.handleSyncStart>>,
    databaseResult?: "uploaded" | "downloaded"
  ) => {
    if (!result) return;
    if (result?.cancelled) {
      toast.warning(
        syncTranslator.t(
          databaseResult === "uploaded"
            ? "feedback.uploadedResourcesStopped"
            : databaseResult === "downloaded"
              ? "feedback.downloadedResourcesStopped"
              : "status.stopped"
        )
      );
    } else if (result?.failedCount) {
      setFileFilter("error");
      toast.warning(
        syncCount(
          databaseResult === "uploaded"
            ? "feedback.uploadedResourceFailures"
            : databaseResult === "downloaded"
              ? "feedback.downloadedResourceFailures"
              : "feedback.resourceFailures",
          result.failedCount
        )
      );
    } else {
      toast.success(
        syncTranslator.t(
          databaseResult === "downloaded" ? "feedback.downloaded" : "feedback.synced"
        )
      );
    }
  };

  const persistLargeDecision = async (decision: LargeFileDecision) => {
    if (!decision.rememberSkipped) return;
    if (decision.skippedUploadNames.length > 0) {
      await resourceSync.blacklist.addItems(decision.skippedUploadNames);
    }
    if (decision.skippedDownloadItems.length > 0) {
      await resourceSync.localSkipDownloads.addItems(decision.skippedDownloadItems);
    }
  };

  /** 执行两阶段上传：阶段 1 数据库与对话发版 → 阶段 2 自动衔接资源文件同步。 */
  const executeUploadFlow = async (approvedLargeFiles?: string[]) => {
    if (isAnySyncing || !isReady) return;
    setIsDbSyncing(true);
    setSyncDirection("upload");
    setSyncPercent(0);
    setSyncStatus({ kind: "prepare-upload" });
    let dbSucceeded = false;
    try {
      const ok = await upload({
        onProgress: ({ value, status }) => {
          setSyncPercent(value);
          setSyncStatus(status);
        },
      });
      if (ok) {
        dbSucceeded = true;
        queryClient.setQueryData(remoteKey, {
          version: localDatabaseVersion(
            useSettingStore
              .getState()
              .setting.database.databases.find(item => item.name === database.active)
          ),
        });
        // 用量记录搭车同步，后台跑、失败只记在用量统计页
        void runUsageSync();
      } else {
        toast.error(syncTranslator.t("error.sync"));
      }
    } catch (error) {
      toast.error(
        syncTranslator.t("error.withReason", {
          reason: error instanceof Error ? error.message : String(error),
          message: syncTranslator.t("error.sync"),
        })
      );
    } finally {
      setIsDbSyncing(false);
      setSyncDirection(null);
    }

    if (!dbSucceeded) return;

    // 阶段 2：紧接资源同步（独立可停止，不回滚已发布的数据库版本）
    try {
      showResourceResult(await resourceSync.handleSyncStart(approvedLargeFiles), "uploaded");
    } catch (error) {
      toast.warning(
        syncTranslator.t("feedback.uploadedResourceError", {
          reason: error instanceof Error ? error.message : String(error),
        })
      );
    }
  };

  /** 上传前先做本地快扫（零网络开销），首次发现超阈值大文件时先弹确认窗。 */
  const startUploadWithLargeCheck = async () => {
    if (isAnySyncing || !isReady) return;
    try {
      const scan = await resourceSync.scanLocalLarge();
      if (scan && scan.largePending.length > 0) {
        setLargePrompt({
          mode: "upload",
          files: scan.largePending,
          normalCount: scan.normalUploadCount,
        });
        return;
      }
    } catch (error) {
      console.warn("[resource-sync] 上传前资源扫描失败，继续上传数据库", error);
    }
    await executeUploadFlow();
  };

  const onSyncClick = () => {
    if (isAnySyncing || !isReady) return;
    if (hasUpdate) {
      setForceSyncConfirmOpen(true);
      return;
    }
    void startUploadWithLargeCheck();
  };

  const onCheckUpdate = async () => {
    if (!isReady || isAnySyncing) return;
    setIsChecking(true);
    // 同时刷新远端数据库版本与资源文件账本
    const refreshResources = resourceSync.handleRefresh();
    try {
      const remote = await getRemoteDatabaseVersion();
      const originVersion = remote.version;
      queryClient.setQueryData(remoteKey, remote);
      if (originVersion === 0) {
        toast.warning(syncTranslator.t("remote.missingHint", { name: database.active }));
      } else if (localVersion < originVersion) {
        toast.success(syncTranslator.t("feedback.remoteVersion", { version: originVersion }));
      } else {
        toast.success(syncTranslator.t("feedback.latest"));
      }
    } catch (error) {
      toast.error(
        syncTranslator.t("error.withReason", {
          reason: error instanceof Error ? error.message : String(error),
          message: syncTranslator.t("error.check"),
        })
      );
    } finally {
      await refreshResources;
      setIsChecking(false);
    }
  };

  /** 执行两阶段拉取：阶段 1 下载数据库与对话 → 规划资源 → 有新大文件则弹窗 → 阶段 2 拉取资源。 */
  const onDownload = async () => {
    if (isAnySyncing || !isReady) return;
    setIsDbSyncing(true);
    setSyncDirection("download");
    setSyncPercent(0);
    setSyncStatus({ kind: "prepare-download" });
    let dbSucceeded = false;
    try {
      const ok = await download({
        onProgress: ({ value, status }) => {
          setSyncPercent(value);
          setSyncStatus(status);
        },
      });
      if (ok) {
        dbSucceeded = true;
        queryClient.setQueryData(remoteKey, remoteQuery.data);
      } else {
        toast.error(syncTranslator.t("error.download"));
      }
    } catch (error) {
      toast.error(
        syncTranslator.t("error.withReason", {
          reason: error instanceof Error ? error.message : String(error),
          message: syncTranslator.t("error.download"),
        })
      );
    } finally {
      if (!dbSucceeded) {
        setIsDbSyncing(false);
        setSyncDirection(null);
      }
    }
    if (dbSucceeded) setDownloadedDatabase(database.active);
  };

  const continueResourceDownload = useMemoizedFn(async () => {
    try {
      const plan = await resourceSync.planSync();
      if (plan && plan.largePending.length > 0) {
        setLargePrompt({
          mode: "download-resources",
          files: plan.largePending,
          normalCount: plan.normalDownloadCount + plan.normalUploadCount,
        });
        return;
      }
      setIsDbSyncing(false);
      setSyncDirection(null);
      showResourceResult(await resourceSync.handleSyncStart(), "downloaded");
    } catch (error) {
      toast.warning(
        syncTranslator.t("feedback.downloadedResourceError", {
          reason: error instanceof Error ? error.message : String(error),
        })
      );
    } finally {
      setIsDbSyncing(false);
      setSyncDirection(null);
    }
  });

  // 换库后先完成一次渲染，让资源命令绑定到新的连接代次。
  useEffect(() => {
    if (!downloadedDatabase) return;
    setDownloadedDatabase(null);
    if (downloadedDatabase !== database.active) {
      setIsDbSyncing(false);
      setSyncDirection(null);
      return;
    }
    void continueResourceDownload();
  }, [downloadedDatabase, database.active, continueResourceDownload]);

  const handleLargeDecision = async (decision: LargeFileDecision) => {
    const prompt = largePrompt;
    setLargePrompt(null);
    if (!prompt) return;
    await persistLargeDecision(decision);
    if (prompt.mode === "upload") {
      await executeUploadFlow(decision.approvedNames);
      return;
    }
    try {
      showResourceResult(
        await resourceSync.handleSyncStart(decision.approvedNames),
        prompt.mode === "download-resources" ? "downloaded" : undefined
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (prompt.mode === "download-resources")
        toast.warning(syncTranslator.t("feedback.downloadedResourceError", { reason }));
      else
        toast.error(
          syncTranslator.t("error.withReason", {
            reason,
            message: syncTranslator.t("error.resource"),
          })
        );
    }
  };

  const providerTitle =
    pluginSections.find(section => section.context.pluginId === selectedId)?.definition.title ??
    selectedId;

  const resourceError =
    resourceSync.readError ||
    (resourceSync.progress.status === "error"
      ? resourceSync.progress.message || syncTranslator.t("error.resource")
      : null);
  const resourceSummaryText =
    resourceSync.counts.error > 0
      ? syncCount("unified.resourceSummaryFailed", resourceSync.counts.error)
      : resourceError
        ? syncTranslator.t("status.error")
        : resourceSync.progress.status === "cancelled"
          ? syncTranslator.t("status.stopped")
          : !resourceSync.statusFile
            ? syncTranslator.t("status.unchecked")
            : resourceSync.largePending.length > 0
              ? syncTranslator.t("unified.resourceSummaryLarge", {
                  amount: resourceSync.largePending.length,
                })
              : resourceSync.counts.pending > 0
                ? syncTranslator.t("unified.resourceSummaryPending", {
                    amount: resourceSync.counts.pending,
                  })
                : syncTranslator.t("unified.resourceSummaryLatest");

  const statusChip = !isConfigured ? (
    <StatusChip tone="warn">{syncTranslator.t("status.unconfigured")}</StatusChip>
  ) : !isReady ? (
    <StatusChip tone="warn">
      {pluginState === "failed" || pluginState === "restart-required"
        ? syncTranslator.t("status.pluginUnavailable")
        : syncTranslator.t("status.preparing")}
    </StatusChip>
  ) : isDbSyncing ? (
    <StatusChip tone="accent">
      {syncDirection === "download"
        ? syncTranslator.t("status.downloading")
        : syncTranslator.t("status.uploading")}
    </StatusChip>
  ) : resourceSync.isSyncing ? (
    <StatusChip tone="accent">
      {resourceSync.stopping
        ? syncTranslator.t("status.stopping")
        : resourceSync.progress.status === "syncing"
          ? syncTranslator.t("status.transferring")
          : syncTranslator.t("status.scanning")}
    </StatusChip>
  ) : remoteQuery.isFetching || resourceSync.refreshing ? (
    <StatusChip tone="accent">{syncTranslator.t("status.checking")}</StatusChip>
  ) : remoteQuery.isError ? (
    <StatusChip tone="danger">{syncTranslator.t("error.check")}</StatusChip>
  ) : !remoteKnown ? (
    <StatusChip>{syncTranslator.t("status.unchecked")}</StatusChip>
  ) : remoteVersion === 0 ? (
    <StatusChip tone="warn">{syncTranslator.t("status.remoteMissing")}</StatusChip>
  ) : hasUpdate ? (
    <StatusChip tone="warn">{syncTranslator.t("status.remoteNewer")}</StatusChip>
  ) : remoteVersion === localVersion && (resourceError || resourceSync.counts.error > 0) ? (
    <StatusChip tone="warn">{syncTranslator.t("status.databaseSyncedResourceError")}</StatusChip>
  ) : resourceError ? (
    <StatusChip tone="danger">{syncTranslator.t("status.error")}</StatusChip>
  ) : resourceSync.progress.status === "cancelled" ? (
    <StatusChip tone="warn">{syncTranslator.t("status.stopped")}</StatusChip>
  ) : resourceSync.counts.error > 0 ? (
    <StatusChip tone="danger">{syncCount("count.failed", resourceSync.counts.error)}</StatusChip>
  ) : resourceSync.largePending.length > 0 ? (
    <StatusChip tone="warn">
      {syncTranslator.t("unified.resourceSummaryLarge", {
        amount: resourceSync.largePending.length,
      })}
    </StatusChip>
  ) : resourceSync.counts.pending > 0 ? (
    <StatusChip tone="warn">{syncCount("count.pending", resourceSync.counts.pending)}</StatusChip>
  ) : !resourceSync.statusFile ? (
    <StatusChip>{syncTranslator.t("status.unchecked")}</StatusChip>
  ) : (
    <StatusChip tone="ok">{syncTranslator.t("status.latest")}</StatusChip>
  );

  const largeTotalBytes = resourceSync.largePending.reduce((sum, item) => sum + item.size, 0);
  const resourceProgressValue =
    resourceSync.progress.totalFiles > 0
      ? (100 * resourceSync.progress.processedFiles) / resourceSync.progress.totalFiles
      : 0;

  return (
    <>
      <SettingsTabs
        label={syncTranslator.t("tabs.label")}
        value={tab}
        onChange={setTab}
        items={[
          { key: "overview", label: syncTranslator.t("tabs.cloud") },
          { key: "database", label: syncTranslator.t("tabs.local") },
        ]}
      />

      {tab === "overview" ? (
        <>
          <SettingsGroup bare>
            <Panel pad="none" className="flex min-w-0 flex-col rounded-[14px] px-4 pt-4 pb-4">
              <div className="text-tau-body-lg flex items-center gap-2 font-semibold">
                <Cloud size={16} strokeWidth={1.75} className="text-ink-2" />
                {syncTranslator.t("unified.title")}
                <span className="ml-auto font-normal">{statusChip}</span>
              </div>
              <div className="text-tau-meta text-ink-2 mt-0.5 truncate">
                {database.active}
                {isConfigured && providerTitle ? ` · ${providerTitle}` : ""}
                {` · ${syncTranslator.t("unified.subtitle")}`}
              </div>

              {resourceError && (
                <div role="alert" className="text-tau-meta text-danger mt-2">
                  {resourceError}
                </div>
              )}
              {remoteKnown && remoteVersion === 0 && !isDbSyncing && (
                <p className="text-tau-meta text-ink-2 mt-2">
                  {syncTranslator.t("remote.missingHint", { name: database.active })}
                </p>
              )}
              <SyncStats
                items={[
                  { id: "local", label: syncTranslator.t("version.local"), value: localVersion },
                  {
                    id: "remote",
                    label: syncTranslator.t("version.remote"),
                    value: remoteKnown ? remoteVersion : "—",
                    valueClassName: hasUpdate ? "text-accent-text" : !remoteKnown && "text-ink-3",
                  },
                  {
                    id: "resources",
                    label: syncTranslator.t("resource.title"),
                    value: isConfigured ? resourceSummaryText : "—",
                    valueClassName:
                      resourceSync.counts.error > 0
                        ? "text-danger"
                        : resourceSync.largePending.length > 0
                          ? "text-warn"
                          : !isConfigured && "text-ink-3",
                  },
                ]}
              />

              {isDbSyncing && (
                <ProgressStatus
                  className="mt-4"
                  value={syncPercent}
                  label={
                    syncStatus
                      ? formatDatabaseSyncStatus(syncStatus, locale)
                      : syncTranslator.t("unified.phaseDb")
                  }
                />
              )}

              {!isDbSyncing && resourceSync.isSyncing && (
                <div className="mt-4 space-y-2">
                  <ProgressStatus
                    value={resourceSync.progress.status === "syncing" ? resourceProgressValue : 0}
                    label={
                      resourceSync.progress.status === "syncing" &&
                      resourceSync.progress.totalFiles > 0
                        ? syncTranslator.t("unified.phaseResource", {
                            processed: resourceSync.progress.processedFiles,
                            total: resourceSync.progress.totalFiles,
                          })
                        : syncTranslator.t("unified.phaseResourceScanning")
                    }
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-tau-meta text-ink-3 truncate">
                      {resourceSync.progress.currentFile ?? ""}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={Square}
                      disabled={resourceSync.stopping}
                      onClick={() => void resourceSync.handleCancel()}
                    >
                      {resourceSync.stopping
                        ? syncTranslator.t("action.stopping")
                        : syncTranslator.t("unified.stopResource")}
                    </Button>
                  </div>
                </div>
              )}

              {isConfigured &&
                !isAnySyncing &&
                resourceSync.largePending.length > 0 &&
                resourceSync.thresholdMB > 0 && (
                  <div className="bg-warn-soft mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-tau-meta text-ink-1 font-medium">
                        {syncTranslator.t("large.bannerTitle", {
                          amount: resourceSync.largePending.length,
                          threshold: resourceSync.thresholdMB,
                          size: formatSyncFileSize(largeTotalBytes, syncDisplayContext().locale),
                        })}
                      </div>
                      <div className="text-tau-meta text-ink-2">
                        {syncTranslator.t("large.bannerDescription")}
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!isReady}
                      onClick={() =>
                        setLargePrompt({
                          mode: "review",
                          files: resourceSync.largePending,
                          normalCount: Math.max(
                            0,
                            resourceSync.counts.pending - resourceSync.largePending.length
                          ),
                        })
                      }
                    >
                      {syncTranslator.t("large.bannerAction")}
                    </Button>
                  </div>
                )}

              <SyncActions>
                {!isConfigured ? (
                  <span className="text-tau-meta text-ink-2">
                    {syncTranslator.t("service.chooseHint")}
                  </span>
                ) : hasUpdate ? (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={Download}
                      loading={syncDirection === "download"}
                      loadingText={syncTranslator.t("progress.downloadPercent", {
                        percent: Math.floor(syncPercent),
                      })}
                      disabled={isAnySyncing || !isReady}
                      onClick={() => setDownloadConfirmOpen(true)}
                    >
                      {syncTranslator.t("action.pull")}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={CloudUpload}
                      loading={syncDirection === "upload"}
                      loadingText={syncTranslator.t("progress.uploadPercent", {
                        percent: Math.floor(syncPercent),
                      })}
                      disabled={isAnySyncing || !isReady}
                      onClick={() => setForceSyncConfirmOpen(true)}
                    >
                      {syncTranslator.t("action.forceUpload")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={CloudUpload}
                      loading={isAnySyncing}
                      loadingText={
                        isDbSyncing
                          ? syncTranslator.t("progress.syncPercent", {
                              percent: Math.floor(syncPercent),
                            })
                          : syncTranslator.t("action.syncing")
                      }
                      disabled={!isReady || isAnySyncing}
                      onClick={onSyncClick}
                    >
                      {syncTranslator.t("action.uploadCloud")}
                    </Button>
                    {canPull && (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={Download}
                        loading={syncDirection === "download"}
                        loadingText={syncTranslator.t("progress.downloadPercent", {
                          percent: Math.floor(syncPercent),
                        })}
                        disabled={!isReady || isAnySyncing}
                        onClick={() => setDownloadConfirmOpen(true)}
                      >
                        {syncTranslator.t("action.pull")}
                      </Button>
                    )}
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={RefreshCw}
                      loading={isChecking || resourceSync.refreshing}
                      loadingText={syncTranslator.t("action.checking")}
                      disabled={!isReady || isAnySyncing}
                      onClick={() => void onCheckUpdate()}
                    >
                      {syncTranslator.t("action.check")}
                    </Button>
                  </>
                )}
              </SyncActions>
            </Panel>
          </SettingsGroup>

          <SyncRulesAndFiles
            ready={isReady}
            configured={isConfigured}
            model={resourceSync}
            filter={fileFilter}
            onFilterChange={setFileFilter}
          />

          <SettingsGroup
            title={syncTranslator.t("service.title")}
            description={syncTranslator.t("service.description")}
          >
            <ProviderChoiceList
              sections={pluginSections}
              configurations={sync.plugin?.configurations}
              current={sync.plugin?.id ?? ""}
              from="sync"
              disabled={isAnySyncing || resourceSync.refreshing}
              probing={switcher.probing}
              addLabel={syncTranslator.t("service.add")}
              onSelect={(pluginId, title) => void switcher.request(pluginId, title)}
            />
          </SettingsGroup>
          {switcher.dialog}
        </>
      ) : (
        <LocalDatabasePanel />
      )}

      <LargeFileConfirmDialog
        open={largePrompt !== null}
        thresholdMB={resourceSync.thresholdMB}
        files={largePrompt?.files ?? []}
        normalCount={largePrompt?.normalCount ?? 0}
        onCancel={() => setLargePrompt(null)}
        onConfirm={decision => void handleLargeDecision(decision)}
      />

      <ConfirmDialog
        open={downloadConfirmOpen}
        onOpenChange={setDownloadConfirmOpen}
        title={syncTranslator.t("action.pull")}
        size="lg"
        context={database.active}
        description={
          syncDirection === "download" ? (
            <ProgressStatus
              value={syncPercent}
              label={syncStatus ? formatDatabaseSyncStatus(syncStatus, locale) : ""}
            />
          ) : (
            syncTranslator.t("download.description", {
              version: remoteVersion,
              local: localVersion,
            })
          )
        }
        impact={syncTranslator.t("download.backup")}
        confirmText={syncTranslator.t("action.download")}
        confirmDisabled={isAnySyncing || !isReady}
        loadingText={syncTranslator.t("progress.downloadPercent", {
          percent: Math.floor(syncPercent),
        })}
        onConfirm={onDownload}
      />
      <ConfirmDialog
        open={forceSyncConfirmOpen}
        onOpenChange={setForceSyncConfirmOpen}
        title={syncTranslator.t("action.forceSync")}
        context={database.active}
        danger
        description={syncTranslator.t("overwrite.forceDescription", {
          local: localVersion,
          remote: remoteVersion,
        })}
        impact={syncTranslator.t("overwrite.remoteLoss")}
        confirmText={syncTranslator.t("action.forceSync")}
        confirmDisabled={isAnySyncing || !isReady}
        onConfirm={() => void startUploadWithLargeCheck()}
      />
    </>
  );
}
