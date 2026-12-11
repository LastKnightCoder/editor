import type { TodoReminderAnchor } from "@tau/shared/reminders";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { countTextWords } from "@tau/db-schema/content-metrics";
import { mobileContentMetrics, mobileContentPlugins } from "../app/plugins/content";
import type { SettingCompat } from "../types";
import { activeDatabase, databaseGeneration } from "./database-runtime";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { TodoRecurrenceDay } from "../types";
import type {
  ActiveDatabaseResponse,
  ArchiveTodoGroupPayload,
  BootstrapResponse,
  CardDetailResponse,
  CreateTodoGroupPayload,
  CreateTodoItemPayload,
  CreateTodoItemRelativePayload,
  CreateTodoRecurrencePayload,
  ContentDetailResponse,
  CardsOverviewResponse,
  UnifiedSearchResponse,
  CollaborationBinding,
  DatabaseItem,
  DatabaseListResponse,
  DiaryEntry,
  HomeStats,
  DiaryListPayload,
  DiaryTagSetting,
  DiaryUpsertPayload,
  DiaryWeatherMood,
  ListPomodoroSessionsPayload,
  ListTodoItemsPayload,
  ListTodoItemsByTypePayload,
  MoveAndReorderTodoItemPayload,
  ArticleDetail,
  IncomingMarkdownFile,
  ArticleListResponse,
  Project,
  ProjectItem,
  ProjectListResponse,
  ReorderTodoGroupsPayload,
  ResourceSyncActionResponse,
  ResourceSyncProgress,
  ResourceSyncStatusFile,
  SettingWriteResponse,
  SyncActionResponse,
  SyncProgress,
  SyncVersionResponse,
  UploadTestResponse,
  PomodoroDailySummary,
  PomodoroCycleSettings,
  PomodoroMode,
  PomodoroPreset,
  PomodoroSession,
  PomodoroSummary,
  TodoGroup,
  TodoGroupStats,
  TodoItem,
  TodoRecurrence,
  TodoRecurrenceCompletion,
  TodoBatchUpdatePayload,
  TodoBatchUpdateResult,
  ToggleTodoCompletePayload,
  UpdateTodoGroupPayload,
  UpdateTodoItemPayload,
  UpdateTodoRecurrencePayload,
} from "../types";
import type {
  Flashcard,
  FlashcardBuryResult,
  FlashcardDeck,
  FlashcardDiagnosisReport,
  FlashcardDifficulty,
  FlashcardPlanCard,
  FlashcardProgressSnapshot,
  FlashcardRescheduleResult,
  FlashcardResetProgressResult,
  FlashcardRetentionStats,
  FlashcardReviewDayStats,
  FlashcardReviewRating,
  FlashcardReviewResult,
  FlashcardScheduleConfig,
  FlashcardStatus,
  FlashcardTodayUsage,
  FlashcardType,
  FlashcardUndoReviewPayload,
  FlashcardUndoReviewResult,
} from "../features/flashcard/types";
import type {
  Calendar,
  CalendarEvent,
  CreateCalendarEventInput,
  UpdateCalendarEventInput,
} from "../features/calendar/types";
import { logPerf } from "../utils/perf";
import { invalidateCalendarAfterMutation } from "../features/calendar/cache";
import { notifyReminderSourceChanged, publishReminderChange } from "../features/reminders/changes";
import type { ContextEntity, EntityContext, PendingRefBatch } from "../features/context/types";
import { databaseReplacementState } from "./database-runtime";
import {
  assertContentWriteContext,
  captureContentWriteContext,
  type ContentWriteContext,
} from "./content-write-context";
import { trackLibraryRequest } from "./ipc-requests";

// 云端元数据和共享资源账本不持有主库连接，不参与数据库替换前的排空。
const LIBRARY_INDEPENDENT_COMMANDS = new Set(["sync_check_versions", "resource_sync_refresh"]);

// IPC 计时包装：诊断卡顿时看每条命令的真实耗时（连接复用前后对比也靠它）
function trackedInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (
    databaseReplacementState().active &&
    cmd !== "set_active_database" &&
    /^(create|update|delete|remove|insert|move|reorder|archive|restore|toggle|complete|set|clear|save|batch)_/.test(
      cmd
    )
  )
    return Promise.reject(new Error("DATABASE_REPLACED: 当前库正在恢复"));
  const start = performance.now();
  const task = invoke<T>(cmd, args)
    .then(result => {
      invalidateCalendarAfterMutation(cmd);
      notifyReminderSourceChanged(cmd);
      return result;
    })
    .finally(() => {
      logPerf("ipc", cmd, performance.now() - start);
    });
  return LIBRARY_INDEPENDENT_COMMANDS.has(cmd) ? task : trackLibraryRequest(task, cmd);
}

// 传递时区身份，Rust 按目标日期解析偏移，覆盖历史和未来的夏令时。
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const SYNC_CHECK_TIMEOUT_MS = 35_000;
// 卡片链路被 DB 写锁卡住时 invoke 可能永不返回（见冒烟报告 R2），
// 关闭/保存流程会随之永久挂起——超时兜底让用户可重试而非卡死
const CARD_INVOKE_TIMEOUT_MS = 8_000;

function withCardTimeout<T>(promise: Promise<T>, action: string): Promise<T> {
  return withTimeout(
    promise,
    CARD_INVOKE_TIMEOUT_MS,
    `CARD_INVOKE_TIMEOUT: ${action}超时（${CARD_INVOKE_TIMEOUT_MS / 1000} 秒），请重试`
  );
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  });
}

type RawDiaryEntry = Omit<DiaryEntry, "weather" | "mood" | "content"> & {
  weather?: string | DiaryWeatherMood | null;
  mood?: string | DiaryWeatherMood | null;
  content?: unknown;
};

function parseDiaryWeatherMood(raw: unknown): DiaryWeatherMood | null {
  if (raw == null) {
    return null;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as DiaryWeatherMood;
      if (
        parsed &&
        (parsed.type === "emoji" || parsed.type === "image") &&
        typeof parsed.value === "string"
      ) {
        return parsed;
      }
    } catch {
      return null;
    }
    return null;
  }
  if (
    typeof raw === "object" &&
    raw !== null &&
    ((raw as DiaryWeatherMood).type === "emoji" || (raw as DiaryWeatherMood).type === "image") &&
    typeof (raw as DiaryWeatherMood).value === "string"
  ) {
    return raw as DiaryWeatherMood;
  }
  return null;
}

function normalizeDiaryEntry(raw: RawDiaryEntry): DiaryEntry {
  return {
    ...raw,
    weather: parseDiaryWeatherMood(raw.weather),
    mood: parseDiaryWeatherMood(raw.mood),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    segments: (raw.segments ?? []).map(segment => ({
      ...segment,
      content: Array.isArray(segment.content) ? segment.content : [],
      tags: Array.isArray(segment.tags) ? segment.tags : [],
    })),
    content: Array.isArray(raw.content) ? (raw.content as DiaryEntry["content"]) : [],
  };
}

// Android WebView 首次加载期间，最早的 invoke 可能被 IPC 层直接丢弃（既不 resolve 也不 reject），
// 首启引导若不重试会永久卡死在初始化；后续 IPC 就绪后重试即可正常返回。
const BOOTSTRAP_TIMEOUT_MS = 8_000;
let bootstrapInFlight: Promise<BootstrapResponse> | null = null;

