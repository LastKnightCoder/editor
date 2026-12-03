import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, File as FileIcon, Image as ImageIcon } from "lucide-react";
import type { LargeFileCandidate } from "../../../types";
import { BottomSheet } from "../../../components/BottomSheet";
import { ActionButton } from "../storage/fields";
import { formatSyncFileSize } from "./format";
import { syncDisplayContext, syncTranslator, useSyncI18n } from "./i18n";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic)$/i;

export interface MobileLargeFileDecision {
  approvedNames: string[];
  skippedUploadNames: string[];
  skippedDownloadItems: Array<{ fileName: string; fileSize: number }>;
  rememberSkipped: boolean;
}

export function LargeFileConfirmSheet(props: {
  open: boolean;
  thresholdMB: number;
  files: LargeFileCandidate[];
  onCancel: () => void;
  onConfirm: (decision: MobileLargeFileDecision) => void;
}) {
  useSyncI18n();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [rememberSkipped, setRememberSkipped] = useState(true);

  useEffect(() => {
    if (props.open) {
      setSelected(new Set());
      setRememberSkipped(true);
    }
  }, [props.open, props.files]);

  const selectedFiles = useMemo(
    () => props.files.filter(item => selected.has(item.name)),
    [props.files, selected]
  );
  const selectedBytes = useMemo(
    () => selectedFiles.reduce((sum, item) => sum + item.size, 0),
    [selectedFiles]
  );
  const locale = syncDisplayContext().locale;

  const toggle = (name: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleSubmit = () => {
    const approvedNames = selectedFiles.map(item => item.name);
    const unchecked = props.files.filter(item => !selected.has(item.name));
    props.onConfirm({
      approvedNames,
      skippedUploadNames: unchecked
        .filter(item => item.direction === "upload")
        .map(item => item.name),
      skippedDownloadItems: unchecked
        .filter(item => item.direction === "download")
        .map(item => ({ fileName: item.name, fileSize: item.size })),
      rememberSkipped,
    });
  };

  return (
    <BottomSheet
      open={props.open}
      title={syncTranslator.t("large.sheetTitle", { threshold: props.thresholdMB })}
      onClose={props.onCancel}
    >
      <div className="space-y-3 px-4 pb-5">
        <p className="text-ink-2 text-tau-sm leading-relaxed">
          {syncTranslator.t("large.sheetHint")}
        </p>

        <div className="border-line-1 max-h-[260px] divide-y divide-[var(--tau-line-2)] overflow-y-auto rounded-2xl border">
          {props.files.map(item => {
            const checked = selected.has(item.name);
            const Icon = IMAGE_EXT_RE.test(item.name) ? ImageIcon : FileIcon;
            return (
              <button
                key={`${item.direction}:${item.name}`}
                type="button"
                onClick={() => toggle(item.name)}
                className={`flex w-full items-center gap-3 px-3.5 py-3 text-left ${
                  checked ? "bg-selected" : "bg-surface"
                }`}
              >
                <span
                  className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border ${
                    checked ? "bg-accent border-accent text-ink-inverse" : "border-ink-3 bg-surface"
                  }`}
                >
                  {checked && <Check size={13} strokeWidth={2.5} aria-hidden="true" />}
                </span>
                <span className="bg-page text-ink-2 grid h-8 w-8 shrink-0 place-items-center rounded-lg">
                  <Icon size={15} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="text-ink-1 text-tau-body block truncate font-medium">
                    {item.name}
                  </span>
                  <span className="text-ink-3 text-tau-sm flex items-center gap-1">
                    {item.direction === "upload" ? (
                      <ArrowUp size={12} aria-hidden="true" />
                    ) : (
                      <ArrowDown size={12} aria-hidden="true" />
                    )}
                    <span>
                      {item.direction === "upload"
                        ? syncTranslator.t("large.directionUpload")
                        : syncTranslator.t("large.directionDownload")}
                    </span>
                  </span>
                </span>
                <span className="text-warn text-tau-sm shrink-0 font-semibold tabular-nums">
                  {formatSyncFileSize(item.size, locale)}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setRememberSkipped(prev => !prev)}
          className="text-ink-2 text-tau-sm flex w-full items-center gap-2.5 py-1 text-left"
        >
          <span
            className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${
              rememberSkipped
                ? "bg-accent border-accent text-ink-inverse"
                : "border-ink-3 bg-surface"
            }`}
          >
            {rememberSkipped && <Check size={11} strokeWidth={2.5} aria-hidden="true" />}
          </span>
          <span>{syncTranslator.t("large.remember")}</span>
        </button>

        <div className="space-y-2 pt-1">
          <ActionButton
            label={
              selectedFiles.length === 0
                ? syncTranslator.t("large.confirmSkipAll")
                : syncTranslator.t("large.confirmWithSelected", {
                    amount: selectedFiles.length,
                    size: formatSyncFileSize(selectedBytes, locale),
                  })
            }
            emphasis
            busy={false}
            disabled={false}
            onClick={handleSubmit}
          />
          <ActionButton
            label={syncTranslator.t("action.cancel")}
            emphasis={false}
            busy={false}
            disabled={false}
            onClick={props.onCancel}
          />
        </div>
      </div>
    </BottomSheet>
  );
}
