import { Descendant } from "slate";

/** 持久化在 SQLite 中的 PDF 标注子类型编码（与既有历史数据保持一致） */
export const PDF_ANNOTATION_SUBTYPE = {
  UNKNOWN: 0,
  HIGHLIGHT: 9,
  UNDERLINE: 10,
  SQUIGGLY: 11,
  STRIKEOUT: 12,
} as const;

/** 持久化在 SQLite 中的混合模式编码（与 PDF 规范及存量数据 16 档编码一致） */
export const PDF_BLEND_MODE = {
  Normal: 0,
  Multiply: 1,
  Screen: 2,
  Overlay: 3,
  Darken: 4,
  Lighten: 5,
  ColorDodge: 6,
  ColorBurn: 7,
  HardLight: 8,
  SoftLight: 9,
  Difference: 10,
  Exclusion: 11,
  Hue: 12,
  Saturation: 13,
  Color: 14,
  Luminosity: 15,
} as const;

/** 持久化在 SQLite 中的书签动作类型编码 */
export const PDF_ACTION_TYPE = {
  Goto: 1,
  RemoteGoto: 2,
} as const;

/** 持久化在 SQLite 中的书签缩放模式编码 */
export const PDF_ZOOM_MODE = {
  Unknown: 0,
} as const;

export interface PdfOriginRect {
  origin: { x: number; y: number };
  size: { width: number; height: number };
}

export interface PdfQuad {
  upperLeft: { x: number; y: number };
  upperRight: { x: number; y: number };
  lowerLeft: { x: number; y: number };
  lowerRight: { x: number; y: number };
}

/** 存入 pdf_annotations.annotation_payload 的 Tau 自有结构 */
export interface StoredPdfAnnotation {
  id: string;
  type: number;
  pageIndex: number;
  rect: PdfOriginRect;
  segmentRects?: PdfOriginRect[];
  quadPoints?: PdfQuad[];
  color?: string;
  opacity?: number;
  blendMode?: number;
  contents?: string;
  author?: string;
  created?: Date | string;
  modified?: Date | string;
  /** 原 PDF 标注身份；重开时绑定原对象，不向原文件回写 /NM。 */
  nativeSourceKey?: string;
  nativeSourceNm?: string | null;
  custom?: { text?: string; [key: string]: unknown };
}

export interface StoredPdfDestination {
  pageIndex: number;
  zoom?: { mode: number; params?: unknown };
  view?: number[];
}

export type StoredPdfBookmarkTarget =
  | { type: "destination"; destination: StoredPdfDestination }
  | {
      type: "action";
      action: {
        type: number;
        destination?: StoredPdfDestination;
      };
    };

/** 存入 pdf_bookmarks.bookmark_payload 的 Tau 自有结构 */
export interface StoredPdfBookmark {
  title?: string;
  target?: StoredPdfBookmarkTarget;
  children?: StoredPdfBookmark[];
}

export enum EHighlightColor {
  Red = "red",
  Blue = "blue",
  Green = "green",
  Yellow = "yellow",
  Purple = "purple",
  Pink = "pink",
}

export interface Note {
  id: string;
  note: Descendant[];
}

// 区域标注数据
export interface AreaAnnotationData {
  rect: { x: number; y: number; width: number; height: number };
  captureUrl: string; // 截图上传后的 URL
  pageIndex: number;
}

/** margin = 页边批注：不依附原文，位置是 annotation.pageIndex + rect.origin.y，内容全在 notes */
export type PdfAnnotationType = "text-markup" | "area" | "margin";

export interface Pdf {
  id: number;
  createTime: number;
  updateTime: number;
  tags: string[];
  isLocal: boolean;
  category: string;
  fileName: string;
  filePath: string;
  remoteUrl: string;
  /** 生成缩略图时顺带记录；未打开过的文件为 null */
  pageCount?: number | null;
  lastOpenTime?: number | null;
  /** 上次读到的页（从 1 开始） */
  lastPage?: number | null;
  /** 展示标题；为空时界面用去后缀的文件名 */
  title?: string | null;
  readingStatus?: PdfReadingStatus;
  author?: string | null;
  pubYear?: number | null;
  /** 期刊 / 会议 / 出版社 / 课程 */
  venue?: string | null;
  /** 一句话备注 */
  summary?: string | null;
  /** DOI 或 `arXiv:` 编号 */
  doi?: string | null;
  /** 本地文件 SHA-256，导入去重用 */
  contentHash?: string | null;
}

/** 待读 / 在读 / 已读 / 归档：首次打开自动进入在读，在读时翻到末页自动推进已读 */
export type PdfReadingStatus = "unread" | "reading" | "done" | "archived";

export type PdfCreateInput = Omit<Pdf, "id" | "createTime" | "updateTime">;

