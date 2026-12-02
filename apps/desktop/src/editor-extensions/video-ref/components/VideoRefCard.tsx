import { ArrowUpRight, CircleAlert, PanelRight } from "lucide-react";
import { Button } from "@tau/ui";
import LocalImage from "@/components/LocalImage";
import { useVideoRefI18n } from "../i18n";
import { formatTimestamp } from "../types";
import type { useVideoRef } from "../useVideoRef";

interface VideoRefCardProps {
  info: ReturnType<typeof useVideoRef>;
  time: number;
  imageUrl?: string;
  onPreview(): void;
  onOpenPage(): void;
}

/** 悬停卡：只用本机已知的信息（已有截图、视频名、来源类型），不取帧、不联网 */
export function VideoRefCard({ info, time, imageUrl, onPreview, onOpenPage }: VideoRefCardProps) {
  const { t } = useVideoRefI18n();
  const canPreview = !!info.source;
  // 右栏预览只有视频播放器，音频直接去音频笔记页
  const audio = info.status?.media === "audio";
  return (
    <div className="w-[264px] overflow-hidden">
      {imageUrl && <LocalImage url={imageUrl} className="block aspect-video w-full object-cover" />}
      <div className="px-3 pt-2.5 pb-2">
        <div className="text-tau-sm text-ink-1 line-clamp-2 font-medium">{info.title}</div>
        <div className="text-tau-meta text-ink-3 mt-0.5 tabular-nums">
          {[info.kindLabel, formatTimestamp(time)].filter(Boolean).join(" · ")}
        </div>
        {info.problemText && (
          <div className="text-tau-meta text-ink-2 mt-1.5 flex items-center gap-1.5">
            <CircleAlert className="text-warning size-3.5 shrink-0" strokeWidth={1.75} />
            {info.problemText}
          </div>
        )}
      </div>
      {canPreview && (
        <div className="flex gap-1 px-2 pb-2">
          {!audio && (
            <Button size="sm" variant="ghost" icon={PanelRight} onClick={onPreview}>
              {t("preview")}
            </Button>
          )}
          {(info.status?.place || audio) && (
            <Button size="sm" variant="ghost" icon={ArrowUpRight} onClick={onOpenPage}>
              {t(audio ? "openInAudio" : "openInVideo")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
