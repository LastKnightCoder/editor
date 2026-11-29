import { useMediaProgressI18n } from "@/services/media-progress.i18n";
import { mediaProgressText } from "@/services/media-progress.binding";
/**
 * 在线视频取源浮层：下载进度 / 失败态的统一版式（视频插件 / 远程直链共用）。
 * 下载中：上方画面区显示封面（无封面用 coverKey 派生的渐变），进度收在下方纸色底栏；
 * 失败：纸色底上居中给原因、排查建议与重试。
 * 默认铺满父容器；framed 时自带 16:9 卡片（与播放器同形，就绪后原位换成播放器不跳高度）。
 * 就绪后返回 null，由调用方渲染 video 元素。
 */

import { useState } from "react";
import { Check, CircleAlert, Download } from "lucide-react";
import { Button, Spinner, cn } from "@tau/ui";
import LocalImage from "@/components/LocalImage";
import { coverGradientOfKey } from "@/utils/cover";
import type { VideoLoaderStreamProgress } from "@/editor-providers/types";

export interface VideoSourceLoaderProps {
  loading: boolean;
  error: string | null;
  streamProgress: VideoLoaderStreamProgress | null;
  /** 来源名，出现在标题里（视频提供方插件名），远程直链不传 */
  sourceLabel?: string;
  /** 失败时的排查建议 */
  tips: string[];
  /** 自带 16:9 纸面卡片（调用方没有视频框时使用） */
  framed?: boolean;
  /** 失败后重新取源；不传则不显示重试按钮 */
  onRetry?: () => void;
  /** 视频封面地址（视频插件给的 thumbnail），下载中作画面区 */
  cover?: string;
  /** 无封面或封面加载失败时派生兜底渐变的稳定 key（视频标题 / 链接） */
  coverKey?: string;
}

interface ProgressTrack {
  id: string;
  label: string;
  percent: number;
  detail: string;
}

const formatBytes = (bytes: number | undefined, locale: string): string => {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, index);
  return `${Number(value.toFixed(index === 0 ? 0 : 1)).toLocaleString(locale, { useGrouping: false, minimumFractionDigits: index === 0 ? 0 : 1, maximumFractionDigits: index === 0 ? 0 : 1 })} ${units[index]}`;
};

const ratio = (done?: number, total?: number) =>
  total ? Math.min(((done || 0) / total) * 100, 100) : 0;

/** 把宽松的进度形状归一成若干条进度轨：音视频分流下载各一条，单流下载 / 合并各一条 */
function getTracks(
  progress: VideoLoaderStreamProgress,
  { t, locale }: ReturnType<typeof useMediaProgressI18n>
): ProgressTrack[] {
  if (progress.stage === "merging") {
    const percent = Math.min(progress.processed ?? progress.percent ?? 0, 100);
    return [
      {
        id: "merging",
        label: t("loader.merge"),
        percent,
        detail: `${Math.round(percent).toLocaleString(locale)}%`,
      },
    ];
  }
  if (progress.stage !== "downloading") return [];

  const tracks: ProgressTrack[] = [];
  if (progress.videoTotal) {
    tracks.push({
      id: "video",
      label: t("loader.video"),
      percent: ratio(progress.videoDownloaded, progress.videoTotal),
      detail: `${formatBytes(progress.videoDownloaded, locale)} / ${formatBytes(progress.videoTotal, locale)}`,
    });
  }
  if (progress.audioTotal) {
    tracks.push({
      id: "audio",
      label: t("loader.audio"),
      percent: ratio(progress.audioDownloaded, progress.audioTotal),
      detail: `${formatBytes(progress.audioDownloaded, locale)} / ${formatBytes(progress.audioTotal, locale)}`,
    });
  }
  if (tracks.length === 0 && (progress.total || progress.percent !== undefined)) {
    tracks.push({
      id: "track",
      label: t("loader.track"),
      percent: Math.min(progress.percent ?? ratio(progress.downloaded, progress.total), 100),
      detail: progress.total
        ? `${formatBytes(progress.downloaded, locale)} / ${formatBytes(progress.total, locale)}`
        : `${Math.round(progress.percent ?? 0).toLocaleString(locale)}%`,
    });
  }
  return tracks;
}

