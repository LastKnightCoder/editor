// 资源文件页：resources 目录与同步服务之间的双向镜像。状态卡 + 拇指区一个主按钮（同同步中心），
// 下方按「需要处理 / 待上传 / 待下载 / 全部」列出文件。进入与返回时静默刷新一次账本。

import { isLargeResourceFile } from "@tau/shared/sync-large-files";
import { formatSyncFileSize } from "./format";
import {
  syncTranslator,
  useSyncI18n,
  type SyncMessageKey,
  syncCount,
  syncDisplayContext,
} from "./i18n";
import { formatRelativeTime } from "../storage/format";
import { storageDisplayContext } from "../storage/i18n";
import { useEffect, useMemo, useState } from "react";
import {
  CircleCheck,
  Cloud,
  CloudOff,
  CloudUpload,
  File as FileIcon,
  Image as ImageIcon,
  RefreshCw,
} from "lucide-react";
import type {
  ResourceSyncActionResponse,
  ResourceSyncProgress,
  ResourceSyncStatusFile,
} from "../../../types";
import * as tauri from "../../../services/tauri";
import { toast } from "../../../components/toast";
import { usePageLifecycle } from "../../../router";
import { parseInvokeError } from "../../../services/errors";
import type { SettingModuleKey } from "../components/types";
import { GroupCard, GroupNote, GroupRow } from "../components/ui";
import { ActionButton } from "../storage/fields";
import {
  countResources,
  defaultResourceFilter,
  deriveResourceHero,
  filterResources,
  isResourceSyncRunning,
  resourceSummary,
  type ResourceFilter,
  type ResourceHeroState,
} from "./resourceState";
import { syncFailureText, resourceProgressErrorText, type SyncFailure } from "./syncErrors";

const PAGE_SIZE = 30;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic)$/i;

const ORB_TONE: Record<ResourceHeroState["tone"], string> = {
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  run: "bg-info-soft text-info",
  error: "bg-danger-soft text-danger",
  idle: "bg-accent-soft text-accent-text",
};

const FILTER_LABELS: Record<ResourceFilter, SyncMessageKey> = {
  error: "filter.error",
  upload: "filter.upload",
  download: "filter.download",
  all: "filter.all",
};

function HeroIcon(props: { icon: ResourceHeroState["icon"] }) {
  useSyncI18n();
  const common = { size: 34, strokeWidth: 1.9, "aria-hidden": true } as const;
  switch (props.icon) {
    case "check":
      return <CircleCheck {...common} />;
    case "upload":
      return <CloudUpload {...common} />;
    case "sync":
      return <RefreshCw {...common} className="animate-spin [animation-duration:1.6s]" />;
    case "error":
      return <CloudOff {...common} />;
    default:
      return <Cloud {...common} />;
  }
}

function baseName(path: string): string {
  const segments = path.split("/");
  return segments[segments.length - 1] || path;
}

export type ResourceFilesProps = {
  progress: ResourceSyncProgress;
  statusFile: ResourceSyncStatusFile | null;
  isSyncing: boolean;
  thresholdMB?: number;
  onRefresh: () => Promise<void>;
  onStart: () => Promise<ResourceSyncActionResponse>;
  onRetryFailed: () => Promise<ResourceSyncActionResponse>;
  onCancel: () => Promise<ResourceSyncActionResponse>;
  onOpenModule: (module: SettingModuleKey) => void;
};

