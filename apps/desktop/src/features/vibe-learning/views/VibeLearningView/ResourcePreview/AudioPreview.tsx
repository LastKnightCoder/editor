import { useRef } from "react";
import { useMediaCitation } from "./useMediaCitation";
import LocalAudio from "@/components/LocalAudio";
import TranscriptPanel from "@/components/MediaTranscript/TranscriptPanel";
import { useTranscriptSync } from "@/components/MediaTranscript/useTranscriptSync";
import type { VLResource } from "@/types/vibe-learning";
import type { CitationJumpRequest } from "../stage/MarkdownReader";

interface AudioPreviewProps {
  resource: VLResource;
  jumpTarget?: CitationJumpRequest | null;
}

const AudioPreview: React.FC<AudioPreviewProps> = ({ resource, jumpTarget }) => {
  const audioRef = useRef<HTMLAudioElement>(null);

  const segments = resource.transcriptSegments;

  const {
    currentSegmentIndex,
    transcriptContainerRef,
    segmentRefsMap,
    handleSegmentClick,
    setMediaRef: setSyncMediaRef,
  } = useTranscriptSync({ segments, mediaRef: audioRef });

  const { citedIndex, setMediaRef } = useMediaCitation({
    resource,
    jumpTarget,
    setMediaRef: setSyncMediaRef,
    segmentRefsMap,
  });

  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto w-full max-w-[760px] shrink-0 px-6 pb-3">
        <LocalAudio ref={setMediaRef} src={resource.originalPath} controls className="w-full" />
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

export default AudioPreview;
