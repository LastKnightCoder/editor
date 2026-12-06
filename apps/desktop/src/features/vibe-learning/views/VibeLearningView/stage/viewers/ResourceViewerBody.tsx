import type { ReactNode, RefObject } from "react";
import type { OutlineHeader } from "@/components/ContentOutline";
import LocalImage from "@/components/LocalImage";
import type { VLResource, VLResourceStatus } from "@/types/vibe-learning";
import AudioPreview from "../../ResourcePreview/AudioPreview";
import HtmlPreview from "../../ResourcePreview/HtmlPreview";
import VideoPreview from "../../ResourcePreview/VideoPreview";
import { isAudioVideoType } from "../../resourceKinds";
import {
  MarkdownReader,
  type CitationJumpRequest,
  type MarkdownReaderRef,
} from "../MarkdownReader";
import { NoteResourceViewer } from "./NoteResourceViewer";

interface ResourceViewerBodyProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  status: VLResourceStatus;
  jumpTarget?: CitationJumpRequest | null;
  briefCard: ReactNode;
  isMarkdownBody: boolean;
  markdownReaderRef: RefObject<MarkdownReaderRef | null>;
  onDocHeadersChange: (next: OutlineHeader[]) => void;
}

export function ResourceViewerBody({
  resource,
  projectId,
  mainDbName,
  status,
  jumpTarget,
  briefCard,
  isMarkdownBody,
  markdownReaderRef,
  onDocHeadersChange,
}: ResourceViewerBodyProps) {
  const markdownReader = (
    <MarkdownReader
      ref={markdownReaderRef}
      resource={resource}
      projectId={projectId}
      mainDbName={mainDbName}
      jumpTarget={jumpTarget}
      topSlot={briefCard}
      onHeadersChange={onDocHeadersChange}
    />
  );

  const viewer = (() => {
    if (jumpTarget && resource.markdownPath && !isAudioVideoType(resource.resourceType)) {
      return markdownReader;
    }
    if (resource.sourceType === "note") {
      return <NoteResourceViewer resource={resource} />;
    }
    switch (resource.resourceType) {
      case "video":
        return (
          <div className="min-h-0 flex-1">
            <VideoPreview resource={resource} jumpTarget={jumpTarget} />
          </div>
        );
      case "audio":
        return (
          <div className="min-h-0 flex-1">
            <AudioPreview resource={resource} jumpTarget={jumpTarget} />
          </div>
        );
      case "html":
        return (
          <div className="rounded-tau-md mx-4 mb-2 min-h-0 flex-1 overflow-hidden">
            <HtmlPreview resource={resource} />
          </div>
        );
      case "image":
        return (
          <div className="flex min-h-0 flex-1 items-center justify-center px-8 pb-6">
            <LocalImage
              url={resource.originalPath}
              alt={resource.name}
              className="rounded-tau-md max-h-full max-w-full object-contain"
            />
          </div>
        );
      default:
        if (status === "failed" && !resource.markdownPath) return null;
        return markdownReader;
    }
  })();

  return (
    <>
      {!isMarkdownBody && briefCard}
      {viewer}
    </>
  );
}
