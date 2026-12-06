import type { DatabaseSyncProgress } from "@tau/shared/sync-progress";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import type { Descendant } from "slate";
import {
  type ImageBorderRadiusPreset,
  type ImageShadowPreset,
} from "@tau/editor/extensions/media/types";
import type { HighlightStyle } from "@tau/editor/extensions/text-formatting/types";
import type { CodeBlockDisplayDefaults } from "@tau/editor/extensions/code-block/types";

export interface DatabaseItem {
  name: string;
  version: number;
}

export interface BootstrapResponse {
  appDir: string;
  settingPath: string;
  activeDatabase: string;
  databases: DatabaseItem[];
  needsDatabase: boolean;
}

export interface DatabaseListResponse {
  activeDatabase: string;
  databases: DatabaseItem[];
}

export interface ActiveDatabaseResponse {
  activeDatabase: string;
  created: boolean;
}

export interface CardListItem {
  id: number;
  contentId: number;
  updateTime: number;
  tags: string[];
  excerpt: string;
  content: Descendant[];
}

export interface CardDetailResponse {
  id: number;
  contentId: number;
  createTime: number;
  updateTime: number;
  tags: string[];
  links: number[];
  content: Descendant[];
  count: number;
}

export interface ContentCardMeta {
  id: number;
  createTime: number;
  updateTime: number;
  tags: string[];
  links: number[];
}

export interface ContentDetailResponse {
  librarySourceId?: string | null;
  contracts?: ContentContractDictionary | null;
  revision?: string | null;
  documentId?: string | null;
  contentId: number;
  createTime: number;
  updateTime: number;
  content: Descendant[];
  count: number;
  card: ContentCardMeta | null;
}

export interface CardsOverviewResponse {
  total: number;
  page: number;
  pageSize: number;
  query: string;
  searchMode: "none" | "fts" | "like" | string;
  items: CardListItem[];
}

export type UnifiedSearchResultType =
  | "card"
  | "article"
  | "project-item"
  | "diary-daily"
  | "plugin-entity"
  | "flashcard"
  | "todo"
  | "calendar-event";

export interface PluginEntityMetadata {
  pluginId: string;
  kind: string;
  label: string;
  icon: string;
  createdAt: number;
}

export interface UnifiedSearchResult {
  pluginEntity?: PluginEntityMetadata | null;
  id: number;
  type: UnifiedSearchResultType | string;
  title: string;
  excerpt: string;
  contentId: number | null;
  updateTime: number;
  score: number;
  date: string | null;
  containerId: number | null;
  containerTitle: string | null;
}

export interface UnifiedSearchResponse {
  total: number;
  page: number;
  pageSize: number;
  query: string;
  searchMode: "none" | "fts" | "like" | string;
  items: UnifiedSearchResult[];
}

export interface CardsQueryState {
  query: string;
  page: number;
  pageSize: number;
}

/* ── 文章 ── */

export interface ArticleListItem {
  id: number;
  title: string;
  author: string | null;
  tags: string[];
  bannerBg: string;
  bannerPosition: string;
  isTop: boolean;
  contentId: number | null;
  count: number;
  createTime: number;
  updateTime: number;
  /** 后端生成的纯文本摘要（截断）；列表不返回正文，正文走 articleGet */
  excerpt: string;
}

/** 文章详情：列表字段 + 正文（articleGet / articleCreate / articleUpdate 的返回类型） */
export interface ArticleDetail extends ArticleListItem {
  content: Descendant[] | null;
}

export interface ArticleListResponse {
  items: ArticleListItem[];
  total: number;
}

/* ── 项目 ── */

export interface ProjectListResponse {
  items: Project[];
  total: number;
}

export interface Project {
  id: number;
  title: string;
  descText: string;
  children: number[];
  archived: boolean;
  pinned: boolean;
  createTime: number;
  updateTime: number;
  itemCount: number;
}

