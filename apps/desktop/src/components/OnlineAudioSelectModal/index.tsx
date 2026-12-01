import { useEffect, useState } from "react";
import { AudioLines } from "lucide-react";
import { Button, Dialog, DialogBody } from "@tau/ui";
import {
  ResourceSelectError,
  ResourceSelectField,
  ResourceSelectInput,
  ResourceSelectPreview,
} from "@/components/ResourceSelectDialog";
import { useAudioSourceI18n } from "@/services/audio-source.i18n";
import { useOnlineAudioResolver, type OnlineAudioSelection } from "@/hooks/useOnlineAudioResolver";
import { useAudioProviderName } from "@/hooks/useAudioProviders";

export type { OnlineAudioSelection } from "@/hooks/useOnlineAudioResolver";

interface OnlineAudioSelectModalProps {
  /** 音频插件 ID，弹窗只用该插件解析 */
  providerId: string;
  open: boolean;
  onCancel: () => void;
  onConfirm: (result: OnlineAudioSelection) => void;
}

/** 添加某个音频插件的音频：粘贴链接由该插件解析，预览后确认。 */
export default function OnlineAudioSelectModal({
  providerId,
  open,
  onCancel,
  onConfirm,
}: OnlineAudioSelectModalProps) {
  const { t } = useAudioSourceI18n();
  const [url, setUrl] = useState("");
  const resolver = useOnlineAudioResolver(providerId);
  const name = useAudioProviderName(providerId);
  const { analyzing, error, resolved, reset } = resolver;

  useEffect(() => {
    if (!open) return;
    setUrl("");
    reset();
  }, [open, providerId, reset]);

  const analyze = () => void resolver.analyze(url);

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onCancel()}
      title={t("title", { provider: String(name) })}
      subtitle={resolved ? undefined : t("hint")}
      icon={<AudioLines className="size-4" strokeWidth={1.75} />}
      locked={analyzing}
      footer={
        resolved ? (
          <>
            <Button variant="secondary" size="sm" onClick={reset}>
              {t("back")}
            </Button>
            <Button variant="primary" size="sm" onClick={() => onConfirm(resolved)}>
              {t("confirm")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" size="sm" disabled={analyzing} onClick={onCancel}>
              {t("cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={analyzing}
              loadingText={t("loading")}
              disabled={!url.trim()}
              onClick={analyze}
            >
              {t("analyze")}
            </Button>
          </>
        )
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-3.5">
          {resolved ? (
            <ResourceSelectPreview
              cover={resolved.cover}
              title={resolved.title}
              meta={resolved.author ?? String(name)}
            />
          ) : (
            <ResourceSelectField label={t("url")}>
              <ResourceSelectInput
                data-autofocus
                type="url"
                value={url}
                onChange={event => {
                  setUrl(event.target.value);
                  resolver.setError(null);
                }}
                placeholder="https://"
                disabled={analyzing}
                onKeyDown={event => event.key === "Enter" && !analyzing && analyze()}
              />
            </ResourceSelectField>
          )}
          {error && <ResourceSelectError text={error} />}
        </div>
      </DialogBody>
    </Dialog>
  );
}
