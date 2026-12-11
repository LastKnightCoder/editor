/**
 * 浏览器伴读扩展 ↔ 桌面主进程的协议（`ws://127.0.0.1:<port>/browser`）。
 *
 * 帧沿用 JSON-RPC 信封（JsonRpcRequest / JsonRpcResponse / JsonRpcNotification，见 {@link RpcFrame}）；
 * 连接是对等的：扩展发请求给桌面，桌面也会反向请求扩展执行页面工具（{@link COMPANION_METHODS.pageTool}）。
 *
 * 握手：连接后扩展的第一帧必须是 `hello`（已配对）或 `pair.request`（首次），否则桌面关闭连接。
 * 之后每个方法按授予的 scope 校验，见 {@link METHOD_SCOPES}。
 */
import type { AiRunEventNotification, AiRunStartParams } from "../chat-core/aiRunProtocol";
import type { ChatSessionMessage } from "../chat-core/messages";

export const BROWSER_COMPANION_PATH = "/browser";
/** 扩展与桌面的单帧传输容量，包含信封、正文和附件。 */
export const COMPANION_MAX_FRAME_BYTES = 64 * 1024 * 1024;
/** 仅唤起桌面主窗口，连接与授权仍走本机 WebSocket。 */
export const BROWSER_COMPANION_DEEP_LINK = "tau://browser-companion";
/** 「Tau 伴读」在 Chrome 应用商店的详情页（Edge 也可从这里安装） */
export const BROWSER_COMPANION_STORE_URL =
  "https://chromewebstore.google.com/detail/mbdcbomgaodigplfofojigpeompcjlni";
/** 桌面本地服务固定端口（跨应用契约，桌面 server 模块同值） */
export const BROWSER_COMPANION_PORT = 24678;
/** 握手首帧必须在此时间内到达 */
export const HANDSHAKE_TIMEOUT_MS = 3000;

export const COMPANION_SCOPES = ["chat", "annotations", "notes", "tools"] as const;
export type CompanionScope = (typeof COMPANION_SCOPES)[number];
/** 配对时必需的权限；tools（对话里使用 Tau 的工具）可选，授权弹窗里默认勾选 */
export const REQUIRED_SCOPES: readonly CompanionScope[] = ["chat", "annotations", "notes"];

export const COMPANION_METHODS = {
  // 握手（扩展 → 桌面）
  hello: "hello",
  pairRequest: "pair.request",
  // 握手（桌面 → 扩展，通知）
  pairGranted: "pair.granted",
  pairDenied: "pair.denied",
  ready: "ready",
  revoked: "revoked",
  // 对话
  runStart: "ai.run.start",
  runAbort: "ai.run.abort",
  runState: "ai.run.state",
  runApprove: "ai.run.approve",
  runAnswer: "ai.run.answer",
  runEvent: "ai.run.event",
  chatHistory: "chat.history",
  /** 列出某网页下的全部对话（按最近活动降序） */
  chatSessions: "chat.sessions",
  /** 按 id 读某段对话 */
  chatSession: "chat.session",
  /** 删除某段对话 */
  chatDelete: "chat.delete",
  /** 在 Tau 里打开这段网页对话（看完整的工具卡片） */
  chatOpen: "chat.open",
  modelsList: "models.list",
  // 页面工具（桌面 → 扩展，请求）
  pageTool: "page.tool",
  // 标注与笔记
  annotationsList: "annotations.list",
  annotationsSync: "annotations.sync",
  annotationsToCard: "annotations.toCard",
  flashcardsDecks: "flashcards.decks",
  flashcardsCreate: "flashcards.create",
  noteSave: "note.save",
  noteOpen: "note.open",
  /** 某网页已保存的笔记卡片（跨端回显）与最近卡片标签建议 */
  noteContext: "note.context",
  // 整页剪藏
  clipTargets: "clip.targets",
  clipUploadImage: "clip.uploadImage",
  clipStart: "clip.start",
  clipEvent: "clip.event",
  clipOpen: "clip.open",
  // 在线 PDF 与视频送到 Tau
  pdfInspect: "pdf.inspect",
  pdfImport: "pdf.import",
  pdfOpen: "pdf.open",
  videoInspect: "video.inspect",
  videoImport: "video.import",
  videoOpen: "video.open",
  pluginsOpen: "plugins.open",
  // 多页面批量送入 Notebook
  notebookList: "notebook.list",
  notebookBatchImport: "notebook.batchImport",
  // 伴读库（跨页面的管理视角）
  libraryPages: "library.pages",
  librarySites: "library.sites",
  libraryFeed: "library.feed",
  libraryRename: "library.rename",
  libraryNotes: "library.notes",
  // 外观（桌面 → 扩展，通知）
  appearanceChanged: "appearance.changed",
} as const;

