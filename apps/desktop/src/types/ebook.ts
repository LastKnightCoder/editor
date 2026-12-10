import type { EHighlightColor, Note, PdfReadingStatus, PdfRelatedItems } from "./pdf";
import type { EbookMarkupStyle, EbookParseOptions, EbookQuoteContext } from "@tau/epub-engine";

export type EbookFormat = "epub" | "mobi" | "azw3" | "fb2" | "cbz" | "txt";
export type EbookReadingStatus = PdfReadingStatus;

export interface Ebook {
  id: number;
  format: EbookFormat;
  createTime: number;
  updateTime: number;
  isLocal: boolean;
  fileName: string;
  filePath: string;
  remoteUrl: string;
  title?: string | null;
  author?: string | null;
  publisher?: string | null;
  pubYear?: number | null;
  isbn?: string | null;
  language?: string | null;
  summary?: string | null;
  tags: string[];
  readingStatus: EbookReadingStatus;
  lastOpenTime?: number | null;
  lastCfi?: string | null;
  lastChapterTitle?: string | null;
  progress: number;
  chapterCount?: number | null;
  coverPath?: string | null;
  contentHash?: string | null;
  parseOptions?: EbookParseOptions | null;
}

export interface EbookCreateInput {
  format?: EbookFormat;
  isLocal: boolean;
  fileName: string;
  filePath: string;
  remoteUrl: string;
  title?: string | null;
  author?: string | null;
  publisher?: string | null;
  pubYear?: number | null;
  isbn?: string | null;
  language?: string | null;
  summary?: string | null;
  tags?: string[];
  chapterCount?: number | null;
  contentHash?: string | null;
  parseOptions?: EbookParseOptions | null;
}

export interface EbookImportResult {
  book: Ebook;
  created: boolean;
}

export interface EbookAnchorPatch {
  id: number;
  expectedUpdateTime: number;
  cfi: string;
  spineIndex: number;
  chapterTitle: string;
  progress: number;
}

export interface EbookParseOptionsUpdate {
  id: number;
  parseOptions: EbookParseOptions | null;
  chapterCount?: number | null;
  expectedUpdateTime?: number;
  anchors?: {
    annotations: EbookAnchorPatch[];
    bookmarks: EbookAnchorPatch[];
    lastCfi: string | null;
    lastChapterTitle: string | null;
    progress: number;
  };
}

/** 元数据补丁：这些改动不动 updateTime，防止保活阅读器重载整书 */
export interface EbookMetaPatch {
  title?: string | null;
  tags?: string[];
  readingStatus?: EbookReadingStatus;
  author?: string | null;
  publisher?: string | null;
  pubYear?: number | null;
  isbn?: string | null;
  language?: string | null;
  summary?: string | null;
  contentHash?: string | null;
}

export interface EbookLibraryItem extends Ebook {
  annotationCount: number;
  coverVersion: number | null;
  fileMissing: boolean;
}

export interface EbookAnnotation {
  id: number;
  createTime: number;
  updateTime: number;
  bookId: number;
  cfi: string;
  spineIndex: number;
  chapterTitle: string;
  progress: number;
  quoteText: string;
  quoteContext: EbookQuoteContext;
  color: EHighlightColor;
  style: EbookMarkupStyle;
  notes: Note[];
}

export type CreateEbookAnnotation = Omit<EbookAnnotation, "id" | "createTime" | "updateTime"> & {
  /** 撤销删除时带回原 id 防止引用断链 */
  id?: number;
};

export interface EbookBookmark {
  id: number;
  createTime: number;
  updateTime: number;
  bookId: number;
  cfi: string;
  spineIndex: number;
  chapterTitle: string;
  excerpt: string;
  progress: number;
}

export type CreateEbookBookmark = Omit<EbookBookmark, "id" | "createTime" | "updateTime">;

export type EbookRelatedItems = PdfRelatedItems;

export interface EbookIndexStatus {
  bookId: number;
  state: "pending" | "building" | "ready" | "failed";
  chapterCount: number;
  updatedAt: number | null;
  error?: string;
}

export interface EbookOutlineNode {
  index: number;
  title: string;
  href: string;
  depth: number;
  charCount: number;
}

export interface EbookChapterContent {
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  content: string;
  totalChars: number;
  charOffset: number;
  truncated: boolean;
}

export interface EbookIndexSearchResult {
  bookId: number;
  chapterIndex: number;
  chapterTitle: string;
  href: string;
  progress: number;
  snippet: string;
  score: number;
}

export interface EbookDocumentInfo {
  bookId: number;
  format: EbookFormat;
  fileName: string;
  title: string;
  author: string | null;
  publisher: string | null;
  pubYear: number | null;
  isbn: string | null;
  language: string | null;
  chapterCount: number;
  readingStatus: EbookReadingStatus;
  progress: number;
  indexStatus: EbookIndexStatus;
}