export type ProjectItemType =
  | "document"
  | "white-board"
  | "video-note"
  | "audio-note"
  | "web-view"
  | "table-view"
  | "pdf"
  | string;

export interface ProjectItem {
  id: number;
  title: string;
  tags?: string[];
  children: number[];
  parents: number[];
  projects: number[];
  projectItemType: ProjectItemType;
  refType: string;
  refId: number;
  contentId: number | null;
  count: number;
  createTime: number;
  updateTime: number;
}

/* ── 首页汇总统计 ── */

export interface HomeStats {
  articlesTotal: number;
  projectsTotal: number;
  projectDocumentsTotal: number;
}

export interface SyncVersionResponse {
  databaseName: string;
  localVersion: number;
  remoteVersion: number;
}

export interface SyncActionResponse {
  ok: boolean;
  code?: string | null;
  message: string;
  databaseName: string;
  localVersion: number;
  remoteVersion: number;
}

export type SyncProgress = DatabaseSyncProgress;

export type ResourceSyncStatus = "pending" | "syncing" | "synced" | "error";

export interface ResourceFileSyncStatus {
  syncStatus: ResourceSyncStatus;
  syncDirection: "upload" | "download" | null | string;
  fileSize: number | null;
  lastSyncTime: number | null;
  errorMessage: string | null;
  retryCount: number;
}

export interface ResourceSyncStatusFile {
  provider: string;
  config: Record<string, string>;
  lastSyncTime: number | null;
  files: Record<string, ResourceFileSyncStatus>;
}

export interface ResourceSyncProgress {
  totalFiles: number;
  processedFiles: number;
  currentFile: string | null;
  status: "idle" | "scanning" | "syncing" | "completed" | "error" | "cancelled";
  uploadCount: number;
  downloadCount: number;
  skippedCount: number;
  errorCount: number;
  startTime: number | null;
  errorMessage?: string | null;
  errorCode?: string | null;
}

export interface UploadTestResponse {
  url: string;
  /** 能否按返回地址直接读取，false 表示传上去了但文档里会裂图 */
  readable: boolean;
  elapsedMs: number;
}

export interface ResourceSyncActionResponse {
  ok: boolean;
  code?: string | null;
  message: string;
}

export interface SettingWriteResponse {
  ok: boolean;
  code?: string | null;
  message: string;
}

export interface DatabaseSchemaStatusResponse {
  databaseName: string;
  mainSchemaVersion: number;
  indexSchemaVersion: number;
  mainSchemaHash: string;
  indexSchemaHash: string;
  mainTableCount: number;
  indexTableCount: number;
}

export type DiaryType = "daily" | "weekly" | "monthly";

export interface DiaryWeatherMood {
  type: "emoji" | "image";
  value: string;
}

export interface DiarySegment {
  id: number;
  diaryId: number;
  contentId: number;
  createTime: number;
  updateTime: number;
  wordCount: number;
  content: Descendant[];
  /** 标签与具体片段绑定：一天的多条日记各自独立打标签（类朋友圈） */
  tags: string[];
}

export interface DiaryEntry {
  id: number;
  type: DiaryType;
  date: string;
  contentId: number | null;
  weather: DiaryWeatherMood | null;
  mood: DiaryWeatherMood | null;
  wordCount: number;
  createTime: number;
  updateTime: number;
  content: Descendant[];
  segments: DiarySegment[];
  tags: string[];
}

export interface DiaryListPayload {
  type?: DiaryType;
  limit?: number;
  offset?: number;
}

export interface DiaryUpsertPayload {
  contracts?: import("@tau/db-schema/content-contracts").ContentContractDictionary;
  type: DiaryType;
  date: string;
  content: Descendant[];
  weather?: DiaryWeatherMood | null;
  mood?: DiaryWeatherMood | null;
  segmentId?: number;
  newSegment?: boolean;
}

/** 日记标签库（diary_tag_settings）：筛选条与标签管理的数据源 */
export interface DiaryTagSetting {
  name: string;
  color: string;
  sort: number;
  createTime: number;
  updateTime: number;
}