function runBootstrap(): Promise<BootstrapResponse> {
  const request = trackedInvoke<BootstrapResponse>("bootstrap_app");
  return withTimeout(
    request,
    BOOTSTRAP_TIMEOUT_MS,
    `BOOTSTRAP_TIMEOUT: 引导超时（${BOOTSTRAP_TIMEOUT_MS / 1000} 秒），请重试`
  );
}

export function bootstrapApp(): Promise<BootstrapResponse> {
  if (!bootstrapInFlight) {
    bootstrapInFlight = runBootstrap().finally(() => {
      bootstrapInFlight = null;
    });
  }
  return bootstrapInFlight;
}

export function readSettingJson() {
  return trackedInvoke<string>("read_setting_json");
}

export function writeSettingJson(payload: string) {
  return trackedInvoke<SettingWriteResponse>("write_setting_json", { payload });
}

export function listDatabases() {
  return trackedInvoke<DatabaseListResponse>("list_databases");
}

/** 当前激活数据库文件大小（字节，含 WAL/SHM） */
export function getActiveDatabaseSize() {
  return trackedInvoke<number>("get_active_database_size");
}

export function createDatabase(name: string) {
  return trackedInvoke<DatabaseItem>("create_database", { name });
}

export function setActiveDatabase(name: string) {
  return trackedInvoke<ActiveDatabaseResponse>("set_active_database", { name });
}

export function getCardsOverview(params: { page: number; pageSize: number; query?: string }) {
  return withCardTimeout(
    trackedInvoke<CardsOverviewResponse>("get_cards_overview", params),
    "读取卡片列表"
  );
}

export function searchAllContent(params: {
  query: string;
  page?: number;
  pageSize?: number;
  types?: string[];
  pluginEntityKinds?: readonly { pluginId: string; kind: string }[];
}) {
  return withCardTimeout(
    trackedInvoke<UnifiedSearchResponse>("search_all_content", params),
    "搜索内容"
  );
}

export function getCardDetail(id: number) {
  return withCardTimeout(
    trackedInvoke<CardDetailResponse>("get_card_detail", { id }),
    "读取卡片详情"
  );
}

export function getContentDetail(contentId: number) {
  return trackedInvoke<ContentDetailResponse>("get_content_detail", { contentId });
}

async function prepareCreatedContent(
  content: readonly unknown[],
  contracts?: ContentContractDictionary
) {
  const { getMobileContentKit } = await import("./editorKit");
  const catalog = await mobileContentPlugins.prepareEditorContracts(
    getMobileContentKit().extensions
  );
  return catalog.createDocument(content as import("slate").Descendant[], contracts);
}

export async function createQuickCard(params: {
  content: unknown[];
  count: number;
  contracts?: ContentContractDictionary;
}) {
  const value = await prepareCreatedContent(params.content, params.contracts);
  // 创建是非幂等操作：超时只代表放弃等待，后端事务可能仍会提交，
  // 引导用户确认而非盲目重试，避免产生重复卡片
  return withTimeout(
    trackedInvoke<CardDetailResponse>("create_quick_card", {
      payload: { ...params, ...value, count: mobileContentMetrics.count(value.content) },
    }),
    CARD_INVOKE_TIMEOUT_MS,
    `CARD_INVOKE_TIMEOUT: 创建卡片超时（${CARD_INVOKE_TIMEOUT_MS / 1000} 秒），请返回列表确认是否已创建，勿直接重试`
  );
}

export async function updateContent(params: {
  writeContext?: ContentWriteContext;
  contentId: number;
  content: unknown[];
  count: number;
  contracts?: ContentContractDictionary;
  expectedRevision?: string;
  expectedDocumentId?: string;
  expectedSourceId?: string;
}) {
  const context = params.writeContext ?? (await captureContentWriteContext());
  assertContentWriteContext(context);
  return withCardTimeout(
    trackedInvoke<ContentDetailResponse>("update_content", {
      payload: {
        ...params,
        expectedGeneration: context.generation,
        expectedDatabaseName: context.database || undefined,
        count: mobileContentMetrics.count(params.content),
      },
    }),
    "保存卡片内容"
  );
}

export function updateCardTags(params: { id: number; tags: string[] }) {
  return withCardTimeout(
    trackedInvoke<CardDetailResponse>("update_card_tags", {
      payload: params,
    }),
    "更新卡片标签"
  );
}

export function updateCardLinks(params: { id: number; links: number[] }) {
  return withCardTimeout(
    trackedInvoke<CardDetailResponse>("update_card_links", {
      payload: params,
    }),
    "更新卡片关联"
  );
}

export function entityContextGet(kind: string, id: number) {
  return trackedInvoke<EntityContext>("entity_context_get", { kind, id });
}

export function entityContextResolveEntities(refs: Array<{ kind: string; id: number }>) {
  return trackedInvoke<Array<ContextEntity | null>>("entity_context_resolve_entities", {
    payload: { refs },
  });
}

export function entityRefsPending(limit: number) {
  return trackedInvoke<PendingRefBatch>("entity_refs_pending", { limit });
}

export function entityRefsApply(payload: {
  database: string;
  generation: string;
  applied: Array<{
    contentId: number;
    updateTime: number;
    refs: Array<{
      dstKind: string;
      dstId: number;
      dstContentId: number | null;
      snippetBefore: string;
      snippetLabel: string;
      snippetAfter: string;
      srcBlock: number;
    }>;
  }>;
  removed: number[];
}) {
  return trackedInvoke<void>("entity_refs_apply", { payload });
}

export function deleteCard(id: number) {
  return withCardTimeout(trackedInvoke<number>("delete_card", { id }), "删除卡片");
}

export async function createContent(params: {
  content: unknown[];
  count?: number;
  contracts?: ContentContractDictionary;
}) {
  const document = await prepareCreatedContent(params.content, params.contracts);
  return trackedInvoke<number>("create_content", {
    payload: { ...params, ...document, count: mobileContentMetrics.count(document.content) },
  });
}

export function diaryListEntries(payload?: DiaryListPayload) {
  const call = payload
    ? trackedInvoke<RawDiaryEntry[]>("diary_list_entries", { payload })
    : trackedInvoke<RawDiaryEntry[]>("diary_list_entries");
  return call.then(rows => rows.map(normalizeDiaryEntry));
}

export async function diaryUpsertEntry(payload: DiaryUpsertPayload) {
  const document = await prepareCreatedContent(payload.content, payload.contracts);
  return trackedInvoke<RawDiaryEntry>("diary_upsert_entry", {
    payload: { ...payload, ...document, wordCount: mobileContentMetrics.count(document.content) },
  }).then(normalizeDiaryEntry);
}

/** 删除日记片段；返回 null 表示该日记已无片段、后端连空壳 entry 一起删掉了 */
export function diaryDeleteSegment(diaryId: number, segmentId: number) {
  return trackedInvoke<RawDiaryEntry | null>("diary_delete_segment", {
    payload: { diaryId, segmentId },
  }).then(raw => (raw ? normalizeDiaryEntry(raw) : null));
}

export function diaryGetTagSettings() {
  return trackedInvoke<DiaryTagSetting[]>("diary_get_tag_settings");
}

export function diaryUpsertTagSetting(payload: { name: string; color: string }) {
  return trackedInvoke<DiaryTagSetting[]>("diary_upsert_tag_setting", { payload });
}

export function diaryRenameTagSetting(payload: { name: string; newName: string }) {
  return trackedInvoke<DiaryTagSetting[]>("diary_rename_tag_setting", { payload });
}

export function diaryDeleteTagSetting(name: string) {
  return trackedInvoke<DiaryTagSetting[]>("diary_delete_tag_setting", {
    payload: { name },
  });
}

