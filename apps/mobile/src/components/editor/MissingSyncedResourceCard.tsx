import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioLines, CloudOff, Download, FileText, Film, Image as ImageIcon } from "lucide-react";
import { extractManagedResourceFileName } from "@tau/shared/sync-large-files";
import type { MissingResourceInfo } from "../../types";
import * as tauri from "../../services/tauri";
import { formatSyncFileSize } from "../../features/settings/sync/format";
import { syncDisplayContext, syncTranslator, useSyncI18n } from "../../features/settings/sync/i18n";
import { invalidateLocalMediaCache } from "./localMedia";

export type MobileMissingMediaKind = "image" | "video" | "audio" | "file";

function isSyncPlaceholderReason(info: MissingResourceInfo | null): info is MissingResourceInfo {
  return (
    info !== null &&
    (info.reason === "upload-excluded" ||
      info.reason === "download-skipped" ||
      info.reason === "not-downloaded")
  );
}

export function useMobileMissingSyncedResource(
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
      const next = await tauri.resourceSyncInspectFile(fileName);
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
    setDownloading(true);
    setError(null);
    try {
      const result = await tauri.resourceSyncDownloadFile(fileName);
      if (activeScope.current !== scope) return;
      if (!result.ok) {
        setError(result.message || syncTranslator.t("error.sync"));
        return;
      }
      invalidateLocalMediaCache(fileName);
      setInfo(null);
      onDownloaded.current?.();
    } catch (err) {
      if (activeScope.current !== scope) return;
      setError(err instanceof Error ? err.message : syncTranslator.t("error.sync"));
    } finally {
      if (activeScope.current === scope) setDownloading(false);
    }
  }, [fileName, downloading, scope]);

  return { fileName, info, downloading, error, inspect, download };
}

function MediaIcon({ kind, excluded }: { kind: MobileMissingMediaKind; excluded: boolean }) {
  if (excluded) return <CloudOff size={16} strokeWidth={1.8} aria-hidden="true" />;
  switch (kind) {
    case "image":
      return <ImageIcon size={16} strokeWidth={1.8} aria-hidden="true" />;
    case "video":
      return <Film size={16} strokeWidth={1.8} aria-hidden="true" />;
    case "audio":
      return <AudioLines size={16} strokeWidth={1.8} aria-hidden="true" />;
    default:
      return <FileText size={16} strokeWidth={1.8} aria-hidden="true" />;
  }
}

export function MobileMissingSyncedResourceCard(props: {
  info: MissingResourceInfo;
  kind: MobileMissingMediaKind;
  displayName?: string;
  downloading: boolean;
  error: string | null;
  onDownload: () => void;
}) {
  useSyncI18n();
  const locale = syncDisplayContext().locale;
  const isExcluded = props.info.reason === "upload-excluded";
  const label = props.displayName?.trim() || props.info.fileName;
  const sizeText =
    typeof props.info.fileSize === "number" && props.info.fileSize > 0
      ? formatSyncFileSize(props.info.fileSize, locale)
      : null;

  const statusText = isExcluded
    ? syncTranslator.t("placeholder.uploadExcluded")
    : props.info.reason === "download-skipped"
      ? syncTranslator.t("placeholder.downloadSkipped")
      : syncTranslator.t("placeholder.notDownloaded");

  return (
    <div
      contentEditable={false}
      className={
        isExcluded
          ? "border-line-1 bg-hover my-2 rounded-2xl border border-dashed p-3.5"
          : "border-line-1 bg-surface my-2 space-y-2.5 rounded-2xl border p-3.5"
      }
    >
      <div className="flex items-start gap-3">
        <span
          className={
            isExcluded
              ? "bg-surface text-ink-3 grid h-9 w-9 shrink-0 place-items-center rounded-xl"
              : "bg-warn-soft text-warn grid h-9 w-9 shrink-0 place-items-center rounded-xl"
          }
        >
          <MediaIcon kind={props.kind} excluded={isExcluded} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-ink-1 text-tau-body truncate font-medium">{label}</div>
          <div className="text-ink-2 text-tau-sm mt-0.5 leading-snug">
            {[sizeText, statusText].filter(Boolean).join(" · ")}
          </div>
          {isExcluded && (
            <div className="text-ink-3 text-tau-sm mt-1 leading-relaxed">
              {syncTranslator.t("placeholder.uploadExcludedHint")}
            </div>
          )}
          {props.error && <div className="text-danger text-tau-sm mt-1">{props.error}</div>}
        </div>
      </div>
      {!isExcluded && props.info.canDownload && (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={props.downloading}
            onClick={e => {
              e.stopPropagation();
              props.onDownload();
            }}
            className="bg-page text-accent-text text-tau-sm inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 font-semibold disabled:opacity-50"
          >
            <Download size={13} strokeWidth={2} aria-hidden="true" />
            <span>
              {props.downloading
                ? syncTranslator.t("status.syncing")
                : sizeText
                  ? `${syncTranslator.t("action.downloadSingle")} (${sizeText})`
                  : syncTranslator.t("action.downloadSingle")}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