// planned（计划任务）已退役，只为读取尚未经桌面转换的旧行保留；新建 / 改类型不再提供
export type TodoItemType = "normal" | "deadline" | "planned" | "recurring";
/** 可选的任务类型（类型选择器用） */
export const SELECTABLE_TODO_TYPES = ["normal", "deadline", "recurring"] as const;
export type TodoPriority = "none" | "low" | "medium" | "high";
export const TODO_PRIORITIES: readonly TodoPriority[] = ["none", "low", "medium", "high"];

/* ── 番茄专注（与桌面端 apps/desktop/src/types/pomodoro.ts 同构） ── */

export type PomodoroMode = "countdown" | "countup";

export type PomodoroStatus = "running" | "paused" | "completed" | "stopped" | "aborted";

export interface PomodoroPreset {
  id: number;
  name: string;
  mode: PomodoroMode;
  durationMin: number;
  sortOrder: number;
  archived: boolean;
  createTime: number;
  updateTime: number;
  /** 循环轮数；1 = 单次 */
  rounds: number;
  breakMin: number;
  /** 最后一轮后的长休息；0 = 不休息直接收组 */
  longBreakMin: number;
  /** 阶段到点自动进入下一阶段；false 时停住等确认 */
  autoAdvance: boolean;
}

export type PomodoroCycleSettings = Pick<
  PomodoroPreset,
  "rounds" | "breakMin" | "longBreakMin" | "autoAdvance"
>;

export type PomodoroPhase = "focus" | "break" | "long-break";

/** 循环预设运行中的阶段（含开始时的预设快照）；单次番茄没有这一项 */
export interface PomodoroCycleState {
  cycleId: number;
  rounds: number;
  round: number;
  phase: PomodoroPhase;
  focusMs: number;
  breakMs: number;
  longBreakMs: number;
  autoAdvance: boolean;
  waiting?: { next: PomodoroPhase };
}

export interface PomodoroPauseSpan {
  start: number;
  end?: number;
}

export interface PomodoroSession {
  id: number;
  presetId: number;
  startTime: number;
  endTime?: number | null;
  expectedMs?: number | null;
  focusMs: number;
  pauseTotalMs: number;
  pauseCount: number;
  pauses: PomodoroPauseSpan[];
  status: PomodoroStatus;
  createTime: number;
  updateTime: number;
  /** 已落库记录所属的组与轮次 */
  cycleId?: number | null;
  cycleRound?: number | null;
  /** 活动会话的循环阶段 */
  cycle?: PomodoroCycleState;
}

export interface PomodoroSummary {
  count: number;
  focusMs: number;
}

export interface PomodoroDailySummary {
  dayStart: number;
  count: number;
  focusMs: number;
}

export interface ListPomodoroSessionsPayload {
  presetId?: number;
  start?: number;
  end?: number;
  limit?: number;
  offset?: number;
}

export type TodoSystemGroupType = "all" | "inbox" | "normal" | "deadline" | "recurring" | null;

export type RecurrenceType = "daily" | "weekdays" | "weekly" | "monthly" | "yearly" | "custom";

export interface TodoGroup {
  id: number;
  title: string;
  color?: string | null;
  sortIndex: number;
  isArchived: boolean;
  isSystem: boolean;
  systemType: TodoSystemGroupType;
  createTime: number;
  updateTime: number;
}

export interface TodoRecurrence {
  segments?: import("@tau/shared/task-assistant").TaskRecurrenceSegment[];
  occurrenceState?: Record<string, import("@tau/shared/task-assistant").TaskOccurrenceState>;
  id: number;
  todoItemId: number;
  type: RecurrenceType;
  interval: number;
  weekdays?: number[] | null;
  monthDay?: number | null;
  yearMonth?: number | null;
  yearDay?: number | null;
  excludeHolidays: boolean;
  startDate: number;
  endDate?: number | null;
  maxOccurrences?: number | null;
  createTime: number;
  updateTime: number;
}

