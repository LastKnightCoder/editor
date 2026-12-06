import { lazy, Suspense, type ReactNode, type RefObject } from "react";
import { Loading } from "@tau/ui";
import type { OutlineHeader } from "@/components/ContentOutline";
import LocalImage from "@/components/LocalImage";
import type { LeftTab } from "@/features/pdfs/reader/readerPrefs";
import type { VLResource, VLResourceStatus } from "@/types/vibe-learning";
import type { NotebookChatQuote } from "../../ChatPanel";
import AudioPreview from "../../ResourcePreview/AudioPreview";
import HtmlPreview from "../../ResourcePreview/HtmlPreview";
import VideoPreview from "../../ResourcePreview/VideoPreview";
import { isAudioVideoType } from "../../resourceKinds";
import {
  MarkdownReader,
  type CitationJumpRequest,
  type MarkdownReaderRef,
} from "../MarkdownReader";
import type { ReadingExcerptHandler } from "../readingExcerpt";
import { NoteResourceViewer } from "./NoteResourceViewer";
import type { PdfStageLiveStatus } from "./PdfResourceViewer";

const PdfResourceViewer = lazy(() =>
  import("./PdfResourceViewer").then(m => ({ default: m.PdfResourceViewer }))
);

interface ResourceViewerBodyProps {
  resource: VLResource;
  projectId: number;
  mainDbName: string;
  status: VLResourceStatus;
  jumpTarget?: CitationJumpRequest | null;
  briefCard: ReactNode;
  isMarkdownBody: boolean;
  isNativePdfActive: boolean;
  pdfLeftOpen: boolean;
  onPdfLeftOpenChange: (open: boolean) => void;
  pdfLeftTabRequest?: { tab: LeftTab; nonce: number } | null;
  pdfExcerptActionLabel?: string;
  onAskQuote?: (quote: NotebookChatQuote) => void;
  onExcerptQuote?: ReadingExcerptHandler;
  onPdfStatusChange?: (status: PdfStageLiveStatus | null) => void;
  onSwitchToTextView?: (notice?: string) => void;
  onResourceLinked?: () => void;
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
  isNativePdfActive,
  pdfLeftOpen,
  onPdfLeftOpenChange,
  pdfLeftTabRequest,
  pdfExcerptActionLabel,
  onAskQuote,
  onExcerptQuote,
  onPdfStatusChange,
  onSwitchToTextView,
  onResourceLinked,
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

  if (isNativePdfActive) {
    return (
      <Suspense fallback={<Loading minHeight={0} className="min-w-0 flex-1" />}>
        <PdfResourceViewer
          resource={resource}
          projectId={projectId}
          mainDbName={mainDbName}
          jumpTarget={jumpTarget}
          leftOpen={pdfLeftOpen}
          onLeftOpenChange={onPdfLeftOpenChange}
          leftTabRequest={pdfLeftTabRequest}
          excerptActionLabel={pdfExcerptActionLabel}
          onAskQuote={onAskQuote}
          onExcerptQuote={onExcerptQuote}
          onStatusChange={onPdfStatusChange}
          onSwitchToTextView={onSwitchToTextView}
          onResourceLinked={onResourceLinked}
        />
      </Suspense>
    );
  }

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
