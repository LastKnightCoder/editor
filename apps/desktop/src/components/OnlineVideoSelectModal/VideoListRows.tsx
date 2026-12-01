import type { MouseEvent } from "react";
import type { VideoListItem } from "@tau/plugins";
import { Check, CircleAlert, ListVideo } from "lucide-react";
import { Button, Checkbox, Spinner, cn } from "@tau/ui";
import LocalImage from "@/components/LocalImage";
import type { OnlineVideoBatchRow } from "@/hooks/useOnlineVideoBatch";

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