export function ResourceFilesSection(props: ResourceFilesProps) {
  useSyncI18n();
  const [failure, setFailure] = useState<SyncFailure | null>(null);
  const errorMessage = failure ? syncFailureText(failure) : null;
  const [configMissing, setConfigMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);
  const [filter, setFilter] = useState<ResourceFilter | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);

  const running = props.isSyncing || isResourceSyncRunning(props.progress);
  const counts = useMemo(() => countResources(props.statusFile), [props.statusFile]);
  const activeFilter = filter ?? defaultResourceFilter(counts);
  const entries = useMemo(
    () => filterResources(props.statusFile, activeFilter),
    [props.statusFile, activeFilter]
  );

  const handleError = (error: unknown, fallback: SyncMessageKey, silent: boolean) => {
    if (parseInvokeError(error).code === "RESOURCE_SYNC_CONFIG_MISSING") {
      setConfigMissing(true);
      return;
    }
    const nextFailure = { cause: error, fallback };
    const message = syncFailureText(nextFailure);
    setFailure(nextFailure);
    if (!silent) toast.error(message);
  };

  const refresh = async (options?: { silent?: boolean }) => {
    if (running) return;
    setFailure(null);
    setBusy(true);
    setRefreshing(true);
    try {
      await props.onRefresh();
      setFailure(null);
      setConfigMissing(false);
    } catch (error) {
      handleError(error, "error.readResource", Boolean(options?.silent));
    } finally {
      setRefreshing(false);
      setBusy(false);
    }
  };

  useEffect(() => {
    void refresh({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  usePageLifecycle({ onResume: () => void refresh({ silent: true }) });

  const lastSyncTime = props.statusFile?.lastSyncTime;
  const hero = deriveResourceHero(
    {
      progress: props.progress,
      counts,
      errorMessage:
        errorMessage ??
        resourceProgressErrorText(props.progress, syncTranslator.t("resource.errorHint")),
      configMissing,
      lastSyncText: lastSyncTime
        ? formatRelativeTime(lastSyncTime, Date.now(), storageDisplayContext())
        : null,
      checked: props.statusFile !== null,
      checking: refreshing,
    },
    syncDisplayContext()
  );

  const runAction = async (action: () => Promise<ResourceSyncActionResponse>) => {
    setBusy(true);
    try {
      const result = await action();
      if (!result.ok) throw new Error(`${result.code ?? "RESOURCE_SYNC_FAILED"}:${result.message}`);
      setFailure(null);
      setConfigMissing(false);
    } catch (error) {
      handleError(error, "error.runResource", false);
    } finally {
      setBusy(false);
    }
  };

  const runPrimary = () => {
    switch (hero.primaryAction) {
      case "cancel":
        void runAction(props.onCancel);
        return;
      case "retry":
        void runAction(props.onRetryFailed);
        return;
      case "start":
        void runAction(props.onStart);
        return;
      case "configure":
        props.onOpenModule("database");
        return;
      default:
        void refresh();
    }
  };

  const filters = (["error", "upload", "download", "all"] as const).filter(
    key => key === "all" || counts[key] > 0
  );
  const percent =
    props.progress.totalFiles > 0
      ? Math.round((props.progress.processedFiles / props.progress.totalFiles) * 100)
      : 0;

  return (
    <div className="page-enter space-y-1">
      <section className="setting-group px-[18px] pt-6 pb-4 text-center">
        <span
          className={`mx-auto mb-3 grid h-[76px] w-[76px] place-items-center rounded-full ${ORB_TONE[hero.tone]}`}
        >
          <HeroIcon icon={hero.icon} />
        </span>
        <h2 className="text-ink-1 text-tau-title-lg font-extrabold tracking-tight">{hero.title}</h2>
        <p className="text-ink-2 text-tau-sm mt-1 leading-relaxed">{hero.description}</p>
        {props.statusFile &&
          !hero.description.includes(resourceSummary(counts, syncDisplayContext())) && (
            <p className="text-ink-3 text-tau-sm mt-1">
              {resourceSummary(counts, syncDisplayContext())}
            </p>
          )}
        {running && props.progress.currentFile && (
          <p className="text-ink-3 text-tau-sm mt-0.5 truncate">{props.progress.currentFile}</p>
        )}
        {running && (
          <div className="bg-line-1 mx-2 mt-3.5 h-1.5 overflow-hidden rounded-full">
            <div
              className="bg-accent h-full rounded-full transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
      </section>

      <div className="flex gap-2.5 pt-3">
        <ActionButton
          label={hero.primaryLabel}
          emphasis={hero.primaryEmphasis}
          busy={busy && !running}
          disabled={busy && hero.primaryAction !== "cancel"}
          onClick={runPrimary}
        />
      </div>

      {counts.total > 0 && !configMissing && (
        <>
          <div className="flex gap-1.5 overflow-x-auto px-0.5 pt-4 pb-0.5" role="tablist">
            {filters.map(key => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeFilter === key}
                onClick={() => {
                  setFilter(key);
                  setLimit(PAGE_SIZE);
                }}
                className={`text-tau-sm h-[30px] shrink-0 rounded-full px-3 ${
                  activeFilter === key
                    ? "bg-accent-soft text-accent-text font-semibold"
                    : "bg-surface text-ink-2"
                }`}
              >
                {syncTranslator.t(FILTER_LABELS[key])}{" "}
                <span className="tabular-nums opacity-75">
                  {key === "all" ? counts.total : counts[key]}
                </span>
              </button>
            ))}
          </div>
          <div className="pt-2">
            <GroupCard>
              {entries.slice(0, limit).map(([path, status]) => {
                const isLargePending =
                  status.syncStatus === "pending" &&
                  isLargeResourceFile(status.fileSize, props.thresholdMB);
                return (
                  <GroupRow key={path}>
                    <span className="bg-page text-ink-3 grid h-[34px] w-[34px] shrink-0 place-items-center rounded-xl">
                      {IMAGE_EXT_RE.test(path) ? (
                        <ImageIcon size={16} aria-hidden="true" />
                      ) : (
                        <FileIcon size={16} aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="text-ink-1 text-tau-body block truncate font-medium">
                        {baseName(path)}
                      </span>
                      <span
                        className={`text-tau-sm block ${status.syncStatus === "error" ? "text-danger break-words" : "text-ink-3 truncate"}`}
                      >
                        {status.syncStatus === "error"
                          ? [
                              status.errorMessage || syncTranslator.t("error.sync"),
                              status.retryCount > 0
                                ? syncCount("resource.retryCount", status.retryCount)
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : [
                              formatSyncFileSize(status.fileSize, syncDisplayContext().locale),
                              status.syncStatus === "synced"
                                ? syncTranslator.t("status.synced")
                                : status.syncDirection === "download"
                                  ? syncTranslator.t("filter.download")
                                  : syncTranslator.t("filter.upload"),
                              isLargePending ? syncTranslator.t("large.tag") : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                      </span>
                    </span>
                    {isLargePending && status.syncDirection === "download" && !running && (
                      <button
                        type="button"
                        disabled={downloadingName !== null}
                        onClick={async () => {
                          setDownloadingName(path);
                          try {
                            const res = await tauri.resourceSyncDownloadFile(path);
                            if (!res.ok) toast.error(res.message);
                            else await refresh({ silent: true });
                          } finally {
                            setDownloadingName(null);
                          }
                        }}
                        className="bg-page text-accent-text text-tau-sm h-7 shrink-0 rounded-full px-3 font-semibold disabled:opacity-50"
                      >
                        {syncTranslator.t("action.downloadSingle")}
                      </button>
                    )}
                  </GroupRow>
                );
              })}
              {entries.length > limit && (
                <button
                  type="button"
                  onClick={() => setLimit(value => value + PAGE_SIZE)}
                  className="text-accent-text active:bg-hover text-tau-body h-12 w-full font-semibold"
                >
                  {syncCount("resource.more", entries.length - limit)}
                </button>
              )}
            </GroupCard>
          </div>
        </>
      )}
      <GroupNote>{syncTranslator.t("resource.mirrorHint")}</GroupNote>
    </div>
  );
}
