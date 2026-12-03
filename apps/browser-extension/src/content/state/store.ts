import { create } from "zustand";
import type {
  AiRunApprovalRequest,
  AiRunQuestionRequest,
  ChatSessionMessage,
} from "@tau/shared/chat-core";
import type {
  ChatSessionSummary,
  ClipArchiveRecord,
  ClipTargetKind,
  ClipTargetsResult,
  HighlightColor,
  ModelOption,
  WebAnnotation,
} from "@tau/shared/browser-companion";
import type { ConnectionStatus, OpenPageOption } from "../../shared/messages";
import { DEFAULT_READING_PREFS, type ReadingPrefs } from "../../shared/reading-prefs";

export interface AttachedImage {
  dataUrl: string;
  mimeType: string;
  alt: string;
  url: string;
  bytes: number;
}

export type PanelTab = "chat" | "annotations" | "note";
export type QuickKind = "explain" | "translate" | "summarize";

export interface Rect {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
  height: number;
}

export const toRect = (rect: DOMRect | Rect): Rect => ({
  top: rect.top,
  left: rect.left,
  bottom: rect.bottom,
  right: rect.right,
  width: rect.width,
  height: rect.height,
});

/** 选中的文字（新选区或点中的已有标注） */
export interface SelectionTarget {
  rect: Rect;
  text: string;
  /** 已有标注：工具条换成换色 / 批注 / 删除 */
  annotationId: string | null;
  /** 选区所在段落编号（问 AI 时带上，便于引用） */
  block: number | null;
}

export interface QuoteContext {
  text: string;
  block: number | null;
}

export type ChatIssue =
  | { kind: "busy" | "session-missing" | "answer-failed" | "ask-failed" }
  | { kind: "diagnostic"; cause: unknown };

export interface QuickBubble {
  kind: QuickKind;
  quote: QuoteContext;
  rect: Rect;
  runId: string | null;
  text: string;
  status: "streaming" | "done" | "error";
  error?: ChatIssue;
}

export interface ChatState {
  loaded: boolean;
  sessionId: string;
  sessionSaved: boolean;
  messages: ChatSessionMessage[];
  /** 本页的全部对话（历史下拉用；打开下拉或 load 时刷新） */
  sessions: ChatSessionSummary[];
  runId: string | null;
  error: ChatIssue | null;
  quote: QuoteContext | null;
  attachedImage: AttachedImage | null;
  comparePages: OpenPageOption[];
  usePage: boolean;
  useAnnotations: boolean;
  models: ModelOption[];
  model: ModelOption | null;
  /** Tau 推来的等待项（工具审批、ask-question），按 toolCallId 对应到工具行 */
  approvals: AiRunApprovalRequest[];
  questions: AiRunQuestionRequest[];
}

export interface ClipState {
  submitting: boolean;
  open: boolean;
  picking: boolean;
  regionLabel: string | null;
  wordCount: number;
  imageCount: number;
  author: string;
  hasDraftNote: boolean;
  loading: boolean;
  targets: ClipTargetsResult | null;
  unsupported: boolean;
  error: string | null;
  uploading: { done: number; total: number } | null;
  running: {
    taskId: string;
    chars: number;
    target: ClipTargetKind;
    translated: boolean;
  } | null;
  lastArchive: ClipArchiveRecord | null;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastNotice {
  message: string;
  action?: ToastAction;
}

export interface CompanionState {
  status: ConnectionStatus;
  /** 当前页面地址（SPA 路由变化时更新） */
  pageUrl: string;
  panelOpen: boolean;
  tab: PanelTab;
  side: "left" | "right";
  /** 悬浮球中心离视口顶部的比例（0–1），按站点记忆 */
  orbRatio: number;
  hiddenOnSite: boolean;
  muteSelection: boolean;
  readingPrefs: ReadingPrefs;
  coachSeen: boolean;
  annotations: WebAnnotation[];
  /** 页面上找不到原文的标注 id */
  unlocated: string[];
  filter: HighlightColor | null;
  notedOnly: boolean;
  converting: string[];
  appending: boolean;
  selection: SelectionTarget | null;
  editingNoteId: string | null;
  pinnedNoteId: string | null;
  hoverNoteId: string | null;
  bubble: QuickBubble | null;
  chat: ChatState;
  clip: ClipState;
  handoffView: "pdf" | "video" | null;
  toast: ToastNotice | null;
  /** 滚动 / 尺寸 / DOM 变化后递增，页边标记据此重算位置 */
  layoutVersion: number;
}

export const initialClip = (): ClipState => ({
  submitting: false,
  open: false,
  picking: false,
  regionLabel: null,
  wordCount: 0,
  imageCount: 0,
  author: "",
  hasDraftNote: false,
  loading: false,
  targets: null,
  unsupported: false,
  error: null,
  uploading: null,
  running: null,
  lastArchive: null,
});

export const initialChat = (sessionId: string): ChatState => ({
  loaded: false,
  sessionId,
  sessionSaved: false,
  messages: [],
  sessions: [],
  runId: null,
  error: null,
  quote: null,
  attachedImage: null,
  comparePages: [],
  usePage: true,
  useAnnotations: false,
  models: [],
  model: null,
  approvals: [],
  questions: [],
});

export const useCompanion = create<CompanionState>()(() => ({
  status: { state: "unpaired" },
  pageUrl: "",
  panelOpen: false,
  tab: "chat",
  side: "right",
  orbRatio: 0.62,
  hiddenOnSite: false,
  muteSelection: false,
  readingPrefs: { ...DEFAULT_READING_PREFS },
  coachSeen: true,
  annotations: [],
  unlocated: [],
  filter: null,
  notedOnly: false,
  converting: [],
  appending: false,
  selection: null,
  editingNoteId: null,
  pinnedNoteId: null,
  hoverNoteId: null,
  bubble: null,
  chat: initialChat(""),
  clip: initialClip(),
  handoffView: null,
  toast: null,
  layoutVersion: 0,
}));

export const setState = useCompanion.setState;
export const getState = useCompanion.getState;

export const patchChat = (patch: Partial<ChatState> | ((chat: ChatState) => Partial<ChatState>)) =>
  setState(state => ({
    chat: { ...state.chat, ...(typeof patch === "function" ? patch(state.chat) : patch) },
  }));

export const patchClip = (patch: Partial<ClipState> | ((clip: ClipState) => Partial<ClipState>)) =>
  setState(state => ({
    clip: { ...state.clip, ...(typeof patch === "function" ? patch(state.clip) : patch) },
  }));

export const showToast = (message: string, action?: ToastAction) =>
  setState({ toast: { message, action } });
