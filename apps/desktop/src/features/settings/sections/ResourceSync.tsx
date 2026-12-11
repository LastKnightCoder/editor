/** 同步规则、大文件阈值、按方向作用域的排除名单与可折叠资源明细。 */

import {
  syncTranslator,
  useSyncI18n,
  syncCount,
  syncDisplayContext,
  type SyncMessageKey,
} from "../sync/i18n";
import { useMemo, useState } from "react";
import { formatSyncTime, formatSyncFileSize } from "../sync/format";
import clsx from "clsx";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Download,
  File as FileIcon,
  Image as ImageIcon,
  Plus,
} from "lucide-react";
import {
  ROW_DIVIDER,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  Segmented,
  SettingRow,
  Switch,
  toast,
  useEdgeFade,
} from "@tau/ui";
import {
  LARGE_FILE_THRESHOLD_PRESETS_MB,
  isLargeResourceFile,
  normalizeLargeFileThresholdMB,
} from "@tau/shared/sync-large-files";
import useSettingStore from "@/stores/useSettingStore";
import { ResourceSyncStatus } from "@/types";
import type { IFileSyncStatus } from "@/types";
import { SettingsGroup } from "../components/SettingsGroup";
import { StatusChip } from "../components/StatusChip";
import type { FileFilter, ResourceSyncModel } from "./useResourceSyncModel";

const FILE_STATUS_TEXTS: Record<ResourceSyncStatus, SyncMessageKey> = {
  [ResourceSyncStatus.Pending]: "status.pending",
  [ResourceSyncStatus.Syncing]: "status.syncing",
  [ResourceSyncStatus.Synced]: "status.synced",
  [ResourceSyncStatus.Error]: "status.retry",
};

const FILE_STATUS_TONES = {
  [ResourceSyncStatus.Pending]: "neutral",
  [ResourceSyncStatus.Syncing]: "accent",
  [ResourceSyncStatus.Synced]: "ok",
  [ResourceSyncStatus.Error]: "danger",
} as const;

const FILE_FILTER_LABELS: Record<FileFilter, SyncMessageKey> = {
  all: "filter.all",
  upload: "action.upload",
  download: "action.download",
  error: "status.retry",
};

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;

function matchFilter(status: IFileSyncStatus, filter: FileFilter): boolean {
  switch (filter) {
    case "upload":
    case "download":
      return status.syncDirection === filter;
    case "error":
      return status.syncStatus === ResourceSyncStatus.Error;
    default:
      return true;
  }
}