// 标签按片段更新（产品设计：标签与具体 segment 绑定，一天多条日记互不影响）
export function diaryUpdateTags(payload: { segmentId: number; tags: string[] }) {
  return trackedInvoke<RawDiaryEntry>("diary_update_tags", { payload }).then(normalizeDiaryEntry);
}

export function todoListGroups() {
  return trackedInvoke<TodoGroup[]>("todo_list_groups");
}

export function todoGetSystemGroups() {
  return trackedInvoke<TodoGroup[]>("todo_get_system_groups");
}

export function todoCreateGroup(payload: CreateTodoGroupPayload) {
  return trackedInvoke<TodoGroup>("todo_create_group", { payload });
}

export function todoUpdateGroup(payload: UpdateTodoGroupPayload) {
  return trackedInvoke<TodoGroup>("todo_update_group", { payload });
}

export function todoArchiveGroup(payload: ArchiveTodoGroupPayload) {
  return trackedInvoke<number>("todo_archive_group", { payload });
}

export function todoReorderGroups(payload: ReorderTodoGroupsPayload) {
  return trackedInvoke<number>("todo_reorder_groups", { payload });
}

export function todoGetGroupStats() {
  return trackedInvoke<TodoGroupStats[]>("todo_get_group_stats");
}

export function todoGetSystemGroupStats() {
  return trackedInvoke<TodoGroupStats[]>("todo_get_system_group_stats");
}

export function todoListItems(payload: ListTodoItemsPayload) {
  return trackedInvoke<TodoItem[]>("todo_list_items", { payload }).then(withAssistantItems);
}

export function todoListItemsByType(payload: ListTodoItemsByTypePayload) {
  return trackedInvoke<TodoItem[]>("todo_list_items_by_type", { payload }).then(withAssistantItems);
}

export async function todoGetItemById(id: number): Promise<TodoItem | null> {
  const item = await trackedInvoke<TodoItem | null>("todo_get_item_by_id", {
    payload: { id },
  });
  if (!item) return null;
  const [enriched] = await withAssistantItems([item]);
  return enriched ?? item;
}

async function withAssistantItems(items: TodoItem[]): Promise<TodoItem[]> {
  const ids = items.filter(item => item.recurrence).map(item => item.id);
  const states: Record<string, Pick<TodoRecurrence, "segments" | "occurrenceState">> = {};
  for (let offset = 0; offset < ids.length; offset += 500)
    Object.assign(
      states,
      await trackedInvoke<typeof states>("todo_get_assistant_states", {
        ids: ids.slice(offset, offset + 500),
      })
    );
  return items.map(item =>
    item.recurrence
      ? { ...item, recurrence: { ...item.recurrence, ...states[String(item.id)] } }
      : item
  );
}

export async function todoCreateItem(payload: CreateTodoItemPayload) {
  const { activeDatabase: databaseName } = await listDatabases();
  const { description, ...input } = payload;
  const document = description?.trim()
    ? await prepareCreatedContent([
        { type: "paragraph", children: [{ type: "formatted", text: description }] },
      ])
    : undefined;
  return trackedInvoke<TodoItem>("todo_create_item", {
    databaseName,
    payload: {
      ...input,
      descriptionContent: document?.content,
      contracts: document?.contracts,
      descriptionCount: countTextWords(description ?? ""),
    },
    timeZone: localTimeZone(),
  });
}

export async function todoCreateItemRelative(payload: CreateTodoItemRelativePayload) {
  const { activeDatabase: databaseName } = await listDatabases();
  const { description, ...input } = payload;
  const document = description?.trim()
    ? await prepareCreatedContent([
        { type: "paragraph", children: [{ type: "formatted", text: description }] },
      ])
    : undefined;
  return trackedInvoke<TodoItem>("todo_create_item_relative", {
    databaseName,
    payload: {
      ...input,
      descriptionContent: document?.content,
      contracts: document?.contracts,
      descriptionCount: countTextWords(description ?? ""),
    },
    timeZone: localTimeZone(),
  });
}

export function todoUpdateItem(payload: UpdateTodoItemPayload) {
  return trackedInvoke<TodoItem>("todo_update_item", {
    payload,
    timeZone: localTimeZone(),
  });
}

export async function todoBatchContext() {
  const databaseName = activeDatabase();
  const replacement = databaseReplacementState(databaseName);
  if (!databaseName || replacement.active) throw new Error("DATABASE_REPLACED");
  const generation = await databaseGeneration(databaseName);
  if (databaseReplacementState(databaseName).version !== replacement.version)
    throw new Error("DATABASE_REPLACED");
  return { databaseName, generation };
}

export async function todoBatchUpdateItems(
  payload: TodoBatchUpdatePayload,
  context?: { databaseName: string; generation: string }
) {
  const scope = context ?? (await todoBatchContext());
  return trackedInvoke<TodoBatchUpdateResult>("todo_batch_update_items", {
    payload,
    databaseName: scope.databaseName,
    expectedGeneration: scope.generation,
    timeZone: localTimeZone(),
  });
}

export interface MobileNoteLink {
  id: number;
  ownerId: number;
  contentId: number;
  title?: string | null;
  type?: string | null;
  sortIndex: number;
  createTime: number;
  updateTime: number;
}

export interface MobileDocTaskItem {
  contentId: number;
  taskId: string;
  title: string;
  checked: boolean;
  sourceKind: string;
  sourceId: string;
  sourceTitle: string;
}

export function todoNoteLinkList(todoId: number) {
  return trackedInvoke<MobileNoteLink[]>("todo_note_link_list", { todoId });
}

export function todoNoteLinkAdd(payload: {
  ownerId: number;
  contentId: number;
  title?: string | null;
  type?: string | null;
}) {
  return trackedInvoke<MobileNoteLink>("todo_note_link_add", { payload });
}

export function todoNoteLinkRemove(linkId: number) {
  return trackedInvoke<number>("todo_note_link_remove", { linkId });
}

export function calendarNoteLinkList(eventId: number) {
  return trackedInvoke<MobileNoteLink[]>("calendar_note_link_list", { eventId });
}

export function calendarNoteLinkAdd(payload: {
  ownerId: number;
  contentId: number;
  title?: string | null;
  type?: string | null;
}) {
  return trackedInvoke<MobileNoteLink>("calendar_note_link_add", { payload });
}

export function calendarNoteLinkRemove(linkId: number) {
  return trackedInvoke<number>("calendar_note_link_remove", { linkId });
}

export function docTasksList() {
  return trackedInvoke<MobileDocTaskItem[]>("doc_tasks_list");
}

export function docTasksToggle(contentId: number, taskId: string, checked: boolean) {
  return trackedInvoke<boolean>("doc_tasks_toggle", { contentId, taskId, checked });
}

export function docTasksPromote(contentId: number, taskId: string, groupId?: number | null) {
  return trackedInvoke<number>("doc_tasks_promote", {
    contentId,
    taskId,
    groupId: groupId ?? null,
    timeZone: localTimeZone(),
  });
}

export function docTasksExcludeDocument(contentId: number) {
  return trackedInvoke<void>("doc_tasks_exclude_document", { contentId });
}

export function todoToggleCompleteCascade(payload: ToggleTodoCompletePayload) {
  return trackedInvoke<number>("todo_toggle_complete_cascade", { payload });
}

export function todoMoveAndReorder(payload: MoveAndReorderTodoItemPayload) {
  return trackedInvoke<TodoItem>("todo_move_and_reorder", { payload });
}

