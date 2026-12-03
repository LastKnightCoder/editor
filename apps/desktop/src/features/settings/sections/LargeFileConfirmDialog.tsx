import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, File as FileIcon, Image as ImageIcon } from "lucide-react";
import { Button, Checkbox, Dialog, DialogBody, ROW_DIVIDER } from "@tau/ui";
import clsx from "clsx";
import type { LargeFileCandidate } from "@tau/shared/sync-large-files";
import { formatSyncFileSize } from "../sync/format";
import { syncDisplayContext, syncTranslator, useSyncI18n } from "../sync/i18n";

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;

export interface LargeFileDecision {
  approvedNames: string[];
  skippedUploadNames: string[];
  skippedDownloadItems: Array<{ fileName: string; fileSize: number }>;
  rememberSkipped: boolean;
}

export function LargeFileConfirmDialog({
  open,
  thresholdMB,
  files,
  normalCount,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  thresholdMB: number;
  files: LargeFileCandidate[];
  normalCount: number;
  onCancel: () => void;
  onConfirm: (decision: LargeFileDecision) => void;
}) {
  useSyncI18n();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [rememberSkipped, setRememberSkipped] = useState(true);

  const selectedFiles = useMemo(
    () => files.filter(item => selected.has(item.name)),
    [files, selected]
  );
  const selectedBytes = useMemo(
    () => selectedFiles.reduce((sum, item) => sum + item.size, 0),
    [selectedFiles]
  );
  const locale = syncDisplayContext().locale;

  const toggle = (name: string, checked: boolean) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (checked) next.add(name);
      else next.delete(name);
      return next;
    });
  };

  const handleSubmit = () => {
    const approvedNames = selectedFiles.map(item => item.name);
    const unchecked = files.filter(item => !selected.has(item.name));
    const skippedUploadNames = unchecked
      .filter(item => item.direction === "upload")
      .map(item => item.name);
    const skippedDownloadItems = unchecked
      .filter(item => item.direction === "download")
      .map(item => ({ fileName: item.name, fileSize: item.size }));
    onConfirm({
      approvedNames,
      skippedUploadNames,
      skippedDownloadItems,
      rememberSkipped,
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={nextOpen => {
        if (!nextOpen) onCancel();
      }}
      onAfterClose={() => {
        setSelected(new Set());
        setRememberSkipped(true);
      }}
      title={syncTranslator.t("large.dialogTitle", { threshold: thresholdMB })}
      subtitle={syncTranslator.t("large.dialogSubtitle")}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onCancel}>
            {syncTranslator.t("action.cancel")}
          </Button>
          <Button variant="primary" size="sm" onClick={handleSubmit}>
            {selectedFiles.length === 0
              ? syncTranslator.t("large.confirmSkipAll")
              : syncTranslator.t("large.confirmWithSelected", {
                  amount: selectedFiles.length,
                  size: formatSyncFileSize(selectedBytes, locale),
                })}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="bg-hover text-tau-meta text-ink-2 mb-3 flex items-center gap-2 rounded-lg px-3 py-2">
          <span className="bg-ok size-1.5 shrink-0 rounded-full" />
          <span>{syncTranslator.t("large.normalHint", { count: normalCount })}</span>
        </div>

        <div className="border-line-1 max-h-[260px] overflow-y-auto rounded-xl border">
          {files.map(item => {
            const checked = selected.has(item.name);
            const Icon = IMAGE_EXT_RE.test(item.name) ? ImageIcon : FileIcon;
            return (
              <label
                key={`${item.direction}:${item.name}`}
                className={clsx(
                  "flex cursor-pointer items-center gap-3 px-3 py-2.5",
                  checked && "bg-selected",
                  ROW_DIVIDER
                )}
              >
                <Checkbox checked={checked} onChange={e => toggle(item.name, e.target.checked)} />
                <span className="bg-hover text-ink-2 rounded-tau-sm grid size-7 shrink-0 place-items-center">
                  <Icon size={14} strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-tau-mono text-ink-1 truncate text-[12px]" title={item.name}>
                    {item.name}
                  </div>
                  <div className="text-tau-meta text-ink-2 flex items-center gap-1">
                    {item.direction === "upload" ? (
                      <ArrowUp size={12} strokeWidth={1.75} />
                    ) : (
                      <ArrowDown size={12} strokeWidth={1.75} />
                    )}
                    <span>
                      {item.direction === "upload"
                        ? syncTranslator.t("large.directionUpload")
                        : syncTranslator.t("large.directionDownload")}
                    </span>
                  </div>
                </div>
                <span className="text-tau-meta text-warn shrink-0 font-semibold tabular-nums">
                  {formatSyncFileSize(item.size, locale)}
                </span>
              </label>
            );
          })}
        </div>

        <label className="text-tau-meta text-ink-2 mt-3 flex cursor-pointer items-center gap-2 select-none">
          <Checkbox
            checked={rememberSkipped}
            onChange={e => setRememberSkipped(e.target.checked)}
          />
          <span>{syncTranslator.t("large.remember")}</span>
        </label>
      </DialogBody>
    </Dialog>
  );
}