function Track({ label, percent, detail }: ProgressTrack) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-tau-sm flex items-baseline justify-between gap-3">
        <span className="text-ink-2">{label}</span>
        <span className="text-ink-3 font-tau-mono truncate tabular-nums">{detail}</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(percent)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="bg-sunken h-1 overflow-hidden rounded-full"
      >
        <div
          className="bg-accent ease-tau-out h-full rounded-full transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

const ROOT_CLASS =
  "rounded-tau-md bg-surface ring-line-1 flex h-full min-h-[220px] w-full overflow-hidden ring-1 ring-inset";
const CARD_CLASS = "shadow-card aspect-video min-h-0";

export function VideoSourceLoader({
  loading,
  error,
  streamProgress,
  sourceLabel,
  tips,
  framed = false,
  onRetry,
  cover,
  coverKey = "",
}: VideoSourceLoaderProps) {
  const context = useMediaProgressI18n();
  const { t } = context;
  const [coverFailed, setCoverFailed] = useState(false);
  const rootClass = cn(ROOT_CLASS, framed && CARD_CLASS);

  if (loading) {
    const tracks = streamProgress ? getTracks(streamProgress, context) : [];
    const completed = streamProgress?.stage === "completed";
    const title = sourceLabel ? t("loader.from", { source: sourceLabel }) : t("loader.download");
    const showCover = !!cover && !coverFailed;

    return (
      <div role="status" aria-live="polite" className={cn(rootClass, "flex-col")}>
        <div
          className="relative min-h-0 flex-1 overflow-hidden"
          style={showCover ? undefined : { background: coverGradientOfKey(coverKey) }}
        >
          {showCover && (
            <LocalImage
              url={cover}
              alt=""
              className="absolute inset-0 size-full object-cover"
              onLoadError={() => setCoverFailed(true)}
            />
          )}
          {/* 淡罩一层纸色：封面只作辨认，不抢底栏的进度 */}
          <div className="bg-surface/30 absolute inset-0" />
          {!completed && (
            <span className="bg-surface shadow-lift text-tau-sm text-ink-2 absolute top-3 left-3 inline-flex h-6 items-center gap-1.5 rounded-full px-2.5">
              <Download className="size-3" strokeWidth={1.75} />
              {t("loader.playable")}
            </span>
          )}
        </div>
        <div className="bg-surface flex shrink-0 flex-col gap-2.5 px-3.5 pt-2.5 pb-3">
          <div className="flex items-center gap-2.5">
            {completed ? (
              <span className="bg-ok-soft text-ok grid size-[26px] shrink-0 place-items-center rounded-full">
                <Check className="size-3.5" strokeWidth={2} />
              </span>
            ) : (
              <span className="bg-accent-soft grid size-[26px] shrink-0 place-items-center rounded-full">
                <Spinner className="size-3.5" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-tau-body text-ink-1 truncate font-medium">
                {completed ? t("video.ready") : title}
              </div>
              <div className="text-tau-sm text-ink-3 truncate">
                {mediaProgressText(streamProgress, t("source.info"))}
              </div>
            </div>
          </div>
          {tracks.length > 0 && (
            <div className="flex gap-3.5">
              {tracks.map(track => (
                <div key={track.id} className="min-w-0 flex-1">
                  <Track {...track} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className={cn(rootClass, "items-center justify-center px-8 py-6")}>
        <div className="flex w-full max-w-[360px] flex-col gap-4">
          <div className="flex items-start gap-3">
            <span className="bg-danger-soft text-danger grid size-8 shrink-0 place-items-center rounded-full">
              <CircleAlert className="size-4" strokeWidth={1.75} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-tau-body text-ink-1 font-medium">
                {sourceLabel ? t("loader.fromFailed", { source: sourceLabel }) : t("loader.failed")}
              </div>
              <p className="text-tau-sm text-ink-2 mt-0.5 break-words">{error}</p>
            </div>
          </div>
          {tips.length > 0 && (
            <ul className="border-ink-3/20 flex flex-col gap-1 border-t pt-3 pl-11">
              {tips.map(tip => (
                <li key={tip} className="text-tau-sm text-ink-3 flex items-start gap-2">
                  <span className="bg-ink-3 mt-[7px] size-1 shrink-0 rounded-full" />
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
          )}
          {onRetry && (
            <div className="pl-11">
              <Button size="sm" variant="primary" onClick={onRetry}>
                {t("loader.retry")}
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return null;
}

export default VideoSourceLoader;