/** 每个扩展可调方法需要的 scope；不在表里的方法一律拒绝 */
export const METHOD_SCOPES: Readonly<Record<string, CompanionScope>> = {
  [COMPANION_METHODS.runStart]: "chat",
  [COMPANION_METHODS.runAbort]: "chat",
  [COMPANION_METHODS.runState]: "chat",
  [COMPANION_METHODS.runApprove]: "chat",
  [COMPANION_METHODS.runAnswer]: "chat",
  [COMPANION_METHODS.chatHistory]: "chat",
  [COMPANION_METHODS.chatSessions]: "chat",
  [COMPANION_METHODS.chatSession]: "chat",
  [COMPANION_METHODS.chatDelete]: "chat",
  [COMPANION_METHODS.chatOpen]: "chat",
  [COMPANION_METHODS.modelsList]: "chat",
  [COMPANION_METHODS.annotationsList]: "annotations",
  [COMPANION_METHODS.annotationsSync]: "annotations",
  [COMPANION_METHODS.annotationsToCard]: "notes",
  [COMPANION_METHODS.flashcardsDecks]: "notes",
  [COMPANION_METHODS.flashcardsCreate]: "notes",
  [COMPANION_METHODS.libraryPages]: "annotations",
  [COMPANION_METHODS.librarySites]: "annotations",
  [COMPANION_METHODS.libraryFeed]: "annotations",
  [COMPANION_METHODS.libraryRename]: "annotations",
  [COMPANION_METHODS.libraryNotes]: "notes",
  [COMPANION_METHODS.noteSave]: "notes",
  [COMPANION_METHODS.noteOpen]: "notes",
  [COMPANION_METHODS.noteContext]: "notes",
  [COMPANION_METHODS.clipTargets]: "notes",
  [COMPANION_METHODS.clipUploadImage]: "notes",
  [COMPANION_METHODS.clipStart]: "notes",
  [COMPANION_METHODS.clipOpen]: "notes",
  [COMPANION_METHODS.pdfInspect]: "notes",
  [COMPANION_METHODS.pdfImport]: "notes",
  [COMPANION_METHODS.pdfOpen]: "notes",
  [COMPANION_METHODS.videoInspect]: "notes",
  [COMPANION_METHODS.videoImport]: "notes",
  [COMPANION_METHODS.videoOpen]: "notes",
  [COMPANION_METHODS.pluginsOpen]: "notes",
  [COMPANION_METHODS.notebookList]: "notes",
  [COMPANION_METHODS.notebookBatchImport]: "notes",
};

export const RPC_FRAME = {
  request: "JsonRpcRequest",
  response: "JsonRpcResponse",
  notification: "JsonRpcNotification",
} as const;

export type RpcFrame =
  | {
      type: typeof RPC_FRAME.request;
      id: string;
      method: string;
      params?: unknown;
    }
  | {
      type: typeof RPC_FRAME.response;
      id: string;
      method: string;
      result?: unknown;
      error?: { code: number; message: string } | null;
    }
  | { type: typeof RPC_FRAME.notification; method: string; data?: unknown };

/** 解析一帧；不是合法信封返回 null（对端不可信，不抛） */
export const parseRpcFrame = (raw: string): RpcFrame | null => {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const frame = value as Record<string, unknown>;
  if (typeof frame.method !== "string") return null;
  if (frame.type === RPC_FRAME.notification) return frame as RpcFrame;
  if (typeof frame.id !== "string") return null;
  if (frame.type === RPC_FRAME.request || frame.type === RPC_FRAME.response) {
    return frame as RpcFrame;
  }
  return null;
};

// ———————— 握手 ————————

export interface ClientInfo {
  /** 浏览器名称（Chrome / Edge / Arc / Firefox…） */
  browser: string;
  /** 操作系统 */
  os: string;
  /** 扩展版本 */
  version: string;
}

export interface HelloParams {
  clientId: string;
  token: string;
  info: ClientInfo;
}

export interface PairRequestParams {
  clientId: string;
  info: ClientInfo;
  /** 扩展随机数（hex），与桌面随机数共同推导校验码 */
  nonce: string;
}

/** pair.request 的结果：pending 时带桌面随机数，扩展据此算出校验码并等待 pair.granted / pair.denied */
export type PairRequestResult =
  | { status: "pending"; nonce: string }
  | { status: "closed" }
  | { status: "throttled"; retryAt: number };

export interface PairGrantedData {
  token: string;
  scopes: CompanionScope[];
}