export function todoArchiveItem(id: number, isArchived: boolean) {
  return trackedInvoke<number>("todo_archive_item", {
    payload: { id, isArchived },
    timeZone: localTimeZone(),
  });
}

export function todoDeleteItem(id: number) {
  return trackedInvoke<number>("todo_delete_item", { payload: { id } });
}

export function todoDeleteItemCascade(id: number) {
  return trackedInvoke<number>("todo_delete_item_cascade", { payload: { id } });
}

export function todoGetRecurrenceByItem(todoItemId: number) {
  return trackedInvoke<TodoRecurrence | null>("todo_get_recurrence_by_item", {
    payload: { todoItemId },
  }).then(withAssistantRecurrence);
}

async function withAssistantRecurrence(
  value: TodoRecurrence | null
): Promise<TodoRecurrence | null> {
  if (!value) return null;
  const states = await trackedInvoke<
    Record<string, Pick<TodoRecurrence, "segments" | "occurrenceState">>
  >("todo_get_assistant_states", { ids: [value.todoItemId] });
  return { ...value, ...states[String(value.todoItemId)] };
}

export function todoCreateRecurrence(payload: CreateTodoRecurrencePayload) {
  return trackedInvoke<TodoRecurrence>("todo_create_recurrence", {
    payload,
    timeZone: localTimeZone(),
  });
}

export function todoUpdateRecurrence(payload: UpdateTodoRecurrencePayload) {
  return trackedInvoke<TodoRecurrence>("todo_update_recurrence", {
    payload,
    timeZone: localTimeZone(),
  });
}

export function todoDeleteRecurrence(id: number) {
  return trackedInvoke<number>("todo_delete_recurrence", {
    payload: { id },
    timeZone: localTimeZone(),
  });
}

export function todoDeleteRecurrenceByItem(todoItemId: number) {
  return trackedInvoke<number>("todo_delete_recurrence_by_item", {
    payload: { todoItemId },
    timeZone: localTimeZone(),
  });
}

export function todoCompleteRecurrence(recurrenceId: number, scheduledDate: number) {
  return trackedInvoke<TodoRecurrenceCompletion>("todo_complete_recurrence", {
    payload: { recurrenceId, scheduledDate },
    timeZone: localTimeZone(),
  });
}

export function todoUncompleteRecurrence(recurrenceId: number, scheduledDate: number) {
  return trackedInvoke<number>("todo_uncomplete_recurrence", {
    payload: { recurrenceId, scheduledDate },
    timeZone: localTimeZone(),
  });
}

export function todoSkipRecurrence(recurrenceId: number, scheduledDate: number) {
  return trackedInvoke<TodoRecurrenceCompletion>("todo_skip_recurrence", {
    payload: { recurrenceId, scheduledDate },
    timeZone: localTimeZone(),
  });
}

export async function todoGetRecurrenceDays(
  ids: number[],
  startDate: number,
  endDate: number,
  timeZone = localTimeZone()
) {
  const result: Record<number, TodoRecurrenceDay[]> = {};
  for (let offset = 0; offset < ids.length; offset += 1000) {
    Object.assign(
      result,
      await trackedInvoke<typeof result>("todo_get_recurrence_days", {
        payload: { ids: ids.slice(offset, offset + 1000), startDate, endDate },
        timeZone,
      })
    );
  }
  return result;
}

/* ── 番茄专注 ── */

export function pomodoroListPresets() {
  return trackedInvoke<PomodoroPreset[]>("pomodoro_list_presets");
}

export function pomodoroCreatePreset(
  payload: {
    name: string;
    mode: PomodoroMode;
    durationMin?: number;
  } & Partial<PomodoroCycleSettings>
) {
  return trackedInvoke<PomodoroPreset>("pomodoro_create_preset", { payload });
}

export function pomodoroUpdatePreset(
  payload: {
    id: number;
    name?: string;
    mode?: PomodoroMode;
    durationMin?: number;
  } & Partial<PomodoroCycleSettings>
) {
  return trackedInvoke<PomodoroPreset>("pomodoro_update_preset", { payload });
}

export function pomodoroArchivePreset(id: number, archived: boolean) {
  return trackedInvoke<number>("pomodoro_archive_preset", { payload: { id, archived } });
}

export function pomodoroReorderPresets(orderedIds: number[]) {
  return trackedInvoke<number>("pomodoro_reorder_presets", { payload: { orderedIds } });
}

export function pomodoroDeletePreset(id: number) {
  return trackedInvoke<number>("pomodoro_delete_preset", { payload: { id } });
}

export interface PomodoroLiveSnapshot {
  sessionId: number;
  owner: string;
  presetName: string;
  status: "running" | "paused" | "waiting";
  mode: "countdown" | "countup";
  phase: "focus" | "break" | "long-break";
  waitingNext?: "focus" | "break" | "long-break";
  round?: number;
  rounds?: number;
  elapsedMs: number;
  remainMs?: number;
  targetAt?: number;
  syncedAt: number;
}

/** 读取活动会话；循环会话里已经到点的阶段会先结算（到点的专注随之落库） */
export function pomodoroGetActiveSession() {
  return trackedInvoke<PomodoroSession | null>("pomodoro_get_active_session", {
    timeZone: localTimeZone(),
  });
}

/** 读取进行中番茄的实时横幅快照（含预设名与系统计时器基准时刻） */
export function pomodoroGetLiveSnapshot() {
  return trackedInvoke<PomodoroLiveSnapshot | null>("pomodoro_get_live_snapshot", {
    timeZone: localTimeZone(),
  });
}

export function pomodoroStartSession(presetId: number, expectedMs?: number) {
  return trackedInvoke<PomodoroSession>("pomodoro_start_session", {
    payload: { presetId, expectedMs: expectedMs ?? null },
  });
}

export function pomodoroPauseSession() {
  return trackedInvoke<PomodoroSession | null>("pomodoro_pause_session", {
    timeZone: localTimeZone(),
  });
}

/** 跳过休息：普通休息进下一轮专注，长休息直接收组（返回 null） */
export function pomodoroSkipBreak() {
  return trackedInvoke<PomodoroSession | null>("pomodoro_skip_break", {
    timeZone: localTimeZone(),
  });
}

/** 停住等确认时继续下一阶段 */
export function pomodoroAdvancePhase() {
  return trackedInvoke<PomodoroSession | null>("pomodoro_advance_phase", {
    timeZone: localTimeZone(),
  });
}

export function pomodoroResumeSession() {
  return trackedInvoke<PomodoroSession | null>("pomodoro_resume_session");
}

export function pomodoroStopSession(asComplete = true) {
  return trackedInvoke<PomodoroSession | null>("pomodoro_stop_session", {
    payload: { asComplete },
    timeZone: localTimeZone(),
  });
}

export function pomodoroListSessions(payload: ListPomodoroSessionsPayload = {}) {
  return trackedInvoke<PomodoroSession[]>("pomodoro_list_sessions", { payload });
}

export function pomodoroUpdateSession(sessionId: number, focusMs: number) {
  return trackedInvoke<PomodoroSession>("pomodoro_update_session", {
    payload: { sessionId, focusMs },
  });
}

export function pomodoroDeleteSession(sessionId: number) {
  return trackedInvoke<number>("pomodoro_delete_session", { payload: { sessionId } });
}

/** 今日汇总；时间边界由前端算（本地时区当天零点~23:59:59.999），后端无时区依赖 */
export function pomodoroSummaryToday(start: number, end: number) {
  return trackedInvoke<PomodoroSummary>("pomodoro_summary_today", { payload: { start, end } });
}