export function SyncRulesAndFiles({
  model,
  filter,
  ready,
  configured,
  onFilterChange,
}: {
  model: ResourceSyncModel;
  filter: FileFilter;
  ready: boolean;
  configured: boolean;
  onFilterChange: (filter: FileFilter) => void;
}) {
  useSyncI18n();
  const syncSetting = useSettingStore(s => s.setting.sync);
  const setCheckUpdateOnLaunch = useSettingStore(s => s.setCheckUpdateOnLaunch);
  const setLargeFileThresholdMB = useSettingStore(s => s.setLargeFileThresholdMB);
  const checkUpdateOnLaunch = syncSetting.checkUpdateOnLaunch ?? true;
  const thresholdMB = normalizeLargeFileThresholdMB(syncSetting.largeFileThresholdMB);
  const locale = syncDisplayContext().locale;

  const { entries, issues, counts, blacklist, localSkipDownloads, isSyncing } = model;
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  useEdgeFade(listEl);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const [downloadingName, setDownloadingName] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      entries.filter(
        ([, status]) =>
          (status.syncDirection !== null || status.syncStatus !== ResourceSyncStatus.Synced) &&
          matchFilter(status, filter)
      ),
    [entries, filter]
  );

  const [blacklistOpen, setBlacklistOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const blacklistNames = useMemo(
    () => new Set(blacklist.items.map(item => item.fileName)),
    [blacklist.items]
  );
  const candidates = useMemo(
    () => entries.map(([name]) => name).filter(name => !blacklistNames.has(name)),
    [entries, blacklistNames]
  );

  const excludedRows = useMemo(() => {
    const rows: Array<{
      key: string;
      fileName: string;
      scope: "upload" | "download";
      fileSize?: number | null;
    }> = [];
    for (const item of blacklist.items) {
      rows.push({
        key: `upload:${item.fileName}`,
        fileName: item.fileName,
        scope: "upload",
      });
    }
    for (const item of localSkipDownloads.items) {
      if (blacklistNames.has(item.fileName)) continue;
      rows.push({
        key: `download:${item.fileName}`,
        fileName: item.fileName,
        scope: "download",
        fileSize: item.fileSize,
      });
    }
    return rows;
  }, [blacklist.items, localSkipDownloads.items, blacklistNames]);

  const handleAddBlacklist = async () => {
    if (!selected.length) return;
    await blacklist.addItems(selected);
    toast.success(syncCount("exclude.added", selected.length));
    setBlacklistOpen(false);
  };

  const handleRestore = async (fileName: string, scope: "upload" | "download") => {
    if (scope === "upload") {
      await blacklist.removeItems({ fileNames: [fileName] });
    } else {
      await localSkipDownloads.removeItems([fileName]);
    }
    toast.success(syncTranslator.t("exclude.restored", { name: fileName }));
    if (ready && !isSyncing && !model.refreshing) {
      if (scope === "download") {
        setDownloadingName(fileName);
        try {
          const result = await model.handleDownloadFile(fileName);
          if (!result.ok && result.message) toast.error(result.message);
        } finally {
          setDownloadingName(null);
        }
      } else {
        void model.handleSync(undefined, [fileName]);
      }
    }
  };

  const handleSingleDownload = async (fileName: string) => {
    if (!ready || isSyncing || model.refreshing || downloadingName) return;
    setDownloadingName(fileName);
    try {
      const result = await model.handleDownloadFile(fileName);
      if (!result.ok && result.message) {
        toast.error(result.message);
      } else {
        toast.success(syncTranslator.t("status.downloaded"));
      }
    } finally {
      setDownloadingName(null);
    }
  };

  const isDetailsExpanded = detailsOpen || counts.error > 0;

  return (
    <>
      <SettingsGroup
        title={syncTranslator.t("rules.title")}
        description={syncTranslator.t("rules.description")}
      >
        <SettingRow
          title={syncTranslator.t("rules.launchCheck.title")}
          description={syncTranslator.t("rules.launchCheck.description")}
        >
          <Switch
            checked={checkUpdateOnLaunch}
            onCheckedChange={setCheckUpdateOnLaunch}
            aria-label={syncTranslator.t("rules.launchCheck.title")}
          />
        </SettingRow>

        <SettingRow
          title={syncTranslator.t("rules.threshold.title")}
          description={syncTranslator.t("rules.threshold.description")}
        >
          <Segmented
            label={syncTranslator.t("rules.threshold.title")}
            size="sm"
            value={String(thresholdMB)}
            onValueChange={value => setLargeFileThresholdMB(Number(value))}
          >
            {LARGE_FILE_THRESHOLD_PRESETS_MB.map(preset => (
              <Segmented.Item
                key={preset}
                value={String(preset)}
                label={
                  preset === 0 ? syncTranslator.t("rules.threshold.unlimited") : `${preset} MB`
                }
              />
            ))}
          </Segmented>
        </SettingRow>

        {configured && (
          <div className={clsx("px-3 py-2.5", ROW_DIVIDER)}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-tau-body-lg text-ink-1 font-medium">
                  {syncTranslator.t("exclude.title")}
                </div>
                <div className="text-tau-meta text-ink-2">
                  {syncTranslator.t("exclude.description")}
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={Plus}
                disabled={candidates.length === 0}
                onClick={() => setBlacklistOpen(true)}
              >
                {syncTranslator.t("exclude.add")}
              </Button>
            </div>
            {excludedRows.length === 0 ? (
              <div className="text-tau-meta text-ink-3 py-1.5">
                {syncTranslator.t("files.empty")}
              </div>
            ) : (
              <div className="space-y-1">
                {excludedRows.map(row => (
                  <div
                    key={row.key}
                    className={clsx("flex items-center justify-between gap-3 py-2", ROW_DIVIDER)}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="font-tau-mono text-ink-1 truncate text-[12px]"
                        title={row.fileName}
                      >
                        {row.fileName}
                      </div>
                      <div className="text-tau-meta text-ink-2">
                        {row.fileSize ? `${formatSyncFileSize(row.fileSize, locale)} · ` : ""}
                        {row.scope === "upload"
                          ? syncTranslator.t("exclude.scopeUpload")
                          : syncTranslator.t("exclude.scopeDownload")}
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={downloadingName === row.fileName}
                      onClick={() => void handleRestore(row.fileName, row.scope)}
                    >
                      {syncTranslator.t("exclude.restore")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {configured && (
          <div className={clsx("px-1 py-1", ROW_DIVIDER)}>
            <button
              type="button"
              aria-expanded={isDetailsExpanded}
              className="hover:bg-hover text-tau-meta text-ink-2 flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition-colors"
              onClick={() => setDetailsOpen(prev => !prev)}
            >
              <span className="flex items-center gap-1.5 font-medium">
                {isDetailsExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span>{syncTranslator.t("files.toggleSummary", { total: counts.all })}</span>
              </span>
              {counts.error > 0 && (
                <StatusChip tone="danger">{syncCount("count.failed", counts.error)}</StatusChip>
              )}
            </button>

            {isDetailsExpanded && (
              <div className="pt-1 pb-1">
                {isSyncing && model.progress.status !== "syncing" ? (
                  <div className="text-tau-meta text-ink-2 px-3 py-3">
                    {syncTranslator.t("files.afterComparison")}
                  </div>
                ) : entries.length === 0 && issues.length === 0 ? (
                  <div className="text-tau-meta text-ink-2 px-3 py-3">
                    {model.progress.status === "completed"
                      ? syncTranslator.t("files.noTransfer")
                      : syncTranslator.t("files.noDetails")}
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
                      <Segmented
                        label={syncTranslator.t("files.filter")}
                        size="sm"
                        value={filter}
                        onValueChange={v => onFilterChange(v as FileFilter)}
                      >
                        {(Object.keys(FILE_FILTER_LABELS) as FileFilter[]).map(key => (
                          <Segmented.Item
                            key={key}
                            value={key}
                            label={`${syncTranslator.t(FILE_FILTER_LABELS[key])} ${counts[key].toLocaleString(locale)}`}
                          />
                        ))}
                      </Segmented>
                    </div>
                    <div
                      ref={setListEl}
                      className="edge-fade-scroll max-h-[320px] overflow-x-hidden overflow-y-auto"
                    >
                      {(filter === "all" || filter === "error") &&
                        issues.map((issue, index) => (
                          <div
                            key={`${issue.resource}:${index}`}
                            className={clsx("px-3 py-2", ROW_DIVIDER)}
                          >
                            <div className="font-tau-mono text-ink-1 text-[12px] break-all">
                              {issue.resource}
                            </div>
                            <div className="text-tau-meta text-danger break-words">
                              {issue.message}
                            </div>
                          </div>
                        ))}
                      {filtered.map(([name, status]) => {
                        const isLargePending =
                          status.syncStatus === ResourceSyncStatus.Pending &&
                          isLargeResourceFile(status.fileSize, thresholdMB);
                        return (
                          <FileRow
                            key={name}
                            name={name}
                            status={status}
                            isLargePending={isLargePending}
                            downloading={downloadingName === name}
                            onRetry={
                              ready && !isSyncing && !model.refreshing
                                ? () => {
                                    onFilterChange("all");
                                    void model.handleSync(name);
                                  }
                                : undefined
                            }
                            onDownloadSingle={
                              ready &&
                              !isSyncing &&
                              !model.refreshing &&
                              status.syncDirection === "download" &&
                              status.syncStatus === ResourceSyncStatus.Pending
                                ? () => void handleSingleDownload(name)
                                : undefined
                            }
                          />
                        );
                      })}
                      {filter === "all" && counts.skipped > 0 ? (
                        <details
                          open={showSkipped}
                          onToggle={e => setShowSkipped(e.currentTarget.open)}
                        >
                          <summary className="text-tau-sm text-ink-2 cursor-pointer px-3 py-2">
                            {syncCount("resource.skipped", counts.skipped)}
                          </summary>
                          {showSkipped &&
                            entries
                              .filter(([, file]) => file.syncDirection === null)
                              .map(([name, status]) => (
                                <FileRow key={name} name={name} status={status} />
                              ))}
                        </details>
                      ) : (
                        filtered.length === 0 &&
                        !(issues.length > 0 && (filter === "all" || filter === "error")) && (
                          <div className="text-tau-meta text-ink-2 px-3 py-3">
                            {syncTranslator.t("files.noMatch")}
                          </div>
                        )
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </SettingsGroup>

      <Dialog
        open={blacklistOpen}
        onOpenChange={setBlacklistOpen}
        onAfterClose={() => setSelected([])}
        title={syncTranslator.t("exclude.dialogTitle")}
        subtitle={syncTranslator.t("exclude.hint")}
        footer={
          <>
            <Button variant="secondary" size="sm" onClick={() => setBlacklistOpen(false)}>
              {syncTranslator.t("action.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!selected.length}
              onClick={() => void handleAddBlacklist()}
            >
              {syncTranslator.t("action.add")}
              {selected.length > 0 ? `(${selected.length})` : ""}
            </Button>
          </>
        }
      >
        <DialogBody>
          <div className="flex flex-col gap-1">
            {candidates.map(name => (
              <label
                key={name}
                className="border-line-2 flex items-center gap-2.5 border-b py-1.5 last:border-b-0"
              >
                <Checkbox
                  checked={selected.includes(name)}
                  onChange={e => {
                    setSelected(prev =>
                      e.target.checked ? [...prev, name] : prev.filter(item => item !== name)
                    );
                  }}
                />
                <span className="font-tau-mono text-ink-1 min-w-0 flex-1 truncate text-[12px]">
                  {name}
                </span>
              </label>
            ))}
          </div>
        </DialogBody>
      </Dialog>
    </>
  );
}

function FileRow({
  name,
  status,
  isLargePending,
  downloading,
  onRetry,
  onDownloadSingle,
}: {
  name: string;
  status: IFileSyncStatus;
  isLargePending?: boolean;
  downloading?: boolean;
  onRetry?: () => void;
  onDownloadSingle?: () => void;
}) {
  useSyncI18n();
  const isError = status.syncStatus === ResourceSyncStatus.Error;
  const Icon = IMAGE_EXT_RE.test(name) ? ImageIcon : FileIcon;
  return (
    <div
      className={clsx("rounded-tau-sm flex min-h-[52px] items-center gap-3 px-3 py-2", ROW_DIVIDER)}
    >
      <span className="bg-hover text-ink-2 rounded-tau-sm grid size-8 shrink-0 place-items-center">
        <Icon size={15} strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-ink-1 font-tau-mono truncate text-[12px]" title={name}>
          {name}
        </div>
        <div
          className={clsx("text-tau-meta text-ink-2", isError ? "break-words" : "truncate")}
          title={isError ? (status.errorMessage ?? undefined) : undefined}
        >
          {formatSyncFileSize(status.fileSize, syncDisplayContext().locale)}
          {isError && status.errorMessage
            ? ` · ${status.errorMessage}`
            : ` · ${formatSyncTime(status.lastSyncTime, syncDisplayContext().locale)}`}
        </div>
      </div>
      {status.syncDirection && (
        <span
          className="text-ink-3 grid place-items-center"
          title={
            status.syncDirection === "upload"
              ? syncTranslator.t("action.upload")
              : syncTranslator.t("action.download")
          }
        >
          {status.syncDirection === "upload" ? (
            <ArrowUp size={14} strokeWidth={1.75} />
          ) : (
            <ArrowDown size={14} strokeWidth={1.75} />
          )}
        </span>
      )}
      <StatusChip tone={isLargePending ? "warn" : FILE_STATUS_TONES[status.syncStatus]}>
        {isLargePending
          ? syncTranslator.t("large.tag")
          : status.syncStatus === ResourceSyncStatus.Synced
            ? status.syncDirection === "upload"
              ? syncTranslator.t("status.uploaded")
              : status.syncDirection === "download"
                ? syncTranslator.t("status.downloaded")
                : syncTranslator.t("status.wasSkipped")
            : syncTranslator.t(FILE_STATUS_TEXTS[status.syncStatus])}
      </StatusChip>
      {isError && onRetry && (
        <Button
          size="sm"
          variant="secondary"
          aria-label={syncTranslator.t("files.retryAria", { name: name })}
          onClick={onRetry}
        >
          {syncTranslator.t("action.retry")}
        </Button>
      )}
      {!isError && isLargePending && onDownloadSingle && (
        <Button
          size="sm"
          variant="secondary"
          icon={Download}
          loading={downloading}
          onClick={onDownloadSingle}
        >
          {syncTranslator.t("action.downloadSingle")}
        </Button>
      )}
    </div>
  );
}
