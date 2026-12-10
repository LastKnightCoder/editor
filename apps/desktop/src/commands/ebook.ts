import { invoke } from "@/electron";
import { currentCommandScope, getDatabaseConnection } from "@/services/command-context";

const invokeEbookIndex = <T>(channel: string, params: { mainDbName: string }) => {
  const scope = currentCommandScope();
  if (
    scope?.databaseName &&
    scope.databaseName.replace(/\.db$/, "") !== params.mainDbName.replace(/\.db$/, "")
  )
    throw new Error("电子书索引目标与命令所属资料库不一致");
  const connectionId =
    scope?.databaseName?.replace(/\.db$/, "") === params.mainDbName.replace(/\.db$/, "")
      ? scope.connectionId
      : getDatabaseConnection(params.mainDbName)?.connectionId;
  return invoke<T>(channel, { ...params, connectionId });
};
import type {
  CreateEbookAnnotation,
  CreateEbookBookmark,
  Ebook,
  EbookAnnotation,
  EbookBookmark,
  EbookChapterContent,
  EbookCreateInput,
  EbookDocumentInfo,
  EbookImportResult,
  EbookIndexSearchResult,
  EbookIndexStatus,
  EbookLibraryItem,
  EbookMetaPatch,
  EbookOutlineNode,
  EbookParseOptionsUpdate,
  EbookReadingStatus,
  EbookRelatedItems,
} from "@/types";

export const createEbook = async (input: EbookCreateInput): Promise<Ebook> =>
  await invoke("ebook:create", input);

export const importEbook = async (input: EbookCreateInput): Promise<EbookImportResult> =>
  await invoke("ebook:import", input);

export const getEbookById = async (id: number): Promise<Ebook | null> =>
  await invoke("ebook:get-by-id", id);

export const getEbookList = async (): Promise<Ebook[]> => await invoke("ebook:list");

export const getEbookLibrary = async (): Promise<EbookLibraryItem[]> =>
  await invoke("ebook:library");

export const updateEbookFile = async (patch: {
  id: number;
  isLocal?: boolean;
  fileName?: string;
  filePath?: string;
  remoteUrl?: string;
}): Promise<Ebook> => await invoke("ebook:update-file", patch);

/** 更新每本书固化的格式解析参数（如 TXT 编码与分章规则），会推进 update_time 触发阅读器重载 */
export const updateEbookParseOptions = async (params: EbookParseOptionsUpdate): Promise<Ebook> =>
  await invoke("ebook:update-parse-options", params);

export const removeEbook = async (id: number): Promise<number> => await invoke("ebook:delete", id);

export const recordEbookOpen = async (id: number): Promise<EbookReadingStatus | null> =>
  await invoke("ebook:record-open", id);

export const recordEbookProgress = async (request: {
  id: number;
  sourceUpdateTime?: number;
  cfi?: string | null;
  chapterTitle?: string | null;
  progress: number;
  chapterCount?: number | null;
  atEnd?: boolean;
  linearChapterCount?: number;
}): Promise<EbookReadingStatus | null> => await invoke("ebook:record-progress", request);

export const patchEbookMeta = async (id: number, patch: EbookMetaPatch): Promise<Ebook> =>
  await invoke("ebook:patch-meta", { id, patch });

export interface EbookBatchUpdateInput {
  ids: number[];
  addTags?: string[];
  removeTags?: string[];
  readingStatus?: EbookReadingStatus | "unarchive";
}

export const batchUpdateEbooks = async (
  input: EbookBatchUpdateInput
): Promise<{ updatedIds: number[]; skippedIds: number[] }> =>
  await invoke("ebook:batch-update", input);

/** 跨 pdfs + ebooks 双表原子重命名层级标签 */
export const renameUnifiedEbookTag = async (
  from: string,
  to: string
): Promise<{ affected: number; affectedPdfs: number; affectedEbooks: number }> =>
  await invoke("ebook:rename-tag", { from, to });

/** 跨 pdfs + ebooks 双表原子删除层级标签 */
export const deleteUnifiedEbookTag = async (
  tag: string
): Promise<{ affected: number; affectedPdfs: number; affectedEbooks: number }> =>
  await invoke("ebook:delete-tag", { tag });

export const findEbooksByHash = async (
  hashes: string[]
): Promise<Array<{ hash: string; id: number }>> => await invoke("ebook:find-by-hash", { hashes });

export const saveEbookCover = async (
  id: number,
  image: Uint8Array,
  ext = ".jpg"
): Promise<void> => {
  await invoke("ebook:save-cover", id, image, ext);
};

export const getEbookRelated = async (bookId: number): Promise<EbookRelatedItems> =>
  await invoke("ebook:list-related", bookId);

export const addEbookAnnotation = async (input: CreateEbookAnnotation): Promise<EbookAnnotation> =>
  await invoke("ebook:add-annotation", input);

export const updateEbookAnnotation = async (
  annotation: EbookAnnotation
): Promise<EbookAnnotation> => await invoke("ebook:update-annotation", annotation);

export const getEbookAnnotations = async (bookId: number): Promise<EbookAnnotation[]> =>
  await invoke("ebook:get-annotations", bookId);

export const removeEbookAnnotation = async (id: number): Promise<number> =>
  await invoke("ebook:delete-annotation", id);

export const addEbookBookmark = async (input: CreateEbookBookmark): Promise<EbookBookmark> =>
  await invoke("ebook:add-bookmark", input);

export const getEbookBookmarks = async (bookId: number): Promise<EbookBookmark[]> =>
  await invoke("ebook:get-bookmarks", bookId);

export const removeEbookBookmark = async (id: number): Promise<number> =>
  await invoke("ebook:delete-bookmark", id);

export const ensureEbookIndex = async (params: {
  bookId: number;
  mainDbName: string;
  resolvedPath?: string;
}): Promise<EbookIndexStatus> => await invokeEbookIndex("ebook-index:ensure", params);

export const rebuildEbookIndex = async (params: {
  bookId: number;
  mainDbName: string;
  resolvedPath?: string;
}): Promise<EbookIndexStatus> => await invokeEbookIndex("ebook-index:rebuild", params);

export const getEbookIndexStatus = async (params: {
  bookId: number;
  mainDbName: string;
}): Promise<EbookIndexStatus> => await invokeEbookIndex("ebook-index:status", params);

export const getEbookIndexStatuses = async (params: {
  bookIds: number[];
  mainDbName: string;
}): Promise<Record<number, EbookIndexStatus>> =>
  await invokeEbookIndex("ebook-index:statuses", params);

export const getEbookDocumentInfo = async (params: {
  bookId: number;
  mainDbName: string;
}): Promise<EbookDocumentInfo> => await invokeEbookIndex("ebook-index:document-info", params);

export const getEbookOutline = async (params: {
  bookId: number;
  mainDbName: string;
}): Promise<EbookOutlineNode[]> => await invokeEbookIndex("ebook-index:outline", params);

export const readEbookChapters = async (params: {
  bookId: number;
  mainDbName: string;
  startChapter: number;
  endChapter: number;
  charOffset?: number;
  maxChars?: number;
}): Promise<EbookChapterContent[]> => await invokeEbookIndex("ebook-index:read-chapters", params);

export const searchEbookContent = async (params: {
  bookId: number;
  mainDbName: string;
  query: string;
  limit?: number;
}): Promise<EbookIndexSearchResult[]> => await invokeEbookIndex("ebook-index:search", params);
