import type { OnlineVideoMetaInfo } from "./online-video";
import type { MaterialRef } from "@/entity/material";

export const MAX_TOOL_READ_CHARS = 12_000;

export type VLResourceType =
  | "pdf"
  | "audio"
  | "video"
  | "image"
  | "doc"
  | "docx"
  | "ppt"
  | "pptx"
  | "xls"
  | "xlsx"
  | "txt"
  | "md"
  | "html"
  | "other";

const HOST_SOURCE_TYPES = new Set(["local", "remote", "note", "material"]);

/** 宿主自有来源之外的 source_type 即在线视频提供方插件 ID，source_meta_info 为其视频元数据。 */
export type VLResourceSourceType =
  | "local" // 本地上传
  | "remote" // 远程 URL
  | "note" // 来自已有笔记
  | "material" // 外部材料快照（问题立项时带入的摘录 / PDF 标注 / 剪藏）
  | (string & Record<never, never>);

export const isOnlineVideoSourceType = (type: string): boolean => !HOST_SOURCE_TYPES.has(type);

export interface RemoteSourceMeta {
  url: string;
  title?: string;
}

export interface NoteSourceMeta {
  contentId: number; // 原笔记内容 ID
  type: string; // 笔记类型 (card/article/project-item 等)
  title: string; // 原笔记标题
  originalId: number; // 原笔记 ID
}

/** 外部材料资源：索引时按 refs 解析成一份 Markdown */
export interface MaterialSourceMeta {
  title: string;
  refs: MaterialRef[];
}

/** PDF 原件绑定元信息：与全局 pdfs 表共享实体与高亮/批注 */
export interface PdfResourceMeta {
  pdfId: number;
  linkedFrom?: "library" | "upload" | "lazy";
}

export type VLResourceSourceMeta =
  | OnlineVideoMetaInfo
  | RemoteSourceMeta
  | NoteSourceMeta
  | MaterialSourceMeta
  | PdfResourceMeta;

/**
 * 任务进度（chunk 拆分 / embedding 批次）
 */
export interface TaskProgress {
  total: number; // 总任务数
  completed: number; // 已完成
  failed: number; // 失败数
  inProgress: number; // 进行中
}

export interface VLResourceTaskStatus {
  taskId: string;
  resourceId: number;
  projectId: number;
  mainDbName: string;
  status: VLResourceStatus | "embedding" | "cancelled";
  resourceName?: string;
  error?: string;
  /** 失败原因是本地转录资源未下载 */
  needsAssets?: boolean;
}

export interface VLResourceFailure {
  error: string;
  needsAssets?: boolean;
}

export interface VLResourceProcessingStatus {
  status: VLResourceTaskStatus["status"] | null;
  taskProgress?: TaskProgress;
  error?: string;
  needsAssets?: boolean;
}

export type VLResourceStatus =
  | "pending" // 待处理：markdown_path 为空
  | "downloading" // 下载中：正在下载远程视频（内存队列状态）
  | "transcribing" // 转录中：正在转录音视频（内存队列状态）
  | "converting" // 转换中：正在执行 MarkItDown 转换（内存队列状态）
  | "optimizing_transcript" // 断句优化中：正在进行转录断句优化（内存队列状态）
  | "indexing" // 索引中：正在执行 FTS/Vec 索引（内存队列状态）
  | "completed" // 已完成：Markdown 文件存在 且 索引记录存在
  | "need_download" // 需要下载：远程视频本地缓存不存在
  | "need_convert" // 需要转换：markdown_path 有值但文件不存在
  | "need_index" // 需要索引：Markdown 文件存在但索引记录不存在
  | "failed"; // 失败：执行过程中出错（内存队列状态）

/**
 * Vibe Learning 资源（数据库记录）
 */
export interface VLResource {
  id: number;
  projectId: number;
  sortIndex: number;
  createTime: number;
  updateTime: number;
  name: string;
  originalPath: string; // 原始资源路径（云端 URL）
  markdownPath: string | null; // 转换后 Markdown 文件相对路径
  resourceType: VLResourceType;
  fileSize: number | null;
  duration: number | null; // 音视频时长（秒）
  sourceType: VLResourceSourceType | null; // 资源来源类型
  sourceMetaInfo: string | null; // 来源元信息（JSON 字符串）
  transcriptSegments?: Array<{
    text: string;
    start: number;
    end: number;
  }> | null; // 转录字幕 segments（带时间戳）
}

export interface CreateVLResource {
  projectId: number;
  name: string;
  originalPath: string;
  resourceType: VLResourceType;
  fileSize?: number;
  duration?: number;
  sourceType?: VLResourceSourceType;
  sourceMetaInfo?: string;
}

export interface UpdateVLResource {
  originalPath?: string;
  id: number;
  name?: string;
  markdownPath?: string | null;
  fileSize?: number;
  duration?: number;
  sourceMetaInfo?: string | null;
}

