import { invoke } from "@/electron";
import {
  Pdf,
  PdfAnnotation,
  CreatePdfAnnotation,
  PdfBookmark,
  CreatePdfBookmark,
  PdfIndexStatus,
  PdfSearchResult,
  PdfDocumentInfo,
  PdfPageContent,
  PdfOutlineNode,
  PdfLibraryItem,
  PdfRelatedItems,
  PdfCreateInput,
  PdfImportResult,
  PdfMetaPatch,
  PdfReadingStatus,
} from "@/types";

export const createPdf = async (pdf: PdfCreateInput): Promise<Pdf> => {
  return await invoke("create-pdf", pdf);
};

/** 按内容哈希原子创建或合并标签，跨窗口并发导入也只保留一条记录 */
export const importPdf = async (pdf: PdfCreateInput): Promise<PdfImportResult> => {
  return await invoke("pdf:import", pdf);
};

export const updatePdf = async (pdf: Pdf): Promise<Pdf> => {
  return await invoke("update-pdf", pdf);
};

export const getPdfById = async (id: number): Promise<Pdf> => {
  return await invoke("get-pdf-by-id", id);
};

export const removePdf = async (id: number): Promise<number> => {
  return await invoke("delete-pdf", id);
};

/** 列表页数据：Pdf 行 + 标注数 + 缩略图 */
export const getPdfLibrary = async (): Promise<PdfLibraryItem[]> => {
  return await invoke("pdf:library");
};

/** 聚合单篇 PDF 的关联对话、关联文档（卡片 / 文章 / 项目文档）与关联白板 */
export const getPdfRelated = async (pdfId: number): Promise<PdfRelatedItems> => {
  return await invoke("pdf:list-related", pdfId);
};

/** 记录打开时间并推进阅读状态（不改 updateTime）；返回推进后的状态，文件已删除为 null */
export const recordPdfOpen = async (id: number): Promise<PdfReadingStatus | null> => {
  return await invoke("pdf:record-open", id);
};

/** 记录读到的页（从 1 开始，不改 updateTime）；在读时翻到末页会推进已读 */
export const recordPdfPage = async (id: number, page: number): Promise<PdfReadingStatus | null> => {
  return await invoke("pdf:record-page", id, page);
};

/** 改标题 / 标签 / 状态 / 作者等元数据（不改 updateTime，阅读器不重载） */
export const patchPdfMeta = async (id: number, patch: PdfMetaPatch): Promise<Pdf> => {
  return await invoke("pdf:patch-meta", { id, patch });
};

export interface PdfBatchUpdateInput {
  ids: number[];
  addTags?: string[];
  removeTags?: string[];
  readingStatus?: PdfReadingStatus | "unarchive";
}

/** 批量加减标签 / 设状态，单事务；已删除的 id 进 skippedIds */
export const batchUpdatePdfs = async (
  input: PdfBatchUpdateInput
): Promise<{ updatedIds: number[]; skippedIds: number[] }> => {
  return await invoke("pdf:batch-update", input);
};

/** 层级标签改名：子标签一起改，撞上已有标签合并 */
export const renamePdfTag = async (from: string, to: string): Promise<{ affected: number }> => {
  return await invoke("pdf:rename-tag", { from, to });
};

/** 层级标签删除：子标签一起摘掉，文件不动 */
export const deletePdfTag = async (tag: string): Promise<{ affected: number }> => {
  return await invoke("pdf:delete-tag", { tag });
};

/** 按内容哈希查已存在的 PDF（导入去重） */
export const findPdfsByHash = async (hashes: string[]): Promise<{ hash: string; id: number }[]> => {
  return await invoke("pdf:find-by-hash", { hashes });
};

export const savePdfThumbnail = async (
  id: number,
  image: Uint8Array,
  pageCount: number
): Promise<void> => {
  await invoke("pdf:save-thumbnail", id, image, pageCount);
};

export const addPdfAnnotation = async (annotation: CreatePdfAnnotation): Promise<PdfAnnotation> => {
  return await invoke("add-pdf-annotation", annotation);
};

export const updatePdfAnnotation = async (annotation: PdfAnnotation): Promise<PdfAnnotation> => {
  return await invoke("update-pdf-annotation", annotation);
};

export const getPdfAnnotations = async (pdfId: number): Promise<PdfAnnotation[]> => {
  return await invoke("get-pdf-annotations", pdfId);
};

export const removePdfAnnotation = async (id: number): Promise<number> => {
  return await invoke("delete-pdf-annotation", id);
};

export const addPdfBookmark = async (bookmark: CreatePdfBookmark): Promise<PdfBookmark> => {
  return await invoke("add-pdf-bookmark", bookmark);
};

export const getPdfBookmarks = async (pdfId: number): Promise<PdfBookmark[]> => {
  return await invoke("get-pdf-bookmarks", pdfId);
};

export const removePdfBookmark = async (id: number): Promise<number> => {
  return await invoke("delete-pdf-bookmark", id);
};

export const ensurePdfIndex = async (params: {
  pdfId: number;
  resolvedPath: string;
  fileName: string;
  mainDbName: string;
  force?: boolean;
  password?: string;
  sourceVersion?: number;
}): Promise<PdfIndexStatus> => {
  return await invoke("pdf-index:ensure", params);
};

export const rebuildPdfIndex = async (params: {
  pdfId: number;
  resolvedPath: string;
  fileName: string;
  mainDbName: string;
  password?: string;
  sourceVersion?: number;
}): Promise<PdfIndexStatus> => {
  return await invoke("pdf-index:rebuild", params);
};

/** 批量查询索引状态；没有索引库的 PDF 不在结果里 */
export const getPdfIndexStatuses = async (params: {
  pdfIds: number[];
  mainDbName: string;
}): Promise<PdfIndexStatus[]> => {
  return await invoke("pdf-index:status-batch", params);
};

export const searchPdfContent = async (params: {
  pdfId: number;
  mainDbName: string;
  query: string;
  limit?: number;
}): Promise<PdfSearchResult[]> => {
  return await invoke("pdf-index:search", params);
};

export const getPdfDocumentInfo = async (params: {
  pdfId: number;
  mainDbName: string;
}): Promise<PdfDocumentInfo> => {
  return await invoke("pdf-index:document-info", params);
};

export const getPdfPageRangeContent = async (params: {
  pdfId: number;
  mainDbName: string;
  startPage: number;
  endPage: number;
}): Promise<PdfPageContent[]> => {
  return await invoke("pdf-index:page-range-content", params);
};

export const getPdfOutline = async (params: {
  pdfId: number;
  mainDbName: string;
}): Promise<PdfOutlineNode[]> => {
  return await invoke("pdf-index:outline", params);
};

export interface PdfBibMetadata {
  title: string | null;
  author: string | null;
  pubYear: number | null;
  venue: string | null;
  doi: string;
}

export type PdfLookupResult =
  | { ok: true; data: PdfBibMetadata }
  | { ok: false; code: "invalid" | "not-found" | "network" | "timeout"; message: string };

/** 按 DOI / arXiv 编号查书目（Crossref / arXiv），只读 */
export const lookupPdfIdentifier = async (identifier: string): Promise<PdfLookupResult> => {
  return await invoke("pdf:lookup-identifier", identifier);
};