export interface PdfImportResult {
  pdf: Pdf;
  created: boolean;
}

/** 元数据补丁：只写出现的字段；这些改动不动 updateTime */
export interface PdfMetaPatch {
  title?: string | null;
  tags?: string[];
  readingStatus?: PdfReadingStatus;
  author?: string | null;
  pubYear?: number | null;
  venue?: string | null;
  summary?: string | null;
  doi?: string | null;
  contentHash?: string | null;
}

/** PDF 列表条目：Pdf 行 + 主进程聚合的标注数与缩略图 */
export interface PdfLibraryItem extends Pdf {
  annotationCount: number;
  /** 缩略图绝对路径（位于编辑器目录内，可经 convertFileSrc 显示）；未生成为 null */
  thumbnailPath: string | null;
  /** 缩略图文件修改时间，用作显示时的缓存版本 */
  thumbnailVersion: number | null;
  /** 本地文件已不在原路径 */
  fileMissing: boolean;
}

export interface PdfRelatedChatItem {
  id: string;
  title: string;
  updateTime: number;
}

export interface PdfRelatedDocItem {
  kind: "card" | "article" | "project-item";
  id: number;
  title: string;
  updateTime: number;
}

export interface PdfRelatedWhiteboardItem {
  id: number;
  title: string;
  updateTime: number;
}

export interface PdfRelatedItems {
  chats: PdfRelatedChatItem[];
  documents: PdfRelatedDocItem[];
  whiteboards: PdfRelatedWhiteboardItem[];
}

export interface PdfBookmark {
  id: number;
  createTime: number;
  updateTime: number;
  pdfId: number;
  bookmark: StoredPdfBookmark;
}

export type CreatePdfBookmark = Omit<PdfBookmark, "id" | "createTime" | "updateTime">;

export interface PdfAnnotation {
  id: number;
  createTime: number;
  updateTime: number;
  pdfId: number;
  annotation: StoredPdfAnnotation;
  color?: EHighlightColor;
  notes: Array<Note>;
  // 新增：区分标注类型
  type?: PdfAnnotationType;
  // 新增：区域标注数据
  areaData?: AreaAnnotationData;
}

export type CreatePdfAnnotation = Omit<PdfAnnotation, "id" | "createTime" | "updateTime"> & {
  /** 撤销删除时带回原 id，摘录 / 谱系等按 id 的指向不断（KL-036）；被占用时退回新 id */
  id?: number;
};

export interface PdfIndexStatus {
  pdfId: number;
  state: "pending" | "building" | "ready" | "failed";
  pageCount: number;
  updatedAt: number | null;
  fingerprint?: string;
  error?: string;
  partial?: boolean;
  currentStage?: "extracting" | "structuring" | "embedding" | "persisting";
  progressCurrent?: number;
  progressTotal?: number;
  progressLabel?: string;
}

export interface PdfPageContent {
  pdfId: number;
  pageNumber: number;
  content: string;
  charCount: number;
}

export interface PdfOutlineNode {
  id: string;
  title: string;
  pageNumber: number | null;
  orderIndex: number;
  children: PdfOutlineNode[];
}

export interface PdfSectionBreadcrumb {
  id: string;
  title: string;
}

export interface PdfSectionNode {
  id: string;
  parentId: string | null;
  title: string;
  level: number;
  startPage: number;
  endPage: number;
  orderIndex: number;
  pathTitles: string[];
  source: "outline" | "inferred" | "synthetic";
  children: PdfSectionNode[];
}

export interface PdfDocumentMap {
  pdfId: number;
  fileName: string;
  pageCount: number;
  indexStatus: PdfIndexStatus;
  sections: PdfSectionNode[];
}

export interface PdfSectionDetail {
  pdfId: number;
  sectionInfo: Omit<PdfSectionNode, "children">;
  breadcrumbs: PdfSectionBreadcrumb[];
  pages: PdfPageContent[];
  content: string;
}

export interface PdfSearchResult {
  pdfId: number;
  pageNumber: number;
  chunkIndex: number;
  snippet: string;
  content: string;
  source: "fts" | "vec";
  score: number;
  charStart: number;
  charEnd: number;
  rrfScore?: number;
  sectionId?: string;
  sectionTitle?: string;
  sectionPath?: string[];
  sectionStartPage?: number;
  sectionEndPage?: number;
}

export interface PdfDocumentInfo {
  pdfId: number;
  fileName: string;
  pageCount: number;
  indexStatus: PdfIndexStatus;
}

export interface PdfAnnotationContext {
  id: number;
  pdfId: number;
  pageNumber: number;
  type: PdfAnnotationType;
  color?: EHighlightColor;
  snippet?: string;
  notes: Array<Note>;
  areaData?: AreaAnnotationData;
}