export type VLIndexTaskType =
  | "full" // 完整处理：下载 + 转换 + 索引
  | "convert_only" // 仅转换：下载 + 转换（不索引）
  | "index_only"; // 仅索引：已有 Markdown，只需索引

export type VLIndexTaskStatus =
  | "pending"
  | "converting"
  | "optimizing_transcript"
  | "indexing"
  | "completed"
  | "failed";

export interface VLIndexTask {
  resourceId: number;
  projectId: number;
  mainDbName: string;
  originalPath: string;
  markdownPath?: string;
  type: VLIndexTaskType;
  status: VLIndexTaskStatus;
  retryCount: number;
  error?: string;
}

export interface VLStatusChangeEvent {
  resourceId: number;
  status: VLResourceStatus;
  error?: string;
}

export interface VLSearchResult {
  resourceId: number;
  resourceName: string;
  content: string;
  displayContent?: string;
  searchContent?: string;
  score: number;
  chunkIndex?: number;
  chunkLevel?: "resource" | "passage";
  chunkStartLine?: number;
  chunkEndLine?: number;
  startOffset?: number;
  endOffset?: number;
  charCount?: number;
  headingPath?: string;
  evidenceScore?: number;
  whyMatched?: string;
  rrfScore?: number;
}

export interface VLResourceOutlineSection {
  level: number;
  title: string;
  headingPath: string;
  startLine: number;
  endLine: number;
  charCount: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
}

export interface VLResourceOutlineItem {
  resourceId: number;
  resourceName: string;
  resourceType: string;
  totalLines: number;
  totalChars: number;
  mode: "headings" | "transcript" | "segments";
  sections: VLResourceOutlineSection[];
  truncated?: boolean;
  nextSection?: number;
  summary?: string;
  keywords?: string[];
}

export interface VLResourceCardSummary {
  resourceId: number;
  summary?: string;
  keywords?: string[];
  totalLines?: number;
  totalChars?: number;
}

export interface VLProjectUpgradeResourceStatus {
  resourceId: number;
  name: string;
  resourceType: string;
  ready: boolean;
  indexUpToDate: boolean;
  hasCard: boolean;
  activePhase?: "indexing" | "card" | "queued";
}

export interface VLProjectUpgradeStatus {
  currentIndexVersion: number;
  embeddingModel: string | null;
  cardModel: {
    modelId: string;
    slot: "contentMetadata" | "chat";
  } | null;
  resources: VLProjectUpgradeResourceStatus[];
  batch: VLProjectUpgradeBatch | null;
}

export type VLUpgradePhase = "queued" | "indexing" | "card" | "completed" | "failed" | "cancelled";

export interface VLProjectUpgradeBatch {
  id: string;
  mainDbName: string;
  projectId: number;
  revision: number;
  resources: Array<{ resourceId: number; name: string; phase: VLUpgradePhase }>;
}

export interface VLProjectUpgradeRequest {
  projectId: number;
  mainDbName: string;
  indexResourceIds: number[];
  cardResourceIds: number[];
  forceCardRefresh?: boolean;
}

export interface VLProjectUpgradeResult {
  queuedIndexIds: number[];
  queuedCardOnlyIds: number[];
  skippedIds: number[];
  batch: VLProjectUpgradeBatch | null;
}

export interface VLProjectUpgradeCancelRequest {
  projectId: number;
  mainDbName: string;
  batchId: string;
}

export interface VLProjectUpgradeCancelResult {
  cancelledIndexCount: number;
  cancelledCardCount: number;
}

export interface VLSearchParams {
  projectId: number;
  mainDbName: string;
  query: string;
  limit?: number;
}

export type VLNoteType =
  | "note"
  | "outline"
  | "highlights"
  | "article"
  | "mindmap"
  | "ppt"
  | "report";

export interface VLNote {
  id: number;
  projectId: number;
  contentId: number;
  title: string;
  type: VLNoteType;
  createTime: number;
  updateTime: number;
}

export interface CreateVLNote {
  projectId: number;
  contentId: number;
  title: string;
  type?: VLNoteType;
}

export interface UpdateVLNote {
  id: number;
  title?: string;
}

/** 带资料新建 Notebook 的计划：笔记资源、合并为一份的摘录与 PDF 标注、各成一份的剪藏 */
export interface NotebookNotePlan {
  contentId: number;
  title: string;
  /** 来源类型，记在资源元数据里：card / article / project-item / plugin-entity 等 */
  noteType: string;
  originalId: number;
}

export interface NotebookPlan {
  notes: NotebookNotePlan[];
  excerpts: MaterialRef[];
  clips: Array<{ ref: MaterialRef; title: string }>;
  /** 不能带入的条目数（没有对应资源类型的内容，以及已删除的） */
  skipped: number;
}
