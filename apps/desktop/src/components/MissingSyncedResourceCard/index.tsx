import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, CloudOff, Download, FileText, Film, Image as ImageIcon } from "lucide-react";
import { Button } from "@tau/ui";
import {
  extractManagedResourceFileName,
  type MissingResourceInfo,
} from "@tau/shared/sync-large-files";
import { downloadSingleResourceFile, inspectMissingResourceFile } from "@/commands";
import useSettingStore, { ESync } from "@/stores/useSettingStore";
import type { ResourceSyncOptions } from "@/types";
import { formatSyncFileSize } from "@/features/settings/sync/format";
import { syncDisplayContext, syncTranslator, useSyncI18n } from "@/features/settings/sync/i18n";

export type MissingResourceMediaKind = "image" | "video" | "audio" | "file";

function isSyncPlaceholderReason(info: MissingResourceInfo | null): info is MissingResourceInfo {
  return (
    info !== null &&
    (info.reason === "upload-excluded" ||
      info.reason === "download-skipped" ||
      info.reason === "not-downloaded")
  );
}

function getActiveSyncOptions(): ResourceSyncOptions | null {
  const sync = useSettingStore.getState().setting.sync;
  const pluginId = sync.active === ESync.Plugin ? sync.plugin?.id : undefined;
  const config = pluginId ? sync.plugin?.configurations[pluginId] : undefined;
  if (!pluginId || config === undefined) return null;
  return { provider: "plugin", pluginId, config };
}

export function useMissingSyncedResource(
  source: string | null | undefined,
  options?: { checkOnMount?: boolean; onDownloaded?: () => void }
) {
  const fileName = extractManagedResourceFileName(source);
  const scope = useMemo(() => ({}), [source]);
  const activeScope = useRef<object | null>(scope);
  activeScope.current = scope;
  const onDownloaded = useRef(options?.onDownloaded);
  onDownloaded.current = options?.onDownloaded;
  const [info, setInfo] = useState<MissingResourceInfo | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inspect = useCallback(async () => {
    if (!fileName) return null;
    try {
      const next = await inspectMissingResourceFile(getActiveSyncOptions(), fileName);
      if (activeScope.current !== scope) return null;
      if (isSyncPlaceholderReason(next)) {
        setInfo(next);
        return next;
      }
      setInfo(null);
      return null;
    } catch {
      return null;
    }
  }, [fileName, scope]);

  useEffect(() => {
    activeScope.current = scope;
    setInfo(null);
    setError(null);
    setDownloading(false);
    if (options?.checkOnMount && fileName) {
      void inspect();
    }
    return () => {
      if (activeScope.current === scope) activeScope.current = null;
    };
  }, [fileName, options?.checkOnMount, inspect, scope]);

  const download = useCallback(async () => {
    if (!fileName || downloading || activeScope.current !== scope) return;
    const syncOptions = getActiveSyncOptions();
    if (!syncOptions) {
      setError(syncTranslator.t("error.config"));
      return;
    }
    setDownloading(true);
    setError(null);
    try {
      const result = await downloadSingleResourceFile(syncOptions, fileName);
      if (activeScope.current !== scope) return;
      if (!result.ok) {
        setError(result.message || syncTranslator.t("error.download"));
        return;
      }
      setInfo(null);
      onDownloaded.current?.();
    } catch (err) {
      if (activeScope.current !== scope) return;
      setError(err instanceof Error ? err.message : syncTranslator.t("error.download"));
    } finally {
      if (activeScope.current === scope) setDownloading(false);
    }
  }, [fileName, downloading, scope]);

  return { fileName, info, downloading, error, inspect, download };
}

function MediaIcon({ kind, excluded }: { kind: MissingResourceMediaKind; excluded: boolean }) {
  if (excluded) return <CloudOff size={16} strokeWidth={1.75} />;
  switch (kind) {
    case "image":
      return <ImageIcon size={16} strokeWidth={1.75} />;
    case "video":
      return <Film size={16} strokeWidth={1.75} />;
    case "audio":
      return <AudioLines size={16} strokeWidth={1.75} />;
    default:
      return <FileText size={16} strokeWidth={1.75} />;
  }
}

export function MissingSyncedResourceCard({
  info,
  kind,
  displayName,
  downloading,
  error,
  onDownload,
}: {
  info: MissingResourceInfo;
  kind: MissingResourceMediaKind;
  displayName?: string;
  downloading: boolean;
  error: string | null;
  onDownload: () => void;
}) {
  useSyncI18n();
  const locale = syncDisplayContext().locale;
  const isExcluded = info.reason === "upload-excluded";
  const label = displayName?.trim() || info.fileName;
  const sizeText =
    typeof info.fileSize === "number" && info.fileSize > 0
      ? formatSyncFileSize(info.fileSize, locale)
      : null;

  const statusText = isExcluded
    ? syncTranslator.t("placeholder.uploadExcluded")
    : info.reason === "download-skipped"
      ? syncTranslator.t("placeholder.downloadSkipped")
      : syncTranslator.t("placeholder.notDownloaded");

  return (
    <div
      contentEditable={false}
      className={
        isExcluded
          ? "border-line-1 bg-hover my-1.5 flex items-center gap-3 rounded-[12px] border border-dashed px-3.5 py-3"
          : "border-line-1 bg-surface my-1.5 flex items-center gap-3 rounded-[12px] border px-3.5 py-3"
      }
    >
      <span
        className={
          isExcluded
            ? "bg-surface text-ink-3 grid size-9 shrink-0 place-items-center rounded-[10px]"
            : "bg-warn-soft text-warn grid size-9 shrink-0 place-items-center rounded-[10px]"
        }
      >
        <MediaIcon kind={kind} excluded={isExcluded} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-tau-body text-ink-1 truncate font-medium" title={label}>
          {label}
        </div>
        <div className="text-tau-meta text-ink-2 mt-0.5 truncate">
          {[sizeText, statusText].filter(Boolean).join(" · ")}
        </div>
        {isExcluded && (
          <div className="text-tau-meta text-ink-3 mt-0.5">
            {syncTranslator.t("placeholder.uploadExcludedHint")}
          </div>
        )}
        {error && <div className="text-tau-meta text-danger mt-0.5">{error}</div>}
      </div>
      {!isExcluded && info.canDownload && (
        <Button
          variant="secondary"
          size="sm"
          icon={Download}
          loading={downloading}
          onClick={e => {
            e.stopPropagation();
            onDownload();
          }}
        >
          {sizeText
            ? `${syncTranslator.t("action.downloadSingle")} (${sizeText})`
            : syncTranslator.t("action.downloadSingle")}
        </Button>
      )}
    </div>
  );
}
