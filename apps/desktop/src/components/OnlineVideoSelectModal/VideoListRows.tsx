import type { MouseEvent } from "react";
import type { VideoList, VideoListItem } from "@tau/plugins";
import { Check, CircleAlert, ListVideo } from "lucide-react";
import { Button, Checkbox, Spinner, cn } from "@tau/ui";
import LocalImage from "@/components/LocalImage";
import type { OnlineVideoBatchRow } from "@/hooks/useOnlineVideoBatch";
import { useVideoSelectorI18n } from "@/services/video-selector.i18n";

const formatDuration = (seconds?: number) => {
  if (!seconds) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${String(m).padStart(2, "0")}:${s}`;
};

function Thumb({ item }: { item: VideoListItem }) {
  return item.cover ? (
    <LocalImage
      url={item.cover}
      alt={item.title}
      className="h-9 w-16 shrink-0 rounded-[4px] object-cover"
    />
  ) : (
    <span className="bg-hover h-9 w-16 shrink-0 rounded-[4px]" />
  );
}

const Duration = ({ item }: { item: VideoListItem }) => (
  <span className="text-ink-3 text-tau-sm w-12 shrink-0 text-right tabular-nums">
    {formatDuration(item.duration)}
  </span>
);

/** 单个视频确认页下方的一行：视频属于某个列表时给出进入勾选的入口。 */
export function VideoListHint({
  text,
  action,
  onPick,
}: {
  text: string;
  action: string;
  onPick: () => void;
}) {
  return (
    <div className="border-line-1 flex items-center gap-2.5 rounded-[9px] border py-1.5 pr-1.5 pl-3">
      <ListVideo className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
      <span className="text-ink-2 text-tau-meta min-w-0 flex-1 truncate">{text}</span>
      <Button variant="ghost" size="sm" onClick={onPick}>
        {action}
      </Button>
    </div>
  );
}

/** 勾选列表：点行切换，按住 Shift 连选到上次点击的行。 */
export function VideoPickList({
  items,
  selected,
  current,
  currentLabel,
  onToggle,
}: {
  items: readonly VideoListItem[];
  selected: ReadonlySet<number>;
  current?: number;
  currentLabel: string;
  onToggle: (index: number, event: Pick<MouseEvent, "shiftKey">) => void;
}) {
  return (
    <div className="border-line-1 max-h-[360px] overflow-auto rounded-[10px] border p-1">
      {items.map((item, index) => {
        const on = selected.has(index);
        return (
          <div
            key={index}
            role="checkbox"
            aria-checked={on}
            tabIndex={0}
            onMouseDown={event => event.shiftKey && event.preventDefault()}
            onClick={event => onToggle(index, event)}
            onKeyDown={event => {
              if (event.key !== " " && event.key !== "Enter") return;
              event.preventDefault();
              if (!event.repeat) onToggle(index, event);
            }}
            className={cn(
              "focus-visible:ring-accent flex cursor-default items-center gap-2.5 rounded-[7px] px-2 py-1.5 select-none focus-visible:ring-2 focus-visible:outline-none",
              on ? "bg-selected" : "hover:bg-hover"
            )}
          >
            <span className="pointer-events-none">
              <Checkbox checked={on} readOnly tabIndex={-1} aria-hidden />
            </span>
            <span className="text-ink-3 w-6 shrink-0 text-right text-[11.5px] tabular-nums">
              {index + 1}
            </span>
            <Thumb item={item} />
            <span className="text-ink-1 text-tau-body min-w-0 flex-1 truncate" title={item.title}>
              {item.title}
            </span>
            {index === current && (
              <span className="border-accent/25 text-accent-text shrink-0 rounded-full border px-1.5 text-[11px]">
                {currentLabel}
              </span>
            )}
            <Duration item={item} />
          </div>
        );
      })}
    </div>
  );
}

function StatusIcon({ status }: { status: OnlineVideoBatchRow["status"] }) {
  if (status === "done") return <Check className="text-ok size-[15px]" strokeWidth={2} />;
  if (status === "failed")
    return <CircleAlert className="text-danger size-[15px]" strokeWidth={1.75} />;
  if (status === "resolving") return <Spinner className="size-3.5" />;
  return <span className="bg-line-1 size-1.5 rounded-full" />;
}

/** 添加进度：只列本次勾选的项，失败行写明原因。 */
export function VideoProgressList({
  items,
  rows,
}: {
  items: readonly VideoListItem[];
  rows: ReadonlyMap<number, OnlineVideoBatchRow>;
}) {
  return (
    <div className="border-line-1 max-h-[360px] overflow-auto rounded-[10px] border p-1">
      {[...rows.entries()]
        .sort(([a], [b]) => a - b)
        .map(([index, row]) => {
          const item = items[index];
          return (
            <div key={index} className="flex items-center gap-2.5 rounded-[7px] px-2 py-1.5">
              <span className="flex size-[18px] shrink-0 items-center justify-center">
                <StatusIcon status={row.status} />
              </span>
              <span className={cn("contents", row.status === "pending" && "[&>*]:opacity-50")}>
                <Thumb item={item} />
                <span className="min-w-0 flex-1">
                  <span className="text-ink-1 text-tau-body block truncate" title={item.title}>
                    {item.title}
                  </span>
                  {row.error && (
                    <span className="text-danger block truncate text-[11.5px]" title={row.error}>
                      {row.error}
                    </span>
                  )}
                </span>
                <Duration item={item} />
              </span>
            </div>
          );
        })}
    </div>
  );
}

/** 批量弹窗正文：勾选列表或逐个添加进度。 */
export function VideoBatchDialogContent({
  list,
  rows,
  selected,
  allSelected,
  onToggle,
  onToggleAll,
}: {
  list: VideoList;
  rows: ReadonlyMap<number, OnlineVideoBatchRow>;
  selected: ReadonlySet<number>;
  allSelected: boolean;
  onToggle: (index: number, event: Pick<MouseEvent, "shiftKey">) => void;
  onToggleAll: () => void;
}) {
  const { t } = useVideoSelectorI18n();
  if (rows.size > 0) return <VideoProgressList items={list.items} rows={rows} />;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between px-1.5">
        <Checkbox
          label={t("selectAll")}
          checked={allSelected}
          indeterminate={!allSelected && selected.size > 0}
          onChange={onToggleAll}
        />
        <span className="text-ink-3 text-tau-sm">{t("selected", { count: selected.size })}</span>
      </div>
      <VideoPickList
        items={list.items}
        selected={selected}
        current={list.current}
        currentLabel={t("current")}
        onToggle={onToggle}
      />
    </div>
  );
}

/** 批量弹窗底部操作区：勾选态返回/添加、进行态停止、失败态关闭/重试。 */
export function VideoBatchDialogFooter({
  rows,
  running,
  selectedCount,
  onBack,
  onAdd,
  onStop,
  onFinish,
  onRetryFailed,
}: {
  rows: ReadonlyMap<number, OnlineVideoBatchRow>;
  running: boolean;
  selectedCount: number;
  onBack: () => void;
  onAdd: () => void;
  onStop: () => void;
  onFinish: () => void;
  onRetryFailed: (indexes: number[]) => void;
}) {
  const { t } = useVideoSelectorI18n();
  if (rows.size === 0) {
    return (
      <>
        <span className="text-ink-3 text-tau-sm mr-auto">{t("defaultQuality")}</span>
        <Button variant="secondary" size="sm" onClick={onBack}>
          {t("back")}
        </Button>
        <Button variant="primary" size="sm" disabled={!selectedCount} onClick={onAdd}>
          {t("addMany", { count: selectedCount })}
        </Button>
      </>
    );
  }
  if (running) {
    return (
      <Button variant="secondary" size="sm" onClick={onStop}>
        {t("stop")}
      </Button>
    );
  }
  const failedIndexes = [...rows.entries()]
    .filter(([, row]) => row.status === "failed")
    .map(([index]) => index);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={onFinish}>
        {t("close")}
      </Button>
      {failedIndexes.length > 0 && (
        <Button variant="primary" size="sm" onClick={() => onRetryFailed(failedIndexes)}>
          {t("retryFailed", { count: failedIndexes.length })}
        </Button>
      )}
    </>
  );
}
