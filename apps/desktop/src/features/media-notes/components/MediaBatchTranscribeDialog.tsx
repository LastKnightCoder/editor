/** 批量语音转写选项弹窗：自动跳过已转写项，使用自绘 Select 配置语言 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Dialog, DialogBody, Select, toast } from "@tau/ui";
import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import type { MediaNoteEntry } from "@/types/media-note";
import { useMediaTranscribeQueue } from "../transcribeQueue";
import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import { defaultTranscriptionSelection } from "@/utils/transcription";
import { missingAsrAssets, openAsrAssets } from "@/services/prerequisites";

export function MediaBatchTranscribeDialog({
  entries,
  open,
  onOpenChange,
  onStarted,
}: {
  entries: MediaNoteEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted?: () => void;
}) {
  const { t } = useMediaNoteI18n();
  const enqueue = useMediaTranscribeQueue(s => s.enqueue);
  const [language, setLanguage] = useState("auto");
  const [preparing, setPreparing] = useState(false);
  const { isCurrent, databaseName, connectionId } = useMediaNoteCommands();
  const generation = useRef(0);
  const invalidateRequest = useCallback(() => {
    generation.current++;
  }, []);
  useEffect(() => {
    invalidateRequest();
    return invalidateRequest;
  }, [open, databaseName, connectionId, invalidateRequest]);

  const pending = entries.filter(e => e.transcriptStatus !== "ready");
  const skipped = entries.length - pending.length;

  const handleStart = async () => {
    if (preparing || !isCurrent()) return;
    const request = generation.current;
    setPreparing(true);
    try {
      const selection = { ...defaultTranscriptionSelection(), optimize: false };
      const missing = await missingAsrAssets(selection);
      if (!isCurrent() || generation.current !== request) return;
      if (missing.length) {
        openAsrAssets(missing);
        return;
      }
      const added = enqueue(pending, { language, selection });
      if (added > 0) toast.success(t("library.transcribe.enqueued", { count: added }));
      onOpenChange(false);
      onStarted?.();
    } catch {
      if (isCurrent()) toast.error(t("library.transcribe.failed"));
    } finally {
      setPreparing(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("library.transcribe.dialogTitle")}
      width={420}
      locked={preparing}
      footer={
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={preparing}
            onClick={() => onOpenChange(false)}
          >
            {t("library.action.cancel")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={pending.length === 0}
            loading={preparing}
            onClick={() => void handleStart()}
          >
            {t("library.transcribe.start", { count: pending.length })}
          </Button>
        </div>
      }
    >
      <DialogBody className="space-y-3 text-xs">
        <div className="border-line-1 bg-info-soft text-ink-1 rounded-tau-md border px-3 py-2 leading-relaxed">
          {skipped > 0
            ? t("library.transcribe.summarySkip", { count: pending.length, skipped })
            : t("library.transcribe.summary", { count: pending.length })}
        </div>

        <div className="space-y-1">
          <span className="text-ink-2 block font-medium">{t("library.transcribe.model")}</span>
          <div className="border-line-1 bg-surface text-ink-2 rounded-tau-sm border px-3 py-2">
            {t("library.transcribe.modelLocal")}
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-ink-2 block font-medium">{t("library.transcribe.language")}</span>
          <Select<string>
            size="sm"
            aria-label={t("library.transcribe.language")}
            value={language}
            options={[
              { value: "auto", label: t("library.transcribe.langAuto") },
              { value: "zh", label: "中文" },
              { value: "en", label: "English" },
              { value: "ja", label: "日本語" },
            ]}
            onValueChange={setLanguage}
          />
        </div>
      </DialogBody>
    </Dialog>
  );
}