export function pomodoroSummaryTotal() {
  return trackedInvoke<PomodoroSummary>("pomodoro_summary_total");
}

/** 按日聚合（用于周条形图）；day_starts 为各天本地零点毫秒 */
export function pomodoroSummaryDaily(dayStarts: number[]) {
  return trackedInvoke<PomodoroDailySummary[]>("pomodoro_summary_daily", {
    payload: { dayStarts },
  });
}

/** provider 为空时检查当前同步服务；传入服务 id 只探测该服务，不改动当前选择 */
export function savePluginProviderConfig(
  database: string,
  target: "sync" | "upload" | "asr",
  pluginId: string,
  config: import("@tau/plugins").JsonValue
) {
  return trackedInvoke<SettingCompat>("plugin_provider_save", {
    database,
    target,
    pluginId,
    config,
  });
}
export function selectPluginProvider(
  database: string,
  target: "sync" | "upload" | "asr",
  pluginId: string,
  expectedConfig: import("@tau/plugins").JsonValue
) {
  return trackedInvoke<SettingCompat>("plugin_provider_select", {
    database,
    target,
    pluginId,
    expectedConfig,
  });
}

export function mutatePluginTts(database: string, mutation: import("../types").PluginTtsMutation) {
  return trackedInvoke<SettingCompat>("plugin_tts_mutate", { database, mutation });
}

export function mutateAiSettings(mutation: import("../types").AiSettingsMutation) {
  return trackedInvoke<import("../types").AiSettingsSnapshot>("ai_settings_mutate", { mutation });
}

export interface AiSqlQueryInput {
  sql: string;
  params?: Record<string, string | number | boolean | null> | (string | number | boolean | null)[];
  maxRows?: number;
  timeoutMs?: number;
}

/** 只读 SQL（AI 工具 sql_query）；错误串为 `CODE: message|hint` */
export function aiSqlQuery(database: string, input: AiSqlQueryInput) {
  return trackedInvoke<{
    columns: { name: string; declaredType?: string }[];
    rows: Record<string, unknown>[];
    rowCount: number;
    returnedRowCount: number;
    truncated: boolean;
    durationMs: number;
  }>("ai_sql_query", { database, input });
}

export function syncCheckVersions(provider?: string) {
  return withTimeout(
    trackedInvoke<SyncVersionResponse>("sync_check_versions", provider ? { provider } : undefined),
    SYNC_CHECK_TIMEOUT_MS,
    `SYNC_CHECK_FAILED:同步状态刷新超时（${Math.floor(
      SYNC_CHECK_TIMEOUT_MS / 1000
    )} 秒），请检查网络、Endpoint 或 URL 风格`
  );
}

export function syncUploadDatabase(onProgress?: (progress: SyncProgress) => void) {
  return runDatabaseSync("sync_upload_database", onProgress);
}

export function syncDownloadDatabase(onProgress?: (progress: SyncProgress) => void) {
  return runDatabaseSync("sync_download_database", onProgress);
}

async function runDatabaseSync(
  command: "sync_upload_database" | "sync_download_database",
  onProgress?: (progress: SyncProgress) => void
) {
  const channel = new Channel<SyncProgress>();
  channel.onmessage = progress => onProgress?.(progress);
  try {
    return await trackedInvoke<SyncActionResponse>(command, {
      onProgress: channel,
    });
  } finally {
    channel.onmessage = () => undefined;
  }
}

export function resourceSyncRefresh() {
  return trackedInvoke<ResourceSyncStatusFile | null>("resource_sync_refresh");
}

export function resourceSyncStart(options?: import("../types").ResourceSyncStartOptions) {
  return options
    ? trackedInvoke<ResourceSyncActionResponse>("resource_sync_start", { options })
    : trackedInvoke<ResourceSyncActionResponse>("resource_sync_start");
}

export function resourceSyncRetryFailed() {
  return trackedInvoke<ResourceSyncActionResponse>("resource_sync_retry_failed");
}

export function resourceSyncCancel() {
  return trackedInvoke<ResourceSyncActionResponse>("resource_sync_cancel");
}

export function resourceSyncGetProgress() {
  return trackedInvoke<ResourceSyncProgress>("resource_sync_get_progress");
}

export function resourceSyncGetStatus() {
  return trackedInvoke<ResourceSyncStatusFile | null>("resource_sync_get_status");
}

export function resourceSyncScanLocalLarge(thresholdMb?: number) {
  return trackedInvoke<import("../types").LocalLargeScanResult>(
    "resource_sync_scan_local_large",
    thresholdMb !== undefined ? { thresholdMb } : undefined
  );
}

export function resourceSyncPlan(thresholdMb?: number) {
  return trackedInvoke<import("../types").ResourceSyncPlan>(
    "resource_sync_plan",
    thresholdMb !== undefined ? { thresholdMb } : undefined
  );
}

export function resourceSyncDownloadFile(fileName: string) {
  return trackedInvoke<ResourceSyncActionResponse>("resource_sync_download_file", { fileName });
}

export function resourceSyncBlacklistList() {
  return trackedInvoke<import("../types").ResourceSyncBlacklistItem[]>(
    "resource_sync_blacklist_list"
  );
}

export function resourceSyncBlacklistAdd(fileNames: string[]) {
  return trackedInvoke<import("../types").ResourceSyncBlacklistItem[]>(
    "resource_sync_blacklist_add",
    { fileNames }
  );
}

export function resourceSyncBlacklistRemove(fileNames: string[]) {
  return trackedInvoke<import("../types").ResourceSyncBlacklistItem[]>(
    "resource_sync_blacklist_remove",
    { fileNames }
  );
}

export function resourceSyncSkipDownloadsList() {
  return trackedInvoke<import("../types").LocalSkipDownloadItem[]>(
    "resource_sync_skip_downloads_list"
  );
}

export function resourceSyncSkipDownloadsAdd(
  items: Array<{ fileName: string; fileSize?: number | null }>
) {
  return trackedInvoke<import("../types").LocalSkipDownloadItem[]>(
    "resource_sync_skip_downloads_add",
    { items }
  );
}

export function resourceSyncSkipDownloadsRemove(fileNames: string[]) {
  return trackedInvoke<import("../types").LocalSkipDownloadItem[]>(
    "resource_sync_skip_downloads_remove",
    { fileNames }
  );
}

export function resourceSyncInspectFile(fileName: string) {
  return trackedInvoke<import("../types").MissingResourceInfo>("resource_sync_inspect_file", {
    fileName,
  });
}

// Android 保留字符串 IPC，每次只编码当前块，文件大小不受 IPC 消息大小约束。
export async function uploadResource(params: {
  fileName: string;
  mimeType: string;
  content: Blob;
  database?: string;
  signal?: AbortSignal;
  collaboration?: CollaborationResourceContext;
}) {
  params.signal?.throwIfAborted();
  const id = await trackedInvoke<string>("resource_upload_begin", {
    fileName: params.fileName,
    mimeType: params.mimeType,
    database: params.database,
    ...(params.collaboration ? { collaboration: params.collaboration } : {}),
  });
  try {
    const chunkSize = 256 * 1024;
    for (let offset = 0; offset < params.content.size; offset += chunkSize) {
      params.signal?.throwIfAborted();
      const bytes = new Uint8Array(
        await params.content.slice(offset, offset + chunkSize).arrayBuffer()
      );
      params.signal?.throwIfAborted();
      let binary = "";
      for (let index = 0; index < bytes.length; index += 32768)
        binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
      await trackedInvoke("resource_upload_write", { id, offset, chunk: btoa(binary) });
    }
    params.signal?.throwIfAborted();
    const url = await trackedInvoke<string>("upload_resource", { id, size: params.content.size });
    params.signal?.throwIfAborted();
    return url;
  } finally {
    await trackedInvoke("resource_upload_cancel", { id }).catch(() => undefined);
  }
}

