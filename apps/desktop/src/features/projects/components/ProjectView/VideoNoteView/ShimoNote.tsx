import { useRef, useState, type RefObject } from "react";
import { RotateCw, WifiOff } from "lucide-react";
import { Button, Dialog, DialogBody, Input } from "@tau/ui";
import EmbeddedWebView, {
  type EmbeddedWebViewFailure,
  type EmbeddedWebViewHandle,
} from "@/components/EmbeddedWebView";
import { normalizeShimoUrl } from "./shimoBinding";
import { useProjectVideoI18n } from "./i18n";

export interface ShimoBindingTarget {
  itemId: number;
  url: string | null;
}

export const ShimoNoteBody = ({
  url,
  webviewRef,
  onUnavailable,
}: {
  url: string;
  webviewRef?: RefObject<EmbeddedWebViewHandle | null>;
  onUnavailable?: () => void;
}) => {
  const { t } = useProjectVideoI18n();
  const localWebview = useRef<EmbeddedWebViewHandle>(null);
  const webview = webviewRef ?? localWebview;
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<EmbeddedWebViewFailure | null>(null);

  return (
    <div className="border-line-1 relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden rounded-md border">
      {loading && !failure && (
        <div className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden" aria-hidden>
          <i className="bg-accent animate-progress-flow absolute inset-y-0 left-0 block w-1/3" />
        </div>
      )}
      <EmbeddedWebView
        ref={webview}
        initialSrc={url}
        onLoadingChange={loading => {
          setLoading(loading);
          if (loading) setFailure(null);
        }}
        onFailure={setFailure}
        className="h-full w-full"
      />
      {failure && (
        <div
          role="alert"
          className="bg-surface text-ink-2 absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center"
        >
          <WifiOff className="size-[18px]" />
          <span className="text-tau-body text-ink-1 font-medium">{t("shimo.loadFailed")}</span>
          <span className="text-tau-meta">{failure.message}</span>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              icon={RotateCw}
              onClick={() => {
                setFailure(null);
                void webview.current?.loadURL(url).catch(() => undefined);
              }}
            >
              {t("shimo.retry")}
            </Button>
            {onUnavailable && (
              <Button size="sm" variant="ghost" onClick={onUnavailable}>
                {t("shimo.backToNative")}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export function ShimoBindingDialog({
  target,
  onClose,
  onSave,
  onUnbind,
}: {
  target: ShimoBindingTarget;
  onClose: () => void;
  onSave: (itemId: number, url: string) => void;
  onUnbind: (itemId: number) => void;
}) {
  const { t } = useProjectVideoI18n();
  const [url, setUrl] = useState(target.url ?? "");
  const [error, setError] = useState<string | null>(null);
  const bound = target.url !== null;

  const save = () => {
    const normalized = normalizeShimoUrl(url);
    if (!normalized) {
      setError(t("shimo.invalidUrl"));
      return;
    }
    try {
      onSave(target.itemId, normalized);
      onClose();
    } catch {
      setError(t("shimo.saveFailed"));
    }
  };

  const unbind = () => {
    try {
      onUnbind(target.itemId);
      onClose();
    } catch {
      setError(t("shimo.saveFailed"));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
      title={t(bound ? "shimo.changeTitle" : "shimo.bindTitle")}
      subtitle={t("shimo.description")}
      footer={
        <>
          {bound && (
            <Button variant="ghost" className="mr-auto" onClick={unbind}>
              {t("shimo.unbind")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            {t("shimo.cancel")}
          </Button>
          <Button variant="primary" onClick={save}>
            {t("shimo.save")}
          </Button>
        </>
      }
    >
      <DialogBody className="flex flex-col gap-3">
        <Input
          data-autofocus
          aria-label={t("shimo.urlLabel")}
          placeholder="https://shimo.im/docs/..."
          value={url}
          onChange={event => {
            setUrl(event.target.value);
            setError(null);
          }}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              save();
            }
          }}
        />
        {error && (
          <p role="alert" className="text-danger text-tau-meta">
            {error}
          </p>
        )}
        <p className="text-ink-3 text-tau-sm">{t("shimo.limitations")}</p>
      </DialogBody>
    </Dialog>
  );
}
