import type { PdfReferenceElement } from "./pdf-ref/types";
import type { EbookReferenceElement } from "./ebook-ref/types";
import type { ContentLinkElement } from "./content-link/types";
import type { ChatQuoteElement, ChatRefElement } from "./chat-ref/types";
import type { VLCitationElement } from "./vl-citation/types";
import type { SkillRefElement } from "./skill-ref/types";
import type { DatabaseElement } from "./database/types";
import type { QueryDatabaseElement } from "./query-database/types";
import type { FileAttachmentElement } from "./file-attachment/types";
import type { FlashcardBlankElement } from "./flashcard-blank/types";
import type { ProjectCardListElement } from "./project-card-list/types";
import type { WhiteboardElement } from "./whiteboard/types";
import type { VideoScreenshotElement, VideoTimestampElement } from "./video-ref/types";
import type { SummaryTimestampElement } from "@/components/VideoNotePanel/extensions/SummaryTimestamp";
import type {} from "@tau/editor/api";

declare module "@tau/editor/api" {
  interface ExtensionElementMap {
    "content-link": ContentLinkElement;
    "pdf-ref": PdfReferenceElement;
    "ebook-ref": EbookReferenceElement;
    "chat-ref": ChatRefElement;
    "chat-quote": ChatQuoteElement;
    "vl-citation": VLCitationElement;
    "skill-ref": SkillRefElement;
    "file-attachment": FileAttachmentElement;
    "project-card-list": ProjectCardListElement;
    whiteboard: WhiteboardElement;
    database: DatabaseElement;
    "query-database": QueryDatabaseElement;
    "flashcard-blank": FlashcardBlankElement;
    "video-screenshot": VideoScreenshotElement;
    "video-timestamp": VideoTimestampElement;
    "summary-timestamp": SummaryTimestampElement;
  }

  interface ExtensionInlineElementMap {
    "content-link": ContentLinkElement;
    "pdf-ref": PdfReferenceElement;
    "ebook-ref": EbookReferenceElement;
    "chat-ref": ChatRefElement;
    "vl-citation": VLCitationElement;
    "skill-ref": SkillRefElement;
    "flashcard-blank": FlashcardBlankElement;
    "video-timestamp": VideoTimestampElement;
    "summary-timestamp": SummaryTimestampElement;
  }
}

export {};
