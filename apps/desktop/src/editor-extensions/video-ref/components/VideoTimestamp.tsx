import { memo, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { useFocused, useSelected, type RenderElementProps } from "slate-react";
import { AnchoredPanel, cn } from "@tau/ui";
import { Bookmark } from "lucide-react";
import { useVideoRefI18n } from "../i18n";
import { locateVideo } from "../locator";
import { openVideoPage } from "../openVideoPage";
import { formatTimestamp, type VideoTimestampElement } from "../types";
import { useVideoRef, useVideoRefMount } from "../useVideoRef";
import { VideoRefCard } from "./VideoRefCard";

const OPEN_DELAY = 300;
const CLOSE_GRACE = 160;

interface VideoTimestampProps {
  attributes: RenderElementProps["attributes"];
  element: VideoTimestampElement;
}

/** 行内时间戳胶囊：悬停 / 键盘选中浮出来源卡，点击或 ↵ 定位视频 */
export const VideoTimestamp = memo(function VideoTimestamp({
  attributes,
  element,
  children,
}: PropsWithChildren<VideoTimestampProps>) {
  const { t } = useVideoRefI18n();
  const info = useVideoRef(element);
  const selected = useSelected();
  const focused = useFocused();
  const [chip, setChip] = useState<HTMLSpanElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const timer = useRef(0);
  const time = formatTimestamp(element.time);
  useVideoRefMount(info.contentId, info.source, element.time, chip);
  const open = hovered || (selected && focused);
  const dimmed = info.problem && info.problem !== "plugin-missing";

  useEffect(() => () => window.clearTimeout(timer.current), []);
  const schedule = (next: boolean, wait: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHovered(next), wait);
  };

  const locate = (keyboard: boolean) => {
    window.clearTimeout(timer.current);
    setHovered(false);
    if (!info.source) return;
    locateVideo(info.source, element.time, {
      contentId: info.contentId,
      element: chip,
      keyboard,
      origin: element.origin,
      restoreFocus: info.restoreFocus,
    });
  };

  return (
    <span {...attributes}>
      <span
        ref={setChip}
        contentEditable={false}
        role="button"
        tabIndex={-1}
        aria-label={
          info.source
            ? t("aria.timestamp", { video: info.title, time })
            : t("aria.timestampUnlinked", { time })
        }
        data-video-ref=""
        onMouseDown={event => event.preventDefault()}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          locate(false);
        }}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            locate(true);
          }
        }}
        onMouseEnter={() => schedule(true, hovered ? 0 : OPEN_DELAY)}
        onMouseLeave={() => schedule(false, CLOSE_GRACE)}
        className={cn(
          "text-tau-sm ease-tau-out inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 align-baseline font-medium tabular-nums transition-colors duration-[160ms]",
          "bg-accent-soft text-accent-text hover:bg-[color-mix(in_srgb,var(--tau-accent)_18%,transparent)]",
          selected && focused && "shadow-[var(--tau-focus-ring)]",
          dimmed && "bg-hover text-ink-3 hover:bg-selected"
        )}
      >
        {info.dot && (
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ background: info.dot }}
          />
        )}
        {element.variant === "bookmark" && (
          <Bookmark aria-hidden className="size-3 shrink-0" strokeWidth={2} />
        )}
        {time}
      </span>
      {children}
      {chip && (
        <AnchoredPanel
          anchor={chip}
          open={open}
          placement="top-start"
          className="w-auto max-w-none p-0"
          onMouseEnter={() => schedule(true, 0)}
          onMouseLeave={() => schedule(false, CLOSE_GRACE)}
        >
          {open && (
            <VideoRefCard
              info={info}
              time={element.time}
              imageUrl={element.previewUrl}
              onPreview={() => locate(false)}
              onOpenPage={() => {
                setHovered(false);
                if (info.source) void openVideoPage(info.source, element.time, info.contentId);
              }}
            />
          )}
        </AnchoredPanel>
      )}
    </span>
  );
});
