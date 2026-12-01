import { useVideoSelectorI18n } from "@/services/video-selector.i18n";
import { VideoSelectionFailure } from "@/services/video-selector-error";
import { useEffect, useState } from "react";
import { MonitorPlay } from "lucide-react";
import { Button, Dialog, DialogBody, Select } from "@tau/ui";
import {
  ResourceSelectError,
  ResourceSelectField,
  ResourceSelectInput,
  ResourceSelectPreview,
} from "@/components/ResourceSelectDialog";
import { useOnlineVideoResolver, type OnlineVideoSelection } from "@/hooks/useOnlineVideoResolver";
import {
  useOnlineVideoBatch,
  useOnlineVideoList,
  useVideoBatchHeader,
  type OnlineVideoBatchTarget,
} from "@/hooks/useOnlineVideoBatch";
import { useVideoProviderName } from "@/hooks/useVideoProviders";
import { VideoBatchDialogContent, VideoBatchDialogFooter, VideoListHint } from "./VideoListRows";

export type { OnlineVideoSelection } from "@/hooks/useOnlineVideoResolver";
export type { OnlineVideoBatchTarget } from "@/hooks/useOnlineVideoBatch";

interface OnlineVideoSelectModalProps {
  /** 视频插件 ID，弹窗只用该插件解析 */
  providerId: string;
  open: boolean;
  onCancel: () => void;
  onConfirm: (result: OnlineVideoSelection) => void;
  /** 传入时支持从合集 / 分 P 中勾选多个一次添加；不传只添加单个 */
  batch?: OnlineVideoBatchTarget;
  initialUrl?: string;
}

/** 添加某个视频插件的视频：粘贴链接由该插件解析，解析后选择清晰度，或从所属列表勾选多个。 */
export default function OnlineVideoSelectModal({
  providerId,
  open,
  onCancel,
  onConfirm,
  batch,
  initialUrl = "",
}: OnlineVideoSelectModalProps) {
  const { t } = useVideoSelectorI18n();
  const [url, setUrl] = useState(initialUrl);
  const resolver = useOnlineVideoResolver(providerId);
  const name = String(useVideoProviderName(providerId));
  const runner = useOnlineVideoBatch(providerId, name, batch);
  const { analyzing, error, resolved, variant, reset } = resolver;
  const list = batch ? resolved?.list : undefined;
  const picker = useOnlineVideoList(list);
  const batchHeader = useVideoBatchHeader(list, name, runner.rows, runner.running);

  const { reset: resetBatch } = runner;
  const { reset: resetPicker } = picker;
  const { setError } = resolver;
  const batchEnabled = !!batch;

  const resetAll = () => {
    reset();
    resetBatch();
    resetPicker();
  };

  useEffect(() => {
    if (!open) return;
    setUrl(initialUrl);
    reset();
    resetBatch();
    resetPicker();
  }, [open, initialUrl, providerId, reset, resetBatch, resetPicker]);

  // 不支持批量的入口遇到纯列表链接时给出提示
  useEffect(() => {
    if (batchEnabled || !resolved?.list || resolved.list.current !== undefined) return;
    reset();
    setError(new VideoSelectionFailure("listOnly"));
  }, [resolved, batchEnabled, reset, setError]);

  const analyze = () => {
    if (!url.trim()) {
      resolver.setError(new VideoSelectionFailure("empty"));
      return;
    }
    void resolver.analyze(url);
  };

  const confirm = () => {
    const selection = resolver.selection();
    if (selection) onConfirm(selection);
  };

  const progress = !!list && runner.rows.size > 0;
  const close = () => {
    if (runner.running) return;
    if (progress) runner.finish();
    else onCancel();
  };

  if (list && (picker.picking || progress)) {
    return (
      <Dialog
        open={open}
        onOpenChange={next => !next && close()}
        title={batchHeader.title}
        subtitle={batchHeader.subtitle}
        icon={<MonitorPlay className="size-4" strokeWidth={1.75} />}
        size="lg"
        locked={runner.running}
        footer={
          <VideoBatchDialogFooter
            rows={runner.rows}
            running={runner.running}
            selectedCount={picker.selected.size}
            onBack={() => (list.current === undefined ? resetAll() : picker.setPicking(false))}
            onAdd={() => void runner.run(list, picker.selectedIndexes)}
            onStop={runner.stop}
            onFinish={runner.finish}
            onRetryFailed={indexes => void runner.run(list, indexes)}
          />
        }
      >
        <DialogBody>
          <VideoBatchDialogContent
            list={list}
            rows={runner.rows}
            selected={picker.selected}
            allSelected={picker.allSelected}
            onToggle={picker.toggle}
            onToggleAll={picker.toggleAll}
          />
        </DialogBody>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onCancel()}
      title={t("title", { provider: name })}
      subtitle={resolved ? undefined : t("hint")}
      icon={<MonitorPlay className="size-4" strokeWidth={1.75} />}
      locked={analyzing}
      footer={
        resolved ? (
          <>
            <Button variant="secondary" size="sm" onClick={resetAll}>
              {t("back")}
            </Button>
            <Button variant="primary" size="sm" onClick={confirm}>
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
            <>
              <ResourceSelectPreview cover={resolved.cover} title={resolved.title} meta={name} />
              {resolved.variants.length > 1 && (
                <ResourceSelectField label={t("quality")}>
                  <Select
                    aria-label={t("quality")}
                    value={variant}
                    onValueChange={value => resolver.setVariant(value)}
                    options={resolved.variants.map((item, index) => ({
                      value: index,
                      label: item.hint ? `${item.label} · ${item.hint}` : item.label,
                    }))}
                  />
                </ResourceSelectField>
              )}
              {list && (
                <VideoListHint
                  text={t("partOf", {
                    label: list.label,
                    title: list.title,
                    count: list.items.length,
                  })}
                  action={t("pickMany")}
                  onPick={() => picker.setPicking(true)}
                />
              )}
            </>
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
