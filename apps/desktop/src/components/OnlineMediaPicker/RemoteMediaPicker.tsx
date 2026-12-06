import { useEffect, useRef, useState } from "react";
import { Dialog, DialogBody, Button, EmptyNote } from "@tau/ui";
import { callPluginVideo } from "@/commands/plugin-video";
import { callPluginAudio } from "@/commands/plugin-audio";
import { showAndFocusWindow } from "@/commands/window";
import { validateVideoPickerSelection } from "@/app/plugins/video-registry";
import { validateAudioPickerSelection } from "@/app/plugins/audio-registry";
import { useVideoSelectorI18n } from "@/services/video-selector.i18n";
import type { OnlineVideoPickerResult } from "@/components/OnlineVideoSelectModal";

export function RemoteMediaPicker({
  kind,
  providerId,
  providerName,
  open = true,
  multiple = true,
  initialUrl,
  onConfirm,
  onCancel,
}: {
  kind: "video" | "audio";
  providerId: string;
  providerName: string;
  open?: boolean;
  multiple?: boolean;
  initialUrl?: string;
  onConfirm(result: OnlineVideoPickerResult): void | Promise<void>;
  onCancel(): void;
}) {
  const { t } = useVideoSelectorI18n();
  const callbacks = useRef({ onConfirm, onCancel });
  callbacks.current = { onConfirm, onCancel };
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailure(null);
    const run = async () => {
      await showAndFocusWindow();
      controller.signal.throwIfAborted();
      const call = kind === "video" ? callPluginVideo : callPluginAudio;
      const validate =
        kind === "video" ? validateVideoPickerSelection : validateAudioPickerSelection;
      const confirmed = await call(
        { kind: "picker", pluginId: providerId, multiple, initialUrl },
        controller.signal,
        async value => {
          const selection = validate(value, multiple);
          await callbacks.current.onConfirm({ ...selection, providerId, providerName });
        }
      );
      if (!confirmed && !controller.signal.aborted) callbacks.current.onCancel();
    };
    void run().catch(cause => {
      if (!controller.signal.aborted) setFailure({ cause });
    });
    return () => controller.abort();
  }, [kind, providerId, providerName, multiple, initialUrl, open]);
  if (!open || !failure) return null;
  const error = failure.cause;
  return (
    <Dialog
      open
      title={providerName}
      onOpenChange={next => !next && onCancel()}
      footer={<Button onClick={onCancel}>{t("close")}</Button>}
    >
      <DialogBody>
        <EmptyNote>
          {t("pickerFailed", { message: error instanceof Error ? error.message : String(error) })}
        </EmptyNote>
      </DialogBody>
    </Dialog>
  );
}