export interface TodoItem {
  id: number;
  groupId: number;
  parentId: number | null;
  title: string;
  type: TodoItemType;
  descriptionContentId?: number | null;
  descriptionContent?: Descendant[] | null;
  isCompleted: boolean;
  startAt?: number | null;
  dueAt?: number | null;
  remindBefore?: number | null;
  completedAt?: number | null;
  sortIndex: number;
  isArchived: boolean;
  createTime: number;
  updateTime: number;
  priority: TodoPriority;
  tags: string[];
  recurrence?: TodoRecurrence | null;
}

export interface TodoRecurrenceCompletion {
  id: number;
  recurrenceId: number;
  scheduledDate: number;
  completedAt?: number | null;
  skipped: boolean;
  createTime: number;
}

export interface TodoRecurrenceDay {
  recurrenceId: number;
  scheduledDate: number;
  originalScheduledDate: number;
  completedAt: number | null;
  skipped: boolean;
}

export interface TodoGroupStats {
  groupId: number;
  total: number;
  uncompleted: number;
  overdue: number;
}

export interface CreateTodoGroupPayload {
  title: string;
  color?: string | null;
  isSystem?: boolean;
  systemType?: TodoSystemGroupType;
}

export interface UpdateTodoGroupPayload {
  id: number;
  title?: string;
  color?: string | null;
  sortIndex?: number;
  isArchived?: boolean;
}

export interface ArchiveTodoGroupPayload {
  id: number;
  isArchived: boolean;
}

export interface ReorderTodoGroupsPayload {
  orderedIds: number[];
}

export interface ListTodoItemsPayload {
  groupId: number;
}

export interface ListTodoItemsByTypePayload {
  type: Exclude<TodoSystemGroupType, null>;
  includeArchived?: boolean;
}

export interface CreateTodoItemPayload {
  groupId: number;
  parentId?: number | null;
  title: string;
  type?: TodoItemType;
  description?: string;
  startAt?: number | null;
  dueAt?: number | null;
  remindBefore?: number | null;
  priority?: TodoPriority;
  tags?: string[];
}

export type CreateRelativePosition = "child" | "above" | "below";

export interface CreateTodoItemRelativePayload {
  refId: number;
  position: CreateRelativePosition;
  title: string;
  type?: TodoItemType;
  description?: string;
  startAt?: number | null;
  dueAt?: number | null;
  remindBefore?: number | null;
  priority?: TodoPriority;
  tags?: string[];
}

export interface UpdateTodoItemPayload {
  id: number;
  title?: string;
  type?: TodoItemType;
  descriptionContentId?: number | null;
  startAt?: number | null;
  dueAt?: number | null;
  remindBefore?: number | null;
  priority?: TodoPriority;
  tags?: string[];
}

export interface TodoBatchUndoSnapshotItem {
  id: number;
  action: "reschedule" | "setPriority" | "addTags" | "moveGroup";
  expectedFingerprint: string;
  dueAt: number | null;
  type: TodoItemType;
  priority: TodoPriority;
  groupId: number;
  tags: string[];
  parentId: number | null;
  sortIndex: number;
  reminders: number[];
}

export interface TodoBatchUpdatePayload {
  action: "reschedule" | "setPriority" | "addTags" | "moveGroup" | "delete" | "restoreSnapshot";
  ids?: number[];
  dueAt?: number | null;
  preserveTime?: boolean;
  priority?: TodoPriority;
  tags?: string[];
  groupId?: number;
  snapshot?: TodoBatchUndoSnapshotItem[];
}

export interface TodoBatchUpdateResult {
  updatedIds: number[];
  undoSnapshot: TodoBatchUndoSnapshotItem[];
}

export interface ToggleTodoCompletePayload {
  id: number;
  isCompleted: boolean;
}