/** 用指定上传服务传一张固定名测试图并回读，不改变当前上传位置 */
export function resourceUploadTest(provider: string) {
  return trackedInvoke<UploadTestResponse>("resource_upload_test", { provider });
}

// 读取 .editor 内资源文件，返回 base64 字符串（Android asset protocol 缺陷 tauri#12364 的替代通道）
export function readResourceBytes(path: string) {
  return trackedInvoke<string>("read_resource_bytes", { path });
}

// 读取资源缩略图（后端按需生成并缓存 <stem>_thumb.webp，最长边 640px），列表等小图场景使用
export function readResourceThumb(path: string) {
  return trackedInvoke<string>("read_resource_thumb", { path });
}

export function remoteResourceToLocal(url: string, fileName?: string) {
  return trackedInvoke<string>("remote_resource_to_local", {
    url,
    fileName,
  });
}

/* ── 文章 ── */

export function articleList(params: { offset?: number; limit?: number } = {}) {
  return trackedInvoke<ArticleListResponse>("article_list", { payload: params });
}

export function articleGet(id: number) {
  return trackedInvoke<ArticleDetail>("article_get", { payload: { id } });
}

export async function articleCreate(params: {
  title: string;
  author?: string;
  content?: unknown[];
  contracts?: ContentContractDictionary;
  count?: number;
}) {
  const document = await prepareCreatedContent(
    params.content ?? [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
    params.contracts
  );
  return trackedInvoke<ArticleDetail>("article_create", {
    payload: { ...params, ...document, count: mobileContentMetrics.count(document.content) },
  });
}

export function articleUpdate(params: {
  id: number;
  title?: string;
  author?: string;
  tags?: string[];
  bannerBg?: string;
  bannerPosition?: string;
  isTop?: boolean;
}) {
  return trackedInvoke<ArticleDetail>("article_update", { payload: params });
}

export function articleDelete(id: number) {
  return trackedInvoke<number>("article_delete", { payload: { id } });
}

/* ── 项目 ── */

export function projectList(params: { offset?: number; limit?: number } = {}) {
  return trackedInvoke<ProjectListResponse>("project_list", { payload: params });
}

export function projectGet(id: number) {
  return trackedInvoke<Project>("project_get", { payload: { id } });
}

export function projectItemList() {
  return trackedInvoke<ProjectItem[]>("project_item_list");
}

export function projectCreate(params: { title: string; desc?: string }) {
  return trackedInvoke<Project>("project_create", { payload: params });
}

export function projectUpdate(params: {
  id: number;
  title?: string;
  desc?: string;
  pinned?: boolean;
  archived?: boolean;
}) {
  return trackedInvoke<Project>("project_update", { payload: params });
}

export function projectDelete(id: number) {
  return trackedInvoke<number>("project_delete", { payload: { id } });
}

export async function projectItemCreate(params: {
  projectId: number;
  parentId?: number;
  title: string;
  itemType?: string;
  refType?: string;
  refId?: number;
  content?: unknown[];
  contracts?: ContentContractDictionary;
  count?: number;
}) {
  const document =
    (params.itemType ?? "document") === "document" && !params.refType
      ? await prepareCreatedContent(
          params.content ?? [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
          params.contracts
        )
      : { content: params.content, contracts: params.contracts };
  return trackedInvoke<ProjectItem>("project_item_create", {
    payload: { ...params, ...document, count: mobileContentMetrics.count(document.content ?? []) },
  });
}

export function projectItemUpdate(params: { id: number; title?: string; tags?: string[] }) {
  return trackedInvoke<number>("project_item_update", { payload: params });
}

export function projectItemDelete(id: number) {
  return trackedInvoke<number>("project_item_delete", { payload: { id } });
}

/* ── 外部打开的文件 ── */

/** 取走外部应用「用其他应用打开」交给 Tau 的 Markdown；无待处理文件返回 null，取走即删 */
export function takeIncomingFile() {
  return trackedInvoke<IncomingMarkdownFile | null>("incoming_file_take");
}

/* ── 首页汇总统计 ── */

export function getHomeStats() {
  return trackedInvoke<HomeStats>("get_home_stats");
}

/* ── 协作 ── */

export interface CollaborationResourceContext {
  serverUrl: string;
  documentId: string;
}

export function collabResource<T>(
  context: CollaborationResourceContext,
  action: "prepare" | "resolve" | "localize" | "flush" | "pending" | "release",
  references: string[] = [],
  required = false
): Promise<T> {
  return trackedInvoke<T>("collab_resource", {
    payload: { ...context, action, references, required },
  });
}

export function collabBindContent(params: {
  contentId: number;
  expectedDocumentId: string;
  expectedSourceId: string;
  expectedRevision: string;
  serverUrl: string;
  documentId: string;
  sourceType?: string;
  sourceId?: number;
  sourceTitle?: string;
}) {
  return trackedInvoke<CollaborationBinding>("collab_bind_content", { payload: params });
}

export type CachedContentSession = import("@tau/collaboration").CollaborationSession & {
  sourceVersion?: string;
  close?: { revision: string; confirmed: boolean };
  baselineId: string;
  epoch: number;
  resourcePaths?: Record<string, string>;
  resources?: string[];
};
export type CachedInputDraft = import("@tau/collaboration").ContentInputDraft & { viewId: string };

export function collabReadCache(documentId: string) {
  return trackedInvoke<{
    metadata: CachedContentSession;
    state: string;
    updates: string[];
    revision: string;
    inputDrafts: CachedInputDraft[];
  } | null>("collab_cache_read", { documentId });
}
/** 缓存与主库或服务器对不上时备份到 collaboration/discarded/ 后删除，随后按权威数据重建。 */
export function collabDiscardCache(documentId: string, reason: string) {
  return trackedInvoke<void>("collab_cache_discard", { documentId, reason });
}
export function collabRecovery(
  documentId: string,
  action: "read" | "resolve-source" | "confirm-close" | "clear-close" | "release" = "read"
) {
  return trackedInvoke<CachedContentSession | null>("collab_recovery", { documentId, action });
}
export function collabWriteCache(
  payload: {
    documentId: string;
    metadata: CachedContentSession;
    resources: string[];
    references: import("@tau/db-schema/content-identities").ContentEntityReference[];
    state: string;
    expectedRevision?: string;
    confirmedDrafts?: CachedInputDraft[];
    history?: {
      operationId: string;
      checkpoint?: string;
      kind?: "edit" | "undo" | "restore";
      target?: number;
      targetVersion?: string;
      targetOperationId?: string;
      /** 并入的最新记录操作 ID，配合合并后的完整增量 */
      mergeInto?: string;
      strictGroup?: boolean;
      mergedState?: string;
    };
  },
  snapshot = false
) {
  return trackedInvoke<string>(snapshot ? "collab_cache_snapshot" : "collab_cache_append", {
    payload,
  });
}
export function collabLocalHistoryList(documentId: string, before?: number) {
  return trackedInvoke<import("@tau/collaboration").DocumentHistoryEntry[]>(
    "collab_local_history",
    { documentId, before }
  );
}
export function collabLocalHistoryVersion(documentId: string, sequence: number) {
  return trackedInvoke<{
    entry: import("@tau/collaboration").DocumentHistoryEntry;
    updates: string[];
    previousSequence: number | null;
    previousUpdates: string[] | null;
    versionKey: string;
    undone: boolean;
  }>("collab_local_history", { documentId, sequence });
}
export function collabNodeViews(documentId: string) {
  return trackedInvoke<Record<string, Record<string, unknown>>>("collab_node_views", {
    documentId,
  });
}
export function collabUpdateNodeView(
  documentId: string,
  nodeId: string,
  owner: string,
  patch: Record<string, unknown>
) {
  return trackedInvoke<Record<string, unknown>>("collab_update_node_view", {
    payload: { documentId, nodeId, owner, patch },
  });
}
export function collabListCache() {
  return trackedInvoke<CachedContentSession[]>("collab_cache_list");
}

export function collabGetBinding(contentId: number) {
  return trackedInvoke<CollaborationBinding | null>("collab_get_binding", { contentId });
}

export function collabListBindings() {
  return trackedInvoke<CollaborationBinding[]>("collab_list_bindings");
}

export function collabUnbindContent(
  contentId: number,
  expected?: { documentId: string; sourceId?: string; sourceVersion?: string }
) {
  return trackedInvoke<void>("collab_unbind_content", {
    contentId,
    expectedDocumentId: expected?.documentId,
    expectedSourceId: expected?.sourceId,
    expectedSourceVersion: expected?.sourceVersion,
  });
}

/** 协作投影专用写通道：绑定漂移时服务端侧自动解绑并返回 reason=drift */
export async function collabProjectContent(params: {
  plugin?: {
    token: string;
    database: string;
    pluginId: string;
    taskOperationId?: number;
    taskRestoreId?: number;
    timeZone?: string;
  };
  documentId: string;
  contracts?: ContentContractDictionary;
  expectedRevision?: string;
  expectedDocumentId?: string;
  expectedSourceId?: string;
  expectedSourceVersion?: string;
  contentId: number;
  content: unknown[];
  count: number;
}) {
  const result = await trackedInvoke<{
    projected: boolean;
    changed?: boolean;
    reason?: string;
    revision?: string;
  }>("collab_project_content", {
    payload: { ...params, count: mobileContentMetrics.count(params.content) },
  });
  if (result.projected && result.changed) publishReminderChange();
  return result;
}

/* ── 闪卡 ── */

export function flashcardListDecks(context?: ContentWriteContext) {
  return trackedInvoke<FlashcardDeck[]>("flashcard_list_decks", context ? { context } : undefined);
}

export function flashcardCreateDeck(
  payload: {
    name: string;
    description?: string;
    coverColor?: string;
    emoji?: string;
    meta?: Record<string, unknown> | null;
  },
  context?: ContentWriteContext
) {
  return trackedInvoke<FlashcardDeck>("flashcard_create_deck", {
    payload,
    ...(context ? { context } : {}),
  });
}

export function flashcardUpdateDeck(
  id: number,
  payload: {
    name?: string;
    description?: string;
    coverColor?: string;
    emoji?: string;
    meta?: unknown;
  }
) {
  return trackedInvoke<FlashcardDeck>("flashcard_update_deck", {
    payload: { id, ...payload },
  });
}

export function flashcardDeleteDeck(id: number) {
  return trackedInvoke<number>("flashcard_delete_deck", { payload: { id } });
}

export function flashcardListCards(
  params: { deckId?: number; deckIds?: number[] },
  context?: ContentWriteContext
) {
  return trackedInvoke<Flashcard[]>("flashcard_list_cards", {
    payload: params,
    ...(context ? { context } : {}),
  });
}

export function flashcardGetCard(id: number, context?: ContentWriteContext) {
  return trackedInvoke<Flashcard | null>("flashcard_get_card", {
    payload: { id },
    ...(context ? { context } : {}),
  });
}

export function flashcardCreateCard(payload: {
  deckId: number;
  type: FlashcardType;
  prompt: unknown[];
  detail?: unknown[];
  data: Record<string, unknown>;
  tags?: string[];
  difficulty?: FlashcardDifficulty;
  /** 从内容创建时携带的参考资料（content 类型指向已有 contents 行） */
  references?: Array<{ refType: "content"; contentId: number; title: string }>;
}) {
  return trackedInvoke<Flashcard>("flashcard_create_card", { payload });
}

export function flashcardCreateCards(
  cards: Parameters<typeof flashcardCreateCard>[0][],
  context?: ContentWriteContext
) {
  return trackedInvoke<Flashcard[]>("flashcard_create_cards", {
    cards,
    ...(context ? { context } : {}),
  });
}

export function flashcardUpdateCard(
  id: number,
  payload: {
    deckId?: number;
    type?: FlashcardType;
    prompt?: unknown[];
    detail?: unknown[];
    data?: Record<string, unknown>;
    tags?: string[];
    difficulty?: FlashcardDifficulty;
    status?: FlashcardStatus;
    suspensionToken?: string;
  },
  context?: ContentWriteContext
) {
  return trackedInvoke<Flashcard>("flashcard_update_card", {
    payload: { id, ...payload },
    ...(context ? { context } : {}),
  });
}

export function flashcardDeleteCard(id: number, context?: ContentWriteContext) {
  return trackedInvoke<number>("flashcard_delete_card", {
    payload: { id },
    ...(context ? { context } : {}),
  });
}

export function flashcardPlanCandidates(options?: { includeSuspended?: boolean }) {
  return trackedInvoke<FlashcardPlanCard[]>("flashcard_plan_candidates", options ?? {});
}

export function flashcardGetCards(cardIds: number[], context?: ContentWriteContext) {
  return trackedInvoke<Flashcard[]>("flashcard_get_cards", {
    payload: { cardIds },
    ...(context ? { context } : {}),
  });
}

export function flashcardListSiblings(siblingGroupId: string) {
  return trackedInvoke<Flashcard[]>("flashcard_list_siblings", {
    payload: { siblingGroupId },
  });
}

export function flashcardDiagnosis(
  params?: { deckId?: number; windowDays?: number },
  context?: ContentWriteContext
) {
  return trackedInvoke<FlashcardDiagnosisReport>("flashcard_diagnosis", {
    payload: params ?? {},
    ...(context ? { context } : {}),
  });
}

export function flashcardReviewStats(dayStarts: number[]) {
  return trackedInvoke<Array<FlashcardReviewDayStats>>("flashcard_review_stats", {
    payload: { dayStarts },
  });
}

export function flashcardSubmitReview(
  cardId: number,
  deckId: number,
  rating: FlashcardReviewRating
) {
  return trackedInvoke<FlashcardReviewResult>("flashcard_submit_review", {
    payload: { cardId, deckId, rating, notes: null },
  });
}

export function flashcardUndoReview(payload: FlashcardUndoReviewPayload) {
  return trackedInvoke<FlashcardUndoReviewResult>("flashcard_undo_review", { payload });
}

export function flashcardGetSchedule() {
  return trackedInvoke<FlashcardScheduleConfig>("flashcard_get_schedule");
}

export function flashcardSaveSchedule(patch: Partial<FlashcardScheduleConfig>) {
  return trackedInvoke<FlashcardScheduleConfig>("flashcard_save_schedule", { payload: patch });
}

export function flashcardTodayUsage(nowMs = Date.now()) {
  return trackedInvoke<FlashcardTodayUsage>("flashcard_today_usage", {
    payload: { nowMs },
  });
}

export function flashcardResetCardProgress(id: number) {
  return trackedInvoke<FlashcardResetProgressResult>("flashcard_reset_card_progress", {
    payload: { id },
  });
}

export function flashcardRestoreCardProgress(payload: FlashcardProgressSnapshot) {
  return trackedInvoke<Flashcard>("flashcard_restore_card_progress", { payload });
}

export function flashcardBuryCard(id: number, buriedUntil: number | null) {
  return trackedInvoke<FlashcardBuryResult>("flashcard_bury_card", {
    payload: { cardId: id, buriedUntil },
  });
}

export function flashcardUnburyCards(params?: { deckIds?: number[]; cardIds?: number[] }) {
  return trackedInvoke<number>("flashcard_unbury_cards", {
    payload: params ?? {},
  });
}

export function flashcardRescheduleCards(payload: {
  cardIds: number[];
  days: number;
  syncStability?: boolean;
}) {
  return trackedInvoke<FlashcardRescheduleResult>("flashcard_reschedule_cards", {
    payload,
  });
}

export function flashcardRestoreRescheduled(previous: FlashcardProgressSnapshot[]) {
  return trackedInvoke<Flashcard[]>("flashcard_restore_rescheduled", {
    payload: { snapshots: previous },
  });
}

export function flashcardRetentionStats(params?: { deckIds?: number[] }) {
  return trackedInvoke<FlashcardRetentionStats>("flashcard_retention_stats", {
    payload: params ?? {},
  });
}

/* ── 日历日程 ── */

export function calendarGetAll() {
  return trackedInvoke<Calendar[]>("calendar_get_all");
}

export function calendarCreate(payload: {
  title: string;
  color?: string;
  visible?: boolean;
  orderIndex?: number;
  groupId?: number | null;
  archived?: boolean;
  pinned?: boolean;
}) {
  return trackedInvoke<Calendar>("calendar_create", { payload });
}

export function calendarUpdate(payload: {
  id: number;
  title?: string;
  color?: string;
  archived?: boolean;
  pinned?: boolean;
  visible?: boolean;
  orderIndex?: number;
  groupId?: number | null;
}) {
  return trackedInvoke<Calendar>("calendar_update", { payload });
}

export function calendarDelete(id: number) {
  return trackedInvoke<number>("calendar_delete", { payload: { id } });
}

export function calendarEventGetById(id: number) {
  return trackedInvoke<CalendarEvent>("calendar_event_get_by_id", {
    payload: { id },
    timeZone: localTimeZone(),
  });
}

export function calendarEventGetByDateRange(payload: {
  startDate: number;
  endDate: number;
  calendarIds: number[];
  timeZone: string;
}) {
  return trackedInvoke<CalendarEvent[]>("calendar_event_get_by_date_range", { payload });
}

export async function calendarEventCreate(payload: CreateCalendarEventInput) {
  const timeZone = localTimeZone();
  const document = payload.detailContent
    ? await prepareCreatedContent(payload.detailContent, payload.contracts)
    : undefined;
  return trackedInvoke<CalendarEvent>("calendar_event_create", {
    timeZone,
    payload: {
      ...payload,
      ...(document
        ? {
            detailContent: document.content,
            contracts: document.contracts,
            detailContentCount: mobileContentMetrics.count(document.content),
          }
        : {}),
    },
  });
}

export async function calendarEventUpdate(payload: UpdateCalendarEventInput) {
  const timeZone = localTimeZone();
  const document = payload.detailContent
    ? await prepareCreatedContent(payload.detailContent, payload.contracts)
    : undefined;
  return trackedInvoke<CalendarEvent>("calendar_event_update", {
    timeZone,
    payload: {
      ...payload,
      ...(document
        ? {
            detailContent: document.content,
            contracts: document.contracts,
            detailContentCount: mobileContentMetrics.count(document.content),
          }
        : {}),
    },
  });
}

export function calendarEventDelete(id: number, expectedUpdateTime?: number) {
  return trackedInvoke<number>("calendar_event_delete", { payload: { id, expectedUpdateTime } });
}

export function calendarGetHolidaysByYear(year: number) {
  return trackedInvoke<Record<string, "off" | "work">>("calendar_get_holidays_by_year", { year });
}

export async function calendarUpdateRecurringEvent(payload: {
  masterId: number;
  occurrenceDate: number;
  scope: "this" | "following" | "all";
  event: UpdateCalendarEventInput;
  recurrence?: CalendarEvent["recurrence"];
  reminders?: number[];
}) {
  const timeZone = localTimeZone();
  const document = payload.event.detailContent
    ? await prepareCreatedContent(payload.event.detailContent, payload.event.contracts)
    : undefined;
  return trackedInvoke<CalendarEvent>("calendar_update_recurring_event", {
    timeZone,
    payload: {
      ...payload,
      event: {
        ...payload.event,
        ...(document
          ? {
              detailContent: document.content,
              contracts: document.contracts,
              detailContentCount: mobileContentMetrics.count(document.content),
            }
          : {}),
      },
    },
  });
}

export function calendarDeleteRecurringEvent(payload: {
  masterId: number;
  occurrenceDate: number;
  scope: "this" | "following" | "all";
  expectedUpdateTime?: number;
}) {
  return trackedInvoke<number>("calendar_delete_recurring_event", {
    timeZone: localTimeZone(),
    payload,
  });
}

export function collabInputDraft(payload: {
  documentId: string;
  baselineId: string;
  epoch: number;
  viewId: string;
  nodeId: string;
  field: string;
  value: string;
  revision: string;
  sequence: number;
}) {
  return trackedInvoke<void>("collab_input_draft", { payload });
}

// ==================== 提醒 ====================

export type ReminderOwnerKind = "todo" | "event";

export interface UpcomingReminder {
  key: string;
  /** `todo:<id>` / `event:<id>` / `doc:<内容 id>:<待办 id>` */
  owner: string;
  kind: ReminderOwnerKind | "doc";
  /** 待办 / 日程 id；文档待办为所在内容 id */
  ownerId: number;
  taskId: string | null;
  title: string;
  /** 截止 / 开始时间（全天为当天零点）；没有截止时间的文档待办为 null */
  anchor: number | null;
  remindAt: number;
  allDay: boolean;
  endAt: number | null;
  /** 周期实例：通知上不提供「完成」 */
  recurring: boolean;
}

export function documentReminderAccess(contentId: number) {
  return trackedInvoke<import("@tau/shared/reminders").DocumentReminderAccess>(
    "reminder_document_access",
    { contentId }
  );
}

/** 提醒列表（基准前毫秒数，升序）；待办首个提醒即 remindBefore */
export function reminderList(kind: ReminderOwnerKind, id: number) {
  return trackedInvoke<number[]>("reminder_list", { payload: { kind, id } });
}

export function reminderSet(
  kind: ReminderOwnerKind,
  id: number,
  offsets: number[],
  expectedOffsets?: number[],
  expectedAnchor?: TodoReminderAnchor
) {
  return trackedInvoke<number[]>("reminder_set", {
    payload: {
      kind,
      id,
      offsets,
      ...(expectedOffsets !== undefined ? { expectedOffsets } : {}),
      ...(expectedAnchor !== undefined ? { expectedAnchor } : {}),
    },
  });
}

/** (from, to] 内待送达的提醒，以及仍有效的提醒归属（`todo:<id>` / `event:<id>`） */
export function reminderUpcoming(from: number, to: number, limit: number) {
  return trackedInvoke<{ items: UpcomingReminder[]; owners: string[] }>("reminder_upcoming", {
    payload: { from, to, limit },
    timeZone: localTimeZone(),
  });
}
