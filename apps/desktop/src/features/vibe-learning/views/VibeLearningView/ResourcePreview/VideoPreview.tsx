import { useEffect, useRef, useState } from "react";
import { useMediaCitation } from "./useMediaCitation";
import LocalVideo from "@/components/LocalVideo";
import { getOnlineVideoCacheStatus } from "@/commands/online-video-cache";
import TranscriptPanel from "@/components/MediaTranscript/TranscriptPanel";
import { useTranscriptSync } from "@/components/MediaTranscript/useTranscriptSync";
import { isOnlineVideoSourceType, type VLResource } from "@/types/vibe-learning";
import { onlineVideoRef } from "@/types/online-video";
import type { CitationJumpRequest } from "../stage/MarkdownReader";

interface VideoPreviewProps {
  resource: VLResource;
  jumpTarget?: CitationJumpRequest | null;
}

const VideoPreview: React.FC<VideoPreviewProps> = ({ resource, jumpTarget }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoSrc, setVideoSrc] = useState<string | null>(null);

  const segments = resource.transcriptSegments;
  const { sourceType, sourceMetaInfo, originalPath } = resource;

  useEffect(() => {
    let cancelled = false;
    setVideoSrc(null);
    const load = async () => {
      try {
        const result =
          sourceType && isOnlineVideoSourceType(sourceType) && sourceMetaInfo
            ? await getOnlineVideoCacheStatus({
                providerId: sourceType,
                ref: onlineVideoRef(JSON.parse(sourceMetaInfo) as Record<string, unknown>),
              })
            : null;
        if (!cancelled) setVideoSrc(result?.localPath ?? originalPath);
      } catch (error) {
        if (!cancelled) {
          console.warn("[Notebook] 读取视频缓存失败，尝试原路径", error);
          setVideoSrc(originalPath);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [sourceType, sourceMetaInfo, originalPath]);

  const {
    currentSegmentIndex,
    transcriptContainerRef,
    segmentRefsMap,
    handleSegmentClick,
    setMediaRef: setSyncMediaRef,
  } = useTranscriptSync({ segments, mediaRef: videoRef });

  const { citedIndex, setMediaRef } = useMediaCitation({
    resource,
    jumpTarget,
    setMediaRef: setSyncMediaRef,
    segmentRefsMap,
  });

  if (!videoSrc) return null;

  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto w-full max-w-[760px] shrink-0 px-6 pb-3">
        <LocalVideo ref={setMediaRef} src={videoSrc} className="w-full" />
      </div>
      <TranscriptPanel
        segments={segments}
        currentSegmentIndex={currentSegmentIndex}
        citedIndex={citedIndex}
        containerRef={transcriptContainerRef}
        segmentRefsMap={segmentRefsMap}
        onSegmentClick={handleSegmentClick}
      />
    </div>
  );
};

export default VideoPreview;