export interface MoveAndReorderTodoItemPayload {
  id: number;
  toGroupId: number;
  toParentId: number | null;
  beforeId?: number;
  afterId?: number;
}

export interface CreateTodoRecurrencePayload {
  todoItemId: number;
  type: RecurrenceType;
  interval?: number;
  weekdays?: number[] | null;
  monthDay?: number | null;
  yearMonth?: number | null;
  yearDay?: number | null;
  excludeHolidays?: boolean;
  startDate: number;
  endDate?: number | null;
  maxOccurrences?: number | null;
}

export interface UpdateTodoRecurrencePayload {
  id: number;
  type?: RecurrenceType;
  interval?: number;
  weekdays?: number[] | null;
  monthDay?: number | null;
  yearMonth?: number | null;
  yearDay?: number | null;
  excludeHolidays?: boolean;
  startDate?: number;
  endDate?: number | null;
  maxOccurrences?: number | null;
}

export interface TTSModelSetting {
  id: string;
  label?: string;
}

export interface PluginTTSProviderSetting {
  id: string;
  name: string;
  pluginId: string;
  config: import("@tau/plugins").JsonValue;
  models: TTSModelSetting[];
}
export type TTSProviderSetting = PluginTTSProviderSetting;

export interface TTSUsageConfig {
  providerId: string;
  modelId: string;
  voiceId: string;
}

export type PluginTtsMutation =
  | { type: "create"; pluginId: string; name: string }
  | {
      type: "saveConfig";
      instanceId: string;
      pluginId: string;
      config: import("@tau/plugins").JsonValue;
      models: TTSModelSetting[];
    }
  | { type: "rename"; instanceId: string; name: string }
  | { type: "deleteAccount"; instanceId: string }
  | { type: "addModel"; instanceId: string; model: TTSModelSetting }
  | { type: "deleteModel"; instanceId: string; modelId: string }
  | { type: "select"; selection: TTSUsageConfig | null };

/** 页面可见的服务商：原生读取时删去 apiKey，只给出是否已填与末 4 位提示 */
export type MobileLlmProvider = Omit<import("@tau/ai/models").LLMProviderSetting, "apiKey"> & {
  configured?: boolean;
  keyHint?: string;
};

export type LlmFeatureKey = "chat" | "speechInputRefinement" | "flashcardGeneration";

export type AiSettingsMutation =
  | { kind: "upsertProvider"; provider: MobileLlmProvider; apiKey?: string }
  | { kind: "removeProvider"; providerId: string }
  | {
      kind: "assign";
      feature: LlmFeatureKey;
      model: import("@tau/ai/models").LLMUsageConfigV2 | null;
    }
  | { kind: "setSpeechRefinement"; style: "light" | "paragraphs" };

export interface AiSettingsSnapshot {
  llmProviders: MobileLlmProvider[];
  llmUsageSettings: Partial<Record<string, import("@tau/ai/models").LLMUsageConfigV2 | null>>;
  speechInput?: import("@tau/asr").SpeechInputSetting;
}

export interface ImageProviderConfig {
  id: string;
  name: string;
  pluginId: string;
  modelId: string;
  config: import("@tau/plugins").JsonValue;
}

export interface ImageGenerationSetting {
  currentProviderId: string;
  providers: ImageProviderConfig[];
}

export type ImageSettingsMutation =
  | { type: "save"; provider: ImageProviderConfig }
  | { type: "delete"; id: string }
  | { type: "select"; id: string; expectedProvider: ImageProviderConfig | null };

/** 用户添加的远程 MCP：页面只看到请求头名称，值由原生保存 */
export interface CustomMcpServer {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  headerNames: string[];
}

export type CustomMcpServersMutation =
  | {
      kind: "upsert";
      server: { id: string; name: string; url: string };
      /** 省略时沿用已保存的请求头；传入时整体替换 */
      headers?: Record<string, string>;
    }
  | { kind: "remove"; id: string }
  | { kind: "setEnabled"; id: string; enabled: boolean };

