// 同步中心：统一一个主按钮完成数据库、对话与资源文件同步，首次遇超限大文件先弹轻量确认表；
// 下方提供启动静默检查开关、大文件阈值、跳过名单一键恢复及整库覆盖入口。

import { formatDatabaseSyncStatus } from "@tau/shared/sync-progress";
import {
  LARGE_FILE_THRESHOLD_PRESETS_MB,
  normalizeLargeFileThresholdMB,
} from "@tau/shared/sync-large-files";
import { syncTranslator, syncCount, useSyncI18n, syncDisplayContext } from "./i18n";
import { formatRelativeTime } from "../storage/format";
import { storageDisplayContext } from "../storage/i18n";
import { formatSyncFileSize } from "./format";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ProgressStatus, Switch } from "@tau/ui";
import {
  ChevronRight,
  CircleCheck,
  Cloud,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Database,
  Image as ImageIcon,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import type {
  LargeFileCandidate,
  LocalSkipDownloadItem,
  ResourceSyncActionResponse,
  ResourceSyncBlacklistItem,
  ResourceSyncProgress,
  ResourceSyncStartOptions,
  ResourceSyncStatusFile,
  SettingCompat,
  SyncActionResponse,
  SyncProgress,
  SyncVersionResponse,
} from "../../../types";
import * as tauri from "../../../services/tauri";
import { waitForMobilePluginReady } from "../../../app/plugins/content";
import { useMobilePlugins, useMobilePluginStatus } from "../../../app/plugins/context";
import { GroupLabel } from "../../../components/GroupLabel";
import { databaseDisplayName } from "../../../services/database-name";
import { toast } from "../../../components/toast";
import { useNavigator, usePageLifecycle } from "../../../router";
import type { SettingModuleKey } from "../components/types";
import { GroupCard, GroupRow, LetterTile } from "../components/ui";
import { ActionButton } from "../storage/fields";
import { useSyncProviders } from "./providers";
import { countResources, resourceBadge, resourceSummary } from "./resourceState";
import { syncFailureText, type SyncFailure } from "./syncErrors";
import { deriveSyncHero, readLastSyncTime, type SyncHeroState, type SyncTone } from "./syncState";
import { LargeFileConfirmSheet, type MobileLargeFileDecision } from "./LargeFileConfirmSheet";

export type SyncCenterProps = {
  setting: SettingCompat | null;
  versions: SyncVersionResponse | null;
  isSyncing: boolean;
  syncProgress?: SyncProgress | null;
  activeDatabase: string | null;
  onCheckVersions: () => Promise<SyncVersionResponse>;
  onSyncUpload: () => Promise<SyncActionResponse>;
  onSyncDownload: () => Promise<SyncActionResponse>;
  resourceProgress: ResourceSyncProgress | null;
  resourceStatusFile: ResourceSyncStatusFile | null;
  onResourceSyncRefresh: () => Promise<void>;
  onResourceSyncStart: (options?: ResourceSyncStartOptions) => Promise<ResourceSyncActionResponse>;
  onUpdateSetting?: (
    updater: (prev: SettingCompat) => SettingCompat,
    options?: { persist?: boolean }
  ) => void;
  onOpenModule: (module: SettingModuleKey) => void;
};

type PendingLargePrompt = {
  mode: "upload" | "download-resources";
  files: LargeFileCandidate[];
};

const BADGE_TONE = {
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger",
  ok: "bg-ok-soft text-ok",
} as const;

const ORB_TONE: Record<SyncTone, string> = {
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  run: "bg-info-soft text-info",
  error: "bg-danger-soft text-danger",
  idle: "bg-accent-soft text-accent-text",
};

function HeroIcon(props: { icon: SyncHeroState["icon"] }) {
  useSyncI18n();
  const common = { size: 34, strokeWidth: 1.9, "aria-hidden": true } as const;
  switch (props.icon) {
    case "check":
      return <CircleCheck {...common} />;
    case "upload":
      return <CloudUpload {...common} />;
    case "download":
      return <CloudDownload {...common} />;
    case "sync":
      return <RefreshCw {...common} className="animate-spin [animation-duration:1.6s]" />;
    case "error":
      return <CloudOff {...common} />;
    default:
      return <Cloud {...common} />;
  }
}

function SyncHero(props: {
  hero: SyncHeroState;
  lastSyncText: string | null;
  versions: SyncVersionResponse | null;
}) {
  useSyncI18n();
  return (
    <section className="setting-group px-[18px] pt-6 pb-4 text-center">
      <span
        className={`mx-auto mb-3 grid h-[76px] w-[76px] place-items-center rounded-full ${ORB_TONE[props.hero.tone]}`}
      >
        <HeroIcon icon={props.hero.icon} />
      </span>
      <h2 className="text-ink-1 text-tau-title-lg font-extrabold tracking-tight">
        {props.hero.title}
      </h2>
      <p className="text-ink-2 text-tau-sm mt-1 leading-relaxed">{props.hero.description}</p>
      <p className="text-ink-3 text-tau-sm mt-1">{syncTranslator.t("hero.databaseHint")}</p>
      {props.lastSyncText && (
        <p className="text-ink-2 text-tau-sm leading-relaxed">
          {syncTranslator.t("hero.lastSync", { time: props.lastSyncText })}
        </p>
      )}
      {props.versions && (
        <p className="text-ink-3 text-tau-sm mt-3 flex justify-center gap-3.5 tabular-nums">
          <span>
            {syncTranslator.t("hero.localVersion", { version: props.versions.localVersion })}
          </span>
          <span>
            {syncTranslator.t("hero.remoteVersion", { version: props.versions.remoteVersion })}
          </span>
          <span className="truncate">{databaseDisplayName(props.versions.databaseName)}</span>
        </p>
      )}
    </section>
  );
}

/** 当前服务未配置：直接给服务选择，而不是一张空状态卡 */
function FirstRunView(props: { setting: SettingCompat; onOpenProvider: (id: string) => void }) {
  useSyncI18n();
  const providers = useSyncProviders();
  const navigator = useNavigator();
  return (
    <div className="space-y-1">
      <section className="setting-group px-[18px] pt-6 pb-5 text-center">
        <span className="bg-accent-soft text-accent-text mx-auto mb-3 grid h-[76px] w-[76px] place-items-center rounded-full">
          <Cloud size={34} strokeWidth={1.9} aria-hidden="true" />
        </span>
        <h2 className="text-ink-1 text-tau-title-lg font-extrabold tracking-tight">
          {syncTranslator.t("first.title")}
        </h2>
        <p className="text-ink-2 text-tau-sm mt-1 leading-relaxed">
          {syncTranslator.t("first.description")}
        </p>
      </section>
      {props.setting.sync.plugin?.id && (
        <p className="text-ink-3 text-tau-meta px-4">{syncTranslator.t("first.retained")}</p>
      )}
      <GroupLabel>{syncTranslator.t("first.choose")}</GroupLabel>
      <GroupCard>
        {providers.map(provider => (
          <GroupRow key={provider.id} onClick={() => props.onOpenProvider(provider.id)}>
            <LetterTile letter={provider.tile.letter} className={provider.tile.className} />
            <span className="min-w-0 flex-1">
              <span className="text-ink-1 text-tau-body block font-medium">{provider.name}</span>
              <span className="text-ink-3 text-tau-sm block truncate">
                {provider.isConfigured(props.setting)
                  ? syncTranslator.t("first.configured")
                  : provider.summary(props.setting)}
              </span>
            </span>
            <ChevronRight size={16} className="text-ink-3" aria-hidden="true" />
          </GroupRow>
        ))}
        <GroupRow onClick={() => navigator.push("plugins", { tab: "store" })}>
          {syncTranslator.t("first.add")}
        </GroupRow>
      </GroupCard>
    </div>
  );
}

export function SyncCenterSection(props: SyncCenterProps) {
  const { locale } = useSyncI18n();
  const navigator = useNavigator();
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<SyncFailure | null>(null);
  const [largePrompt, setLargePrompt] = useState<PendingLargePrompt | null>(null);
  const [uploadBlacklist, setUploadBlacklist] = useState<ResourceSyncBlacklistItem[]>([]);
  const [localSkipDownloads, setLocalSkipDownloads] = useState<LocalSkipDownloadItem[]>([]);
  const [restoringName, setRestoringName] = useState<string | null>(null);
  const pendingPlan = useRef<AbortController | null>(null);
  useEffect(() => () => pendingPlan.current?.abort(), []);
  const errorMessage = failure ? syncFailureText(failure) : null;

  const runtime = useMobilePlugins();
  const { phase: pluginPhase } = useMobilePluginStatus();
  const providers = useSyncProviders();
  const provider = providers.find(item => item.id === props.setting?.sync.plugin?.id);
  const configured = Boolean(props.setting && provider?.isConfigured(props.setting));
  const syncing = props.isSyncing || submitting;
  const busy = syncing || checking;
  const thresholdMB = normalizeLargeFileThresholdMB(props.setting?.sync.largeFileThresholdMB);
  const checkUpdateOnLaunch = props.setting?.sync.checkUpdateOnLaunch !== false;

  const loadExclusions = useCallback(async () => {
    try {
      const [bl, dl] = await Promise.all([
        tauri.resourceSyncBlacklistList().catch(() => []),
        tauri.resourceSyncSkipDownloadsList().catch(() => []),
      ]);
      if (Array.isArray(bl)) setUploadBlacklist(bl);
      if (Array.isArray(dl)) setLocalSkipDownloads(dl);
    } catch {
      // 测试或旧环境缺少命令时忽略
    }
  }, []);

  const check = async (options?: { silent?: boolean }) => {
    if (!configured || busy) return;
    setChecking(true);
    // 资源账本与数据库版本并行刷新；资源侧失败只影响那一行的徽标，不打断数据库检查
    void props.onResourceSyncRefresh().catch(() => undefined);
    void loadExclusions();
    try {
      await props.onCheckVersions();
      setFailure(null);
    } catch (error) {
      const nextFailure: SyncFailure = { cause: error, fallback: "error.checkCloud" };
      const message = syncFailureText(nextFailure);
      setFailure(nextFailure);
      if (!options?.silent) toast.error(message);
    } finally {
      setChecking(false);
    }
  };

  // 进入与从服务页返回时各检查一次：服务或配置可能刚被改过
  useEffect(() => {
    void check({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured, props.setting?.sync.plugin?.id, props.setting?.sync.plugin?.configurations]);
  usePageLifecycle({ onResume: () => void check({ silent: true }) });

  const hero = deriveSyncHero(
    {
      versions: props.versions,
      syncing,
      checking,
      errorMessage,
    },
    syncDisplayContext()
  );

  const startResourcesSafely = (approvedLargeFiles?: string[]) => {
    const startOptions = { approvedLargeFiles, largeFileThresholdMb: thresholdMB };
    void props.onResourceSyncStart(startOptions).catch(error => {
      toast({
        type: "warning",
        text: syncTranslator.t("feedback.resourceStartFailed", {
          reason: syncFailureText({ cause: error, fallback: "error.retry" }),
        }),
      });
    });
  };

  const executeUploadFlow = async (approvedLargeFiles?: string[]) => {
    setSubmitting(true);
    try {
      await props.onSyncUpload();
      setFailure(null);
      toast.success(syncTranslator.t("feedback.uploaded"));
      startResourcesSafely(approvedLargeFiles);
    } catch (error) {
      const nextFailure: SyncFailure = { cause: error, fallback: "error.sync" };
      const message = syncFailureText(nextFailure);
      setFailure(nextFailure);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const executeDownloadFlow = async () => {
    setSubmitting(true);
    try {
      await props.onSyncDownload();
      setFailure(null);
      toast.success(syncTranslator.t("feedback.downloadComplete"));
      // 拉取数据库后再规划远端新增大文件，避免先弹窗却没拿到新引用列表
      const controller = new AbortController();
      pendingPlan.current = controller;
      try {
        await waitForMobilePluginReady(controller.signal, props.activeDatabase ?? undefined);
        const plan = await tauri.resourceSyncPlan(thresholdMB);
        if (controller.signal.aborted) return;
        if (plan && plan.largePending.length > 0) {
          setLargePrompt({ mode: "download-resources", files: plan.largePending });
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setFailure({ cause: error, fallback: "error.retry" });
        toast({
          type: "warning",
          text: syncTranslator.t("feedback.resourceStartFailed", {
            reason: syncFailureText({ cause: error, fallback: "error.retry" }),
          }),
        });
        return;
      } finally {
        if (pendingPlan.current === controller) pendingPlan.current = null;
      }
      startResourcesSafely();
    } catch (error) {
      const nextFailure: SyncFailure = { cause: error, fallback: "error.sync" };
      const message = syncFailureText(nextFailure);
      setFailure(nextFailure);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const runPrimary = async () => {
    if (hero.primaryAction === "check") {
      await check();
      return;
    }
    let direction = hero.primaryAction;
    if (direction === "smart") {
      setSubmitting(true);
      try {
        const latest = await props.onCheckVersions();
        direction = latest.localVersion >= latest.remoteVersion ? "upload" : "download";
      } catch (error) {
        const nextFailure: SyncFailure = { cause: error, fallback: "error.sync" };
        setFailure(nextFailure);
        toast.error(syncFailureText(nextFailure));
        setSubmitting(false);
        return;
      }
      setSubmitting(false);
    }

    if (direction === "upload") {
      try {
        const scan = await tauri.resourceSyncScanLocalLarge(thresholdMB);
        if (scan && scan.largePending.length > 0) {
          setLargePrompt({ mode: "upload", files: scan.largePending });
          return;
        }
      } catch {
        // 本地快扫不可用时直接走上传
      }
      await executeUploadFlow();
      return;
    }
    await executeDownloadFlow();
  };

  const handleLargeDecision = async (decision: MobileLargeFileDecision) => {
    const prompt = largePrompt;
    setLargePrompt(null);
    if (!prompt) return;
    if (decision.rememberSkipped) {
      try {
        if (decision.skippedUploadNames.length > 0) {
          const nextBl = await tauri.resourceSyncBlacklistAdd(decision.skippedUploadNames);
          setUploadBlacklist(nextBl);
        }
        if (decision.skippedDownloadItems.length > 0) {
          const nextDl = await tauri.resourceSyncSkipDownloadsAdd(decision.skippedDownloadItems);
          setLocalSkipDownloads(nextDl);
        }
      } catch {
        // 忽略写入异常，仍按本次选择继续同步
      }
    }
    if (prompt.mode === "upload") {
      await executeUploadFlow(decision.approvedNames);
      return;
    }
    startResourcesSafely(decision.approvedNames);
  };

  const updateSyncField = (patch: Partial<SettingCompat["sync"]>) => {
    props.onUpdateSetting?.(
      prev => ({
        ...prev,
        sync: { ...prev.sync, ...patch },
      }),
      { persist: true }
    );
  };

  const excludedRows = useMemo(() => {
    const uploadSet = new Set(uploadBlacklist.map(item => item.fileName));
    const list: Array<{
      key: string;
      fileName: string;
      scope: "upload" | "download";
      fileSize?: number | null;
    }> = uploadBlacklist.map(item => ({
      key: `upload:${item.fileName}`,
      fileName: item.fileName,
      scope: "upload",
    }));
    for (const item of localSkipDownloads) {
      if (uploadSet.has(item.fileName)) continue;
      list.push({
        key: `download:${item.fileName}`,
        fileName: item.fileName,
        scope: "download",
        fileSize: item.fileSize,
      });
    }
    return list;
  }, [uploadBlacklist, localSkipDownloads]);

  const handleRestore = async (fileName: string, scope: "upload" | "download") => {
    if (restoringName) return;
    setRestoringName(fileName);
    try {
      if (scope === "upload") {
        setUploadBlacklist(await tauri.resourceSyncBlacklistRemove([fileName]));
        toast.success(syncTranslator.t("exclude.restored", { name: fileName }));
        startResourcesSafely([fileName]);
      } else {
        setLocalSkipDownloads(await tauri.resourceSyncSkipDownloadsRemove([fileName]));
        const result = await tauri.resourceSyncDownloadFile(fileName);
        if (!result.ok) {
          toast.error(result.message);
        } else {
          toast.success(syncTranslator.t("exclude.restored", { name: fileName }));
          void props.onResourceSyncRefresh().catch(() => undefined);
        }
      }
    } finally {
      setRestoringName(null);
    }
  };

  const openProvider = (providerId: string) => navigator.push("syncProvider", { providerId });

  if (!props.setting) {
    return null;
  }
  const databaseRow = (
    <GroupRow onClick={() => props.onOpenModule("databases")} disabled={syncing}>
      <span className="bg-tag-3-soft text-tag-3 grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl">
        <Database size={17} strokeWidth={1.9} aria-hidden="true" />
      </span>
      <span className="text-ink-1 text-tau-body min-w-0 flex-1 font-medium">
        {syncTranslator.t("database")}
      </span>
      <span className="text-ink-3 text-tau-meta max-w-[45%] truncate">
        {databaseDisplayName(props.activeDatabase)}
      </span>
      <ChevronRight size={16} className="text-ink-3" aria-hidden="true" />
    </GroupRow>
  );
  if (!provider || !configured) {
    // 首次进入且插件会话仍在启动时，不抢先展示「服务未安装」引导页
    if (!provider && !runtime && pluginPhase === "starting" && props.setting.sync.plugin?.id) {
      return null;
    }
    return (
      <div className="page-enter">
        <FirstRunView setting={props.setting} onOpenProvider={openProvider} />
        <GroupCard>{databaseRow}</GroupCard>
      </div>
    );
  }

  const databaseName = props.versions?.databaseName ?? props.activeDatabase;
  const lastSyncTime = databaseName ? readLastSyncTime(databaseName) : null;
  const lastSyncText = lastSyncTime
    ? formatRelativeTime(lastSyncTime, Date.now(), storageDisplayContext())
    : null;
  const resourceCounts = countResources(props.resourceStatusFile);
  const badge = resourceBadge(
    props.resourceProgress,
    resourceCounts,
    syncDisplayContext(),
    props.resourceStatusFile !== null
  );

  return (
    <div className="page-enter space-y-1">
      <SyncHero hero={hero} lastSyncText={lastSyncText} versions={props.versions} />
      {props.isSyncing && props.syncProgress && (
        <div className="setting-group px-[18px] py-4">
          <ProgressStatus
            value={props.syncProgress.value}
            label={formatDatabaseSyncStatus(props.syncProgress.status, locale)}
          />
        </div>
      )}

      <div className="flex gap-2.5 pt-3">
        {hero.tone === "error" && (
          <ActionButton
            label={syncTranslator.t("provider.check", { name: provider.name })}
            emphasis={false}
            busy={false}
            disabled={busy}
            onClick={() => openProvider(provider.id)}
          />
        )}
        <ActionButton
          label={hero.primaryLabel}
          emphasis={hero.primaryEmphasis || hero.tone === "error"}
          busy={syncing || (checking && hero.primaryAction === "check")}
          disabled={busy}
          onClick={() => void runPrimary()}
        />
      </div>

      <GroupLabel>{syncTranslator.t("service.syncTo")}</GroupLabel>
      <GroupCard>
        <GroupRow onClick={() => navigator.push("syncProviders", {})} disabled={syncing}>
          <LetterTile letter={provider.tile.letter} className={provider.tile.className} />
          <span className="min-w-0 flex-1">
            <span className="text-ink-1 text-tau-body block font-medium">{provider.name}</span>
            <span className="text-ink-3 text-tau-sm block truncate">
              {syncing ? syncTranslator.t("service.cannotSwitch") : provider.summary(props.setting)}
            </span>
          </span>
          <ChevronRight size={16} className="text-ink-3" aria-hidden="true" />
        </GroupRow>
      </GroupCard>

      <GroupLabel>{syncTranslator.t("contents")}</GroupLabel>
      <GroupCard>
        {databaseRow}
        <GroupRow onClick={() => props.onOpenModule("sync-status-resource")}>
          <span className="bg-tag-4-soft text-tag-4 grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl">
            <ImageIcon size={17} strokeWidth={1.9} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="text-ink-1 text-tau-body block font-medium">
              {syncTranslator.t("resource.title")}
            </span>
            <span className="text-ink-3 text-tau-sm block truncate">
              {props.resourceProgress?.errorMessage ||
                (props.resourceStatusFile
                  ? syncCount("resource.row", resourceCounts.total, {
                      summary: resourceSummary(resourceCounts, syncDisplayContext()),
                    })
                  : syncTranslator.t("resource.uncheckedHint"))}
            </span>
          </span>
          {badge && (
            <span
              className={`text-tau-micro shrink-0 rounded-full px-2 py-0.5 font-semibold ${BADGE_TONE[badge.tone]}`}
            >
              {badge.text}
            </span>
          )}
          <ChevronRight size={16} className="text-ink-3" aria-hidden="true" />
        </GroupRow>
      </GroupCard>

      {props.onUpdateSetting && (
        <>
          <GroupLabel>{syncTranslator.t("rules.title")}</GroupLabel>
          <GroupCard>
            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-ink-1 text-tau-body font-medium">
                  {syncTranslator.t("rules.launchCheck")}
                </div>
                <div className="text-ink-3 text-tau-sm">
                  {syncTranslator.t("rules.launchCheckHint")}
                </div>
              </div>
              <Switch
                checked={checkUpdateOnLaunch}
                onCheckedChange={checked => updateSyncField({ checkUpdateOnLaunch: checked })}
                aria-label={syncTranslator.t("rules.launchCheck")}
              />
            </div>
            <div className="border-line-2 border-t px-4 py-3">
              <div className="text-ink-1 text-tau-body font-medium">
                {syncTranslator.t("rules.threshold")}
              </div>
              <div className="text-ink-3 text-tau-sm mb-2.5">
                {syncTranslator.t("rules.thresholdHint")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {LARGE_FILE_THRESHOLD_PRESETS_MB.map(preset => {
                  const active = thresholdMB === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => updateSyncField({ largeFileThresholdMB: preset })}
                      className={`text-tau-sm h-7 rounded-full px-3 transition-colors ${
                        active
                          ? "bg-accent-soft text-accent-text font-semibold"
                          : "bg-page text-ink-2"
                      }`}
                    >
                      {preset === 0 ? syncTranslator.t("rules.unlimited") : `${preset} MB`}
                    </button>
                  );
                })}
              </div>
            </div>
          </GroupCard>
        </>
      )}

      {excludedRows.length > 0 && (
        <>
          <GroupLabel>{syncTranslator.t("exclude.title")}</GroupLabel>
          <GroupCard>
            {excludedRows.map(row => (
              <div
                key={row.key}
                className="border-line-2 flex items-center gap-3 border-t px-4 py-3 first:border-t-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-ink-1 text-tau-body truncate font-medium">
                    {row.fileName}
                  </div>
                  <div className="text-ink-3 text-tau-sm truncate">
                    {row.fileSize
                      ? `${formatSyncFileSize(row.fileSize, syncDisplayContext().locale)} · `
                      : ""}
                    {row.scope === "upload"
                      ? syncTranslator.t("exclude.scopeUpload")
                      : syncTranslator.t("exclude.scopeDownload")}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={restoringName === row.fileName}
                  onClick={() => void handleRestore(row.fileName, row.scope)}
                  className="bg-page text-accent-text text-tau-sm h-8 shrink-0 rounded-full px-3 font-semibold disabled:opacity-50"
                >
                  {syncTranslator.t("exclude.restore")}
                </button>
              </div>
            ))}
          </GroupCard>
        </>
      )}

      <GroupLabel>{syncTranslator.t("more")}</GroupLabel>
      <GroupCard>
        <GroupRow onClick={() => props.onOpenModule("sync-overwrite")} disabled={syncing}>
          <span className="bg-tag-5-soft text-tag-5 grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl">
            <ShieldAlert size={17} strokeWidth={1.9} aria-hidden="true" />
          </span>
          <span className="text-ink-1 text-tau-body min-w-0 flex-1 font-medium">
            {syncTranslator.t("overwrite.title")}
          </span>
          <ChevronRight size={16} className="text-ink-3" aria-hidden="true" />
        </GroupRow>
      </GroupCard>

      <LargeFileConfirmSheet
        open={largePrompt !== null}
        thresholdMB={thresholdMB}
        files={largePrompt?.files ?? []}
        onCancel={() => setLargePrompt(null)}
        onConfirm={decision => void handleLargeDecision(decision)}
      />
    </div>
  );
}
