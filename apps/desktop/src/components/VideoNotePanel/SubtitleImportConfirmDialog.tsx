import { Button, Dialog, DialogBody } from "@tau/ui";
import { formatTime } from "@/components/MediaTranscript/useTranscriptSync";
import { useVideoTranscriptionI18n } from "./video-transcription.i18n";
import type { PendingSubtitleImport } from "./useVideoNoteTranscription";

interface SubtitleImportConfirmDialogProps {
  request: PendingSubtitleImport | null;
  onConfirm: () => void;
  onCancel: () => void;
  saving?: boolean;
}

export function SubtitleImportConfirmDialog({
  request,
  onConfirm,
  onCancel,
  saving = false,
}: SubtitleImportConfirmDialogProps) {
  const { t, locale } = useVideoTranscriptionI18n();
  if (!request) return null;

  const isInterrupt = request.mode === "interrupt";
  const nextCount = request.parsed.segments.length.toLocaleString(locale, { useGrouping: false });
  const currentCount = request.existingCount.toLocaleString(locale, { useGrouping: false });
  const preview = request.parsed.segments.slice(0, 2);

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !saving) onCancel();
      }}
      title={t(isInterrupt ? "subtitle.interruptTitle" : "subtitle.replaceTitle")}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onCancel}>
            {t("subtitle.cancel")}
          </Button>
          <Button variant="primary" disabled={saving} onClick={onConfirm}>
            {t(isInterrupt ? "subtitle.confirmInterrupt" : "subtitle.confirmReplace")}
          </Button>
        </>
      }
    >
      <DialogBody className="flex flex-col gap-3">
        <p className="text-tau-meta text-ink-2 leading-relaxed">
          {isInterrupt
            ? t("subtitle.interruptDescription", { next: nextCount })
            : t("subtitle.replaceDescription", { current: currentCount, next: nextCount })}
        </p>

        <div className="border-line-1 rounded-tau-sm overflow-hidden border">
          <div className="bg-page border-line-2 text-tau-sm text-ink-3 flex items-center justify-between gap-2 border-b px-3 py-1.5">
            <span className="text-ink-1 min-w-0 truncate font-medium" title={request.fileName}>
              {request.fileName}
            </span>
            <span className="shrink-0 uppercase">{request.parsed.format}</span>
          </div>
          <div className="bg-surface flex flex-col gap-1 px-2 py-2">
            <div className="text-tau-micro text-ink-3 px-1.5">{t("subtitle.previewTitle")}</div>
            {preview.map((segment, index) => (
              <div
                key={`${segment.start}-${index}`}
                className="grid grid-cols-[52px_1fr] gap-2 rounded-[6px] px-1.5 py-1"
              >
                <span className="text-tau-sm text-ink-3 pt-px font-mono tabular-nums">
                  {formatTime(segment.start)}
                </span>
                <span className="text-tau-sm text-ink-1 line-clamp-2 break-words">
                  {segment.text.replace(/\n/g, " / ")}
                </span>
              </div>
            ))}
          </div>
        </div>
      </DialogBody>
    </Dialog>
  );
}