export interface SettingCompat {
  language?: import("@tau/shared/language").LanguagePreference;
  imageGeneration?: ImageGenerationSetting;
  mcpServers?: CustomMcpServer[];
  speechInput?: import("@tau/asr").SpeechInputSetting;
  llmProviders?: MobileLlmProvider[];
  llmUsageSettings?: AiSettingsSnapshot["llmUsageSettings"];
  ttsProviders?: TTSProviderSetting[];
  ttsUsageSettings?: {
    default: TTSUsageConfig | null;
  };
  database: {
    active: string;
    databases: DatabaseItem[];
  };
  imageBed: {
    active: string;
    enableCompression: boolean;
    local: { path: string };
    plugin?: { id: string; configurations: Record<string, import("@tau/plugins").JsonValue> };
  };
  sync: {
    active: string;
    checkUpdateOnLaunch?: boolean;
    largeFileThresholdMB?: number;
    plugin?: { id: string; configurations: Record<string, import("@tau/plugins").JsonValue> };
  };

  /** 外观类设置（与桌面端 setting.json 的 appearance 节同构）：image 为图片渲染默认外观；
   *  highlight.style 为背景高亮笔触（缺省平涂）；codeBlock 为代码块未单独设置时的显示方式；
   *  readingFont 为移动端正文字体 id（本机设置，缺省 system） */
  appearance?: {
    image?: {
      borderRadius?: ImageBorderRadiusPreset;
      shadow?: ImageShadowPreset | boolean;
    };
    highlight?: {
      style?: HighlightStyle;
    };
    codeBlock?: CodeBlockDisplayDefaults;
    readingFont?: string;
    [key: string]: unknown;
  };
  /** 提醒偏好（本机）：新建事项的默认提醒、稍后提醒间隔、前台横幅；见 features/reminders/settings */
  reminders?: {
    todo?: number[];
    event?: number[];
    allDay?: number[];
    snoozeMinutes?: number;
    foregroundBanner?: boolean;
  };
  /** 移动端编辑器偏好：openMode 为打开已有文档时的初始状态，缺省为 read（阅读态） */
  editor?: {
    openMode?: "read" | "edit";
  };
  /** 协作设置：展示昵称（服务器固定为默认协作服务器，协作常开） */
  collaboration?: {
    nickname?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** 本地内容与协作房间的绑定记录（与桌面端 collaboration_bindings 同字段） */
export interface CollaborationBinding {
  contentId: number;
  contentCreatedAt: number;
  serverUrl: string;
  documentId: string;
  sourceType?: string | null;
  sourceId?: number | null;
  sourceTitle?: string | null;
}

/** 外部应用打开的 Markdown 文件（title 为不含扩展名的文件名） */
export interface IncomingMarkdownFile {
  title: string;
  markdown: string;
}

export interface LargeFileCandidate {
  name: string;
  direction: "upload" | "download";
  size: number;
}

export interface ResourceSyncPlan {
  thresholdMb: number;
  normalUploadCount: number;
  normalDownloadCount: number;
  normalTotalBytes: number;
  largePending: LargeFileCandidate[];
}

export interface LocalLargeScanResult {
  thresholdMb: number;
  normalUploadCount: number;
  normalTotalBytes: number;
  largePending: LargeFileCandidate[];
}

export interface ResourceSyncBlacklistItem {
  id: number;
  fileName: string;
  createTime: number;
  updateTime: number;
}

export interface LocalSkipDownloadItem {
  fileName: string;
  fileSize?: number | null;
  updatedAt: number;
}

export interface ResourceSyncStartOptions {
  approvedLargeFiles?: string[];
  largeFileThresholdMb?: number;
}

export type MissingResourceReason =
  | "present"
  | "upload-excluded"
  | "download-skipped"
  | "not-downloaded"
  | "missing";

export interface MissingResourceInfo {
  fileName: string;
  reason: MissingResourceReason;
  fileSize?: number | null;
  canDownload: boolean;
}