export interface PairDeniedData {
  reason: "denied";
}

export type HelloRejectReason = "unknown-client" | "bad-token";

export interface AppearanceData {
  /** 宿主已解析的界面语言；旧宿主未提供时由扩展跟随浏览器。 */
  locale?: string;
  theme: string;
  mode: "light" | "dark";
}

export const COMPANION_CAPABILITIES = ["chat.images"] as const;
export type CompanionCapability = (typeof COMPANION_CAPABILITIES)[number];

export interface ReadyData {
  scopes: CompanionScope[];
  appVersion: string;
  appearance: AppearanceData;
  /** 宿主支持的扩展 RPC 方法清单；旧版 Tau 不返回该字段 */
  methods?: string[];
  /** 宿主支持的附加能力标记；旧版 Tau 不返回该字段 */
  capabilities?: CompanionCapability[];
}

// ———————— 对话 ————————

/** 扩展发起一轮对话：显式区分首次落盘和继续已有会话 */
export type CompanionRunStartParams = AiRunStartParams & {
  session: { id: string; pageUrl: string };
  sessionMode?: "create" | "continue";
  model?: { providerId: string; modelId: string };
};

export type CompanionRunStartResult = { runId: string } | { missingSession: true };

export type CompanionRunEventNotification = AiRunEventNotification & {
  /** 草稿首轮结束时，由桌面确认会话文件是否已落盘 */
  sessionSaved?: boolean;
};

/** 某个页面最近一次对话（没有则 sessionId 为 null） */
export interface ChatHistoryResult {
  sessionId: string | null;
  messages: ChatSessionMessage[];
}

/** 一个网页下的一段对话（标题取 pi 会话名或首条用户消息） */
export interface ChatSessionSummary {
  id: string;
  title: string;
  createTime: number;
  updateTime: number;
  messageCount: number;
}

export interface ModelOption {
  providerId: string;
  modelId: string;
  label: string;
  isDefault: boolean;
}

export interface PageToolParams {
  /** 发起这轮对话的页面，扩展据此找到对应标签页 */
  pageUrl: string;
  name: string;
  args: unknown;
}

export interface PageToolResult {
  content: string;
}

// ———————— 标注与笔记 ————————

/** 网页标注的锚点：W3C Web Annotation 的 TextQuote + TextPosition 选择器组合，外加块级提示 */
export interface WebAnchor {
  quote: { exact: string; prefix: string; suffix: string };
  /** 正文纯文本中的字符偏移 */
  position: { start: number; end: number };
}

