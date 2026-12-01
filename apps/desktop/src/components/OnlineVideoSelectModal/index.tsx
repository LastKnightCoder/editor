import { useVideoSelectorI18n } from "@/services/video-selector.i18n";
import { VideoSelectionFailure } from "@/services/video-selector-error";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { MonitorPlay } from "lucide-react";
import { Button, Checkbox, Dialog, DialogBody, Select } from "@tau/ui";
import {
  ResourceSelectError,
  ResourceSelectField,
  ResourceSelectInput,
  ResourceSelectPreview,
} from "@/components/ResourceSelectDialog";
import { useOnlineVideoResolver, type OnlineVideoSelection } from "@/hooks/useOnlineVideoResolver";
import { useOnlineVideoBatch, type OnlineVideoBatchTarget } from "@/hooks/useOnlineVideoBatch";
import { useVideoProviderName } from "@/hooks/useVideoProviders";
import { VideoListHint, VideoPickList, VideoProgressList } from "./VideoListRows";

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
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const anchor = useRef(0);

  const { reset: resetBatch } = runner;
  const { setError } = resolver;
  const batchEnabled = !!batch;

  const resetAll = () => {
    reset();
    resetBatch();
    setPicking(false);
  };

  useEffect(() => {
    if (!open) return;
    setUrl(initialUrl);
    reset();
    resetBatch();
    setPicking(false);
  }, [open, initialUrl, providerId, reset, resetBatch]);

  // 进入勾选：链接指向列表本身时直接勾选，否则默认只勾当前这一项
  useEffect(() => {
    if (!resolved?.list) return;
    const current = resolved.list.current;
    if (!batchEnabled) {
      if (current === undefined) {
        reset();
        setError(new VideoSelectionFailure("listOnly"));
      }
      return;
    }
    setSelected(new Set(current === undefined ? [] : [current]));
    anchor.current = current ?? 0;
    setPicking(current === undefined);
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

  const toggle = (index: number, event: Pick<MouseEvent, "shiftKey">) => {
    const previousAnchor = anchor.current;
    const shift = event.shiftKey;
    anchor.current = index;
    setSelected(prev => {
      const next = new Set(prev);
      if (shift) {
        const [from, to] = [Math.min(previousAnchor, index), Math.max(previousAnchor, index)];
        for (let i = from; i <= to; i++) next.add(i);
      } else if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const rows = runner.rows;
  const progress = !!list && rows.size > 0;
  const done = [...rows.values()].filter(row => row.status === "done").length;
  const failed = [...rows.entries()].filter(([, row]) => row.status === "failed");
  const close = () => {
    if (runner.running) return;
    if (progress) runner.finish();
    else onCancel();
  };

  if (list && (picking || progress)) {
    const all = selected.size === list.items.length;
    const listTitle = t("listTitle", { label: list.label, title: list.title });
    const title = !progress
      ? listTitle
      : !runner.running && failed.length
        ? t("addedWithFailures", { done, failed: failed.length })
        : t("adding", { done, total: rows.size });
    const indexes = [...selected].sort((a, b) => a - b);
    const footer = !progress ? (
      <>
        <span className="text-ink-3 text-tau-sm mr-auto">{t("defaultQuality")}</span>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => (list.current === undefined ? resetAll() : setPicking(false))}
        >
          {t("back")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={!selected.size}
          onClick={() => void runner.run(list, indexes)}
        >
          {t("addMany", { count: selected.size })}
        </Button>
      </>
    ) : runner.running ? (
      <Button variant="secondary" size="sm" onClick={runner.stop}>
        {t("stop")}
      </Button>
    ) : (
      <>
        <Button variant="secondary" size="sm" onClick={runner.finish}>
          {t("close")}
        </Button>
        {failed.length > 0 && (
          <Button
            variant="primary"
            size="sm"
            onClick={() =>
              void runner.run(
                list,
                failed.map(([index]) => index)
              )
            }
          >
            {t("retryFailed", { count: failed.length })}
          </Button>
        )}
      </>
    );
    return (
      <Dialog
        open={open}
        onOpenChange={next => !next && close()}
        title={title}
        subtitle={
          progress ? listTitle : t("listMeta", { provider: name, count: list.items.length })
        }
        icon={<MonitorPlay className="size-4" strokeWidth={1.75} />}
        size="lg"
        locked={runner.running}
        footer={footer}
      >
        <DialogBody>
          <div className="flex flex-col gap-3">
            {progress ? (
              <VideoProgressList items={list.items} rows={rows} />
            ) : (
              <>
                <div className="flex items-center justify-between px-1.5">
                  <Checkbox
                    label={t("selectAll")}
                    checked={all}
                    indeterminate={!all && selected.size > 0}
                    onChange={() =>
                      setSelected(all ? new Set() : new Set(list.items.map((_, index) => index)))
                    }
                  />
                  <span className="text-ink-3 text-tau-sm">
                    {t("selected", { count: selected.size })}
                  </span>
                </div>
                <VideoPickList
                  items={list.items}
                  selected={selected}
                  current={list.current}
                  currentLabel={t("current")}
                  onToggle={toggle}
                />
              </>
            )}
          </div>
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
                  onPick={() => setPicking(true)}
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
