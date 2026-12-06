import { useEffect, useState } from "react";
import { Button, Dialog, DialogBody, toast } from "@tau/ui";
import { useTranscriptionFailureStore } from "@/app/transcriptionFailureStore";
import { useVideoTranscriptionI18n } from "@/components/VideoNotePanel/video-transcription.i18n";
import { isCurrentDatabase } from "@/services/notifications/aiNotify";

export function TranscriptionFailureDialog() {
  const { t } = useVideoTranscriptionI18n();
  const failure = useTranscriptionFailureStore(state => state.failure);
  const close = useTranscriptionFailureStore(state => state.close);
  const [copied, setCopied] = useState(false);
  useEffect(() => close, [close]);
  useEffect(() => setCopied(false), [failure]);
  if (!failure || !isCurrentDatabase(failure.databaseName)) return null;
  const { message, diagnostics } = failure;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(
        [message, diagnostics && JSON.stringify(diagnostics, null, 2)].filter(Boolean).join("\n\n")
      );
      setCopied(true);
    } catch {
      toast.error(t("details.copyFailed"));
    }
  };
  const fields = diagnostics
    ? [
        [t("details.stage"), t(`details.stage.${diagnostics.stage}`)],
        [t("details.engine"), diagnostics.engine === "qwen" ? "Qwen" : "Whisper"],
        [t("details.model"), diagnostics.model],
        [t("details.device"), diagnostics.device],
        [t("details.program"), diagnostics.program],
        [
          t("details.exitCode"),
          diagnostics.processErrorCode ?? String(diagnostics.exitCode ?? diagnostics.signal),
        ],
        [t("details.time"), new Date(diagnostics.timestamp).toLocaleString()],
        [t("details.id"), diagnostics.id],
      ]
    : [];
  return (
    <Dialog
      open
      title={t("details.title")}
      width={600}
      onOpenChange={open => !open && close()}
      footer={
        <>
          <Button onClick={() => void copy()}>
            {t(copied ? "details.copied" : "details.copy")}
          </Button>
          <Button variant="primary" onClick={close}>
            {t("details.close")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <p className="text-tau-body text-ink-1 break-words select-text">{message}</p>
        {diagnostics && (
          <dl className="text-tau-sm mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 select-text">
            {fields
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-ink-3">{label}</dt>
                  <dd className="text-ink-1 min-w-0 break-all">{value}</dd>
                </div>
              ))}
          </dl>
        )}
        <p className="text-tau-sm text-ink-2 mt-4">{t("details.summary")}</p>
        {diagnostics?.summary.length ? (
          <pre className="bg-hover text-tau-sm text-ink-1 rounded-tau-sm font-tau-mono mt-2 max-h-56 overflow-auto p-3 break-words whitespace-pre-wrap select-text">
            {diagnostics.summary.join("\n")}
          </pre>
        ) : (
          <p className="text-tau-sm text-ink-3 mt-2">{t("details.noSummary")}</p>
        )}
      </DialogBody>
    </Dialog>
  );
}