export const HIGHLIGHT_COLORS = ["yellow", "green", "blue", "purple", "red"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export interface WebAnnotation {
  id: string;
  color: HighlightColor;
  text: string;
  note: string;
  anchor: WebAnchor | null;
  createdAt: number;
  /** 若该条摘录已转为卡片，回显最新且仍存在的卡片 ID（只读展示，同步时忽略） */
  cardId?: number;
  /** 本页详情使用的全部存活衍生卡片，最新在前 */
  cardIds?: number[];
  connectionId?: string;
}

export interface AnnotationToCardParams {
  url: string;
  title?: string;
  annotationId: string;
  connectionId?: string;
  /** 点击时看到的原文与批注，用于检出过期快照 */
  text?: string;
  note?: string;
}

export interface AnnotationToCardResult {
  connectionId: string;
  cardId: number;
}

export interface AnnotationsSyncParams {
  url: string;
  title: string;
  items: WebAnnotation[];
}

/** 页面笔记存为一张新卡片：正文是编辑器原生数据（Slate 节点），桌面在末尾附上来源链接 */
export interface NoteSaveParams {
  url: string;
  title: string;
  content: unknown[];
  /** 可选轻量归档标签（支持层级标签如 `架构/本地优先`） */
  tags?: string[];
  /** 是否置顶 */
  isTop?: boolean;
}

export interface NoteSaveResult {
  cardId: number;
  connectionId: string;
  tags: string[];
  isTop: boolean;
  savedAt: number;
}

/** 某网页通过页面笔记存成的一张卡片（来自 Tau 谱系回显） */
export interface NoteSavedCard {
  cardId: number;
  preview: string;
  tags: string[];
  isTop: boolean;
  savedAt: number;
  updatedAt: number;
  connectionId?: string;
}

export interface NoteContextParams {
  url: string;
}

export interface NoteContextResult {
  connectionId: string;
  cards: NoteSavedCard[];
  recentTags: string[];
}

export interface LibraryNotePage {
  url: string;
  host: string;
  title: string;
  updatedAt: number;
  cards: NoteSavedCard[];
}

export interface LibraryNotesResult {
  connectionId: string;
  items: LibraryNotePage[];
}

// ———————— 整页剪藏 ————————

export const CLIP_TARGETS = ["project", "article", "card", "notebook"] as const;
export type ClipTargetKind = (typeof CLIP_TARGETS)[number];

export const CLIP_ENGINES = ["llm", "smart"] as const;
export type ClipEngine = (typeof CLIP_ENGINES)[number];
export const CLIP_IMAGE_MAX_BYTES = 16 * 1024 * 1024;

export interface ClipProjectParentOption {
  id: number;
  title: string;
  /** 相对项目根的缩进深度（0 起） */
  depth: number;
}

export interface ClipProjectOption {
  id: number;
  title: string;
  itemCount: number;
  webCount: number;
  lastOpenTime: number | null;
  parents: ClipProjectParentOption[];
}

export interface ClipNotebookOption {
  id: number;
  title: string;
  resourceCount: number;
  updateTime: number;
}

/** 该网页已归档到 Tau 的一条真实记录（只返回目标实体仍存在的记录） */
export interface ClipArchiveRecord {
  connectionId?: string;
  target: ClipTargetKind;
  /** project: projectItemId; article: articleId; card: cardId; notebook: resourceId */
  entityId: number;
  /** project: projectId; notebook: notebookId */
  containerId?: number;
  containerTitle?: string;
  title: string;
  engine?: ClipEngine;
  translated?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ClipTargetsParams {
  url: string;
}

export interface ClipTargetsResult {
  contextId: string;
  tasks: ClipEventNotification[];
  hasLlmModel: boolean;
  llmModelLabel?: string;
  projects: ClipProjectOption[];
  notebooks: ClipNotebookOption[];
  articleTags: string[];
  cardTags: string[];
  archives: ClipArchiveRecord[];
}

export interface ClipUploadImageParams {
  contextId: string;
  dataBase64: string;
  mimeType: string;
  fileName: string;
}

export interface ClipUploadImageResult {
  url: string;
}

export interface ClipAnnotationSnapshot {
  color: HighlightColor;
  text: string;
  note: string;
}

export interface ClipStartParams {
  contextId: string;
  taskId: string;
  url: string;
  title: string;
  html: string;
  target: ClipTargetKind;
  engine: ClipEngine;
  translateToChinese?: boolean;
  projectId?: number;
  parentProjectItemId?: number;
  notebookId?: number;
  tags?: string[];
  updateEntityId?: number;
  annotations?: ClipAnnotationSnapshot[];
  noteNodes?: unknown[];
  imageMap?: Record<string, string>;
}

export type ClipStartResult =
  | { status: "done"; archive: ClipArchiveRecord }
  | { status: "running"; taskId: string };

export type ClipEventNotification =
  | {
      taskId: string;
      url: string;
      type: "progress";
      chars: number;
      target?: ClipTargetKind;
      translated?: boolean;
    }
  | { taskId: string; url: string; type: "done"; archive: ClipArchiveRecord }
  | { taskId: string; url: string; type: "error"; error: string; cancelled?: boolean };

export interface ClipOpenParams {
  connectionId?: string;
  target: ClipTargetKind;
  entityId: number;
  containerId?: number;
  contextId?: string;
}

// ———————— 伴读库 ————————

/** 单次分页的条数上限 */
export const LIBRARY_PAGE_LIMIT = 100;

export const LIBRARY_SORTS = ["recent", "oldest", "most", "title"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

/** 一个网页的汇总：title 是显示名（用户起的名优先），pageTitle 是网页自己的标题 */
export interface WebPageSummary {
  url: string;
  host: string;
  title: string;
  pageTitle: string;
  renamed: boolean;
  /** 未删除的标注数 */
  count: number;
  /** 带批注的标注数 */
  noted: number;
  colors: Partial<Record<HighlightColor, number>>;
  /** 最近一条标注的时间；没有标注时为页面记录的更新时间 */
  lastTime: number;
  /** 该页已归档到 Tau 的记录（项目网页 / 文章 / 卡片 / Notebook） */
  archives?: ClipArchiveRecord[];
}

export interface LibraryPagesParams {
  offset: number;
  limit: number;
  sort: LibrarySort;
  /** 匹配显示名、URL，或该页任一条标注的原文 / 批注 */
  query?: string;
  host?: string;
  /** 只取这一页（页面键） */
  url?: string;
  /** 只要带批注的页面 */
  noted?: boolean;
  /** 只要已剪藏归档的页面 */
  archived?: boolean;
}

export interface LibraryList<T> {
  items: T[];
  total: number;
}

export interface LibrarySite {
  host: string;
  /** 该站点有标注的页面数 */
  count: number;
}

/** 跨页面平铺的标注，按时间倒序 */
export interface LibraryFeedParams {
  offset: number;
  limit: number;
  color?: HighlightColor;
  noted?: boolean;
  query?: string;
}

export interface LibraryFeedItem extends WebAnnotation {
  url: string;
  /** 所在页面的显示名 */
  title: string;
}

/** title 为空串即恢复网页自己的标题 */
export interface LibraryRenameParams {
  url: string;
  title: string;
}

/** 从 Tau 打开网页划线时附在 URL 上的 hash（桌面 excerpt 同值） */
export const WEB_HIGHLIGHT_HASH = "tau-hl";

// ———————— 在线 PDF 与视频送到 Tau ————————

/** 扩展端下载 PDF 副本经本机 WebSocket 传给 Tau 的单文件字节上限（Base64 后低于 64MB 帧上限） */
export const PDF_UPLOAD_MAX_BYTES = 40 * 1024 * 1024;

export type PdfImportMode = "remote" | "upload";

export interface PdfExistingRecord {
  id: number;
  fileName: string;
  isLocal: boolean;
  pageCount: number | null;
  lastPage: number | null;
  annotationCount: number;
  tags: string[];
}

export interface PdfInspectParams {
  url: string;
}

export interface PdfInspectResult {
  connectionId: string;
  existing: PdfExistingRecord | null;
  recentTags: string[];
}

export interface PdfImportParams {
  url: string;
  connectionId: string;
  fileName?: string;
  mode?: PdfImportMode;
  /** mode === "upload" 时携带 PDF 原文 Base64（扩展以浏览器登录态拉取） */
  dataBase64?: string;
  tags?: string[];
}

export interface PdfImportResult {
  pdfId: number;
  connectionId: string;
  fileName: string;
  isLocal: boolean;
}

export interface PdfOpenParams {
  pdfId: number;
  connectionId?: string;
}

export interface VideoExistingRecord {
  videoNoteId: number;
  projectId: number;
  itemId: number;
  projectTitle: string;
  title: string;
  noteCount: number;
}

export interface VideoInspectParams {
  url: string;
}

export interface VideoInspectResult {
  connectionId: string;
  provider: { id: string; name: string } | null;
  providerError?: string;
  isDirectVideo: boolean;
  projects: ClipProjectOption[];
  existing: VideoExistingRecord[];
}

export interface VideoImportParams {
  url: string;
  connectionId: string;
  title?: string;
  projectId: number;
  parentProjectItemId?: number;
  /** 可选同步本页页面笔记（编辑器原生 Slate 节点）为视频笔记正文 */
  noteNodes?: unknown[];
  noteTitle?: string;
}

export interface VideoImportResult {
  videoNoteId: number;
  projectId: number;
  itemId: number;
  connectionId: string;
  title: string;
}

export interface VideoOpenParams {
  projectId: number;
  itemId: number;
  connectionId?: string;
}

export interface PluginsOpenParams {
  tab?: string;
}

// ———————— 多页面调研批量送入 Notebook ————————

export interface NotebookListResult {
  connectionId: string;
  notebooks: ClipNotebookOption[];
}

export interface NotebookBatchImportPage {
  url: string;
  title?: string;
  /** 可选正文 Markdown（例如当前打开标签页的实时正文）；缺省时由桌面用已同步标注与来源拼装 */
  markdown?: string;
}

export interface NotebookBatchImportParams {
  connectionId?: string;
  /** 写入已有 Notebook；与 newNotebookTitle 二选一 */
  notebookId?: number;
  /** 新建 Notebook 标题；与 notebookId 二选一 */
  newNotebookTitle?: string;
  pages: NotebookBatchImportPage[];
  openInTau?: boolean;
}

export interface NotebookBatchImportResult {
  notebookId: number;
  connectionId: string;
  title: string;
  importedCount: number;
  created: boolean;
}

// ———————— 伴读划词直制闪卡 ————————

export interface CompanionFlashcardDeck {
  id: number;
  name: string;
  path: string;
  emoji: string;
}

export interface CompanionFlashcardCreateParams {
  connectionId: string;
  deckId?: number;
  mode?: "cloze" | "qa" | "reversible";
  text: string;
  contextText?: string;
  answer?: string;
  url: string;
  title: string;
}

export interface CompanionFlashcardCreateResult {
  connectionId: string;
  cardId: number;
  deckId: number;
  deckName: string;
  createdCount?: number;
}

export interface CompanionFlashcardDecksResult {
  connectionId: string;
  decks: CompanionFlashcardDeck[];
}
