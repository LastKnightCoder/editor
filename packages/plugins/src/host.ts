import {
  bindContributionText,
  bindLiveTextDescriptor,
  readContributionText,
  snapshotContributionText,
} from "./contribution-i18n";
import type { PluginHomePanelInput } from "./home";
import type { ImporterDefinition } from "@tau/content-import";
import type { PluginWindowDefinition } from "./windows";
import {
  createI18nRuntime,
  bindI18nFields,
  defineI18n,
  type I18nDefinition,
  type I18nRuntime,
  type DisplayText,
  type Localized,
  type TranslationValues,
} from "@tau/i18n";
import {
  isTodoPriority,
  normalizeTodoTags,
  readDirectoryFields,
  parseTaskKey,
  type DirectoryEntity,
  type TodoListInput,
  type TodoListPatch,
  type CalendarDirectoryInput,
  type CalendarDirectoryPatch,
} from "@tau/shared/task-assistant";
import { MAX_EVENT_LOCATION_LENGTH } from "@tau/shared/calendar-utils";
import {
  readTodoParentId,
  readTodoCompletionTime,
  readTodoRule,
  readTodoReminders,
  readRecurrenceChange,
  readOccurrencePatch,
} from "./todo-contract";
import { readCalendarRecurrenceRule, readCalendarRecurrenceScope } from "./calendar-contract";
import type {
  PluginCalendarRecurrenceScope,
  PluginCalendarWriteOptions,
  PluginTodoCompletionOptions,
  PluginTodoRecurrenceChange,
  PluginTodoOccurrencePatch,
  PluginTodoOccurrenceQuery,
  PluginTodoOccurrencePage,
} from "./data";
import { PluginSyncResetRequiredError } from "./errors";
import {
  queryDataChanges,
  normalizeChangesQuery,
  type DataChangesReadPage,
  type DataChangesReadRequest,
  type PluginChangesQuery,
} from "./data-changes";
export type { DataChangesReadRequest, DataChangesReadPage } from "./data-changes";
import type { PluginTextDecorationProvider, PluginTextDecorationHandle } from "./text-decorations";
import { readNotificationOptions, type PluginNotificationOptions } from "./notifications";
import type { PluginSpeechSession, PluginSpeechStartOptions } from "./speech";
import {
  createPluginEnvironmentStore,
  snapshotPluginEnvironment,
  type PluginEnvironment,
  type PluginEnvironmentInput,
  type PluginEnvironmentSource,
} from "./environment";
import type { PluginNavigationEntry } from "./navigation";
import type {
  AgentExtensionProvider,
  AgentRuntimeModuleRef,
  AgentPluginServiceDefinition,
  AgentPluginServiceRef,
} from "./agent";
import { parseAgentPluginServiceRef } from "./agent-plugin-services";
import { agentJson, AgentProtocolError, parseAgentOperation } from "./agent-protocol";
import { parsePreparedAgentExtension } from "./agent-bundle";
import type {
  Disposable,
  JsonValue,
  PluginCommand,
  PluginContext,
  PluginDefinition,
  PluginInstance,
  PluginSettingsDefinition,
  PluginSettingsDeclaration,
  PluginSettingsHandle,
  PluginSidebarGroupDefinition,
  PluginSidebarGroupHandle,
  PluginSidebarItemDefinition,
  PluginExcerptChange,
  PluginExcerptEntry,
  PluginExcerptItem,
  PluginExcerptProviderDefinition,
  PluginExcerptSource,
  PluginExcerptSourceSummary,
  PluginExcerptSyncResult,
  PluginMaterialAction,
  PluginMaterialRef,
  PluginStorage,
} from "./index";
import { assertLocalId, copyJson } from "./values";
import { resolveProviderForm } from "./provider-form-i18n";
import {
  sidebarDragType,
  snapshotSidebarUpdate,
  type PluginSidebarItemHandle,
  type PluginSidebarItemState,
  type PluginSidebarItemUpdateDeclaration,
} from "./sidebar";
import type { RegisteredHomePanelDefinition } from "./home";
import {
  PLUGIN_ACTION_TARGET_KINDS,
  snapshotActionTarget,
  type PluginActionDefinition,
  type PluginActionDeclaration,
  type PluginActionTargetKind,
} from "./actions";
import { PLUGIN_ENTITY_PANEL_KINDS, type PluginEntityPanelDefinition } from "./views";
import type {
  PluginNotebookOutputDefinition,
  PluginNotebookOutputPlan,
  PluginNotebookOutputDeclaration,
} from "./notebooks";
import {
  CONTENT_INPUT_LIMITS,
  EDITOR_NODE_SCHEMA_VERSION,
  readContentInput,
  type PluginContentInput,
} from "./content-input";
import type { SyncProviderDefinition } from "./sync";
import type { UploadFile, UploadProviderDefinition } from "./upload";
import type {
  TTSAudio,
  TTSProviderDefinition,
  TTSSynthesisSession,
  TTSSynthesizeRequest,
  TTSVoice,
} from "./tts";
import type { ASRProviderDefinition } from "./asr";
import type { PluginWebSocket, PluginSocketOptions } from "./websocket";
import type { ImageProviderDefinition } from "./images";
import type { EmbeddingProviderDefinition } from "./embeddings";
import type { VideoProviderDefinition } from "./video";
import type { AudioProviderDefinition } from "./audio";
import type { PublishProviderDefinition } from "./publish";
export { assertLocalId, copyJson } from "./values";
import {
  unavailableAI,
  isPluginAICapability,
  type PluginAIFeatures,
  type PluginAIFeature,
  type PluginAICapability,
  type PluginAICapabilityClient,
  type PluginAICapabilityRequest,
  type PluginAIEvent,
} from "./ai";
import { bindPluginServices, type PluginServices } from "./services";
export { bindPluginServices } from "./services";
import {
  ACTIVATION_TIMEOUT_MS,
  CLEANUP_TIMEOUT_MS,
  LifecycleTimeoutError,
  waitForLifecycle,
} from "./lifecycle";
import { assertStorageActive, type StorageAdapter, type StorageScope } from "./storage";
import { normalizePageParams, type PluginPageDefinition, type PluginPageHandle } from "./pages";
import { snapshotMCPToolResult, type PluginMCPDefinition, type PluginMCPDeclaration } from "./mcp";
import { bindMCPDeclaration, copyMCPDisplayFields } from "./mcp-i18n";
import { snapshotToolRendererDefinition, type PluginToolRendererDefinition } from "./chat";
import {
  PluginPermissionError,
  type PluginPermission,
  type PluginPermissionState,
} from "./permissions";
import type {
  PluginCreateOptions,
  PluginDirectoryQuery,
  PluginTodoList,
  PluginCalendar,
  PluginArticleInput,
  PluginArticlePatch,
  PluginCalendarEvent,
  PluginCalendarInput,
  PluginCalendarPatch,
  PluginCalendarQuery,
  PluginCardInput,
  PluginCardPatch,
  PluginContentEdit,
  PluginContentRef,
  PluginContentSnapshot,
  PluginDocumentInput,
  PluginDocumentMove,
  PluginDocumentPatch,
  PluginProjectInput,
  PluginNotebookResource,
  PluginProjectNode,
  PluginProjectPatch,
  PluginWhiteboardInput,
  PluginWhiteboardPatch,
  PluginEntityQuery,
  PluginPage,
  PluginTodo,
  PluginTodoInput,
  PluginTodoPatch,
  PluginTodoQuery,
  PluginWriteOptions,
} from "./data";
import type {
  PluginOwnEntity,
  PluginOwnEntityBacklink,
  PluginOwnEntityInput,
  PluginOwnEntityKind,
  PluginOwnEntityMeta,
  PluginOwnEntityFilter,
  PluginOwnEntityPatch,
  PluginOwnEntityQuery,
} from "./entities";
import type { PluginLink, PluginLinkData, PluginLinkOptions } from "./links";
import type { PluginTransaction, PluginTransactionWriteOptions } from "./transaction";
import type {
  PluginRecord,
  PluginRecordCollection,
  PluginRecordData,
  PluginRecordFilter,
  PluginRecordQuery,
} from "./records";
import {
  readIndexes,
  readOrderBy,
  readWhere,
  type PluginIndexes,
  type PluginQueryCondition,
  type PluginQueryOrder,
} from "./query";
import {
  PLUGIN_EVENT_PERMISSIONS,
  isPluginEventType,
  type PluginEvent,
  type PluginDomainEvent,
  type PluginEventType,
} from "./events";
import {
  PLUGIN_APP_ACTIONS,
  PLUGIN_ENTITY_KINDS,
  PLUGIN_NOTEBOOK_FROM_KINDS,
  PLUGIN_CHAT_CONTEXT_KINDS,
  PLUGIN_ENTITY_READ_PERMISSIONS,
  PLUGIN_EXPORT_FORMATS,
  type PluginAppAction,
  type PluginExportFormat,
  type PluginEntityKind,
  type PluginEntityRef,
  type PluginContentLocation,
  type PluginOpenOptions,
  type PluginPickOptions,
  type PluginPickedEntity,
  type PluginLocalPathOptions,
  type PluginEntityDescription,
} from "./app";
import type { PluginFlashcards } from "./flashcards";

export type FlashcardsAdapter = {
  [K in keyof PluginFlashcards]: (
    context: PluginContext,
    ...args: Parameters<PluginFlashcards[K]>
  ) => ReturnType<PluginFlashcards[K]>;
};
export { createMemoryStorage } from "./storage";
export type { StorageAdapter, StorageScope } from "./storage";
export { createBrowserStorage, clearBrowserPluginStorage } from "./browser-storage";
export { normalizePageParams } from "./pages";
export { validatePluginManifest, PLUGIN_SHARED_MODULES } from "./package";
export { comparePluginVersions, assertPluginCompatibility } from "./version";
export type { PluginManifest, DevelopmentPluginPackage } from "./package";

export interface PagesAdapter {
  supportsDock?: boolean;
  register(context: PluginContext, definition: PluginPageDefinition): PluginPageHandle;
}

export interface SettingsAdapter {
  register(context: PluginContext, definition: PluginSettingsDefinition): PluginSettingsHandle;
}

export interface HomeAdapter {
  /** 定义已冻结，size、action 已补成缺省值 */
  registerPanel(context: PluginContext, definition: RegisteredHomePanelDefinition): Disposable;
}

export interface ViewsAdapter {
  /** 定义已冻结，kinds 已去重 */
  registerEntityPanel(
    context: PluginContext,
    definition: Readonly<PluginEntityPanelDefinition>
  ): Disposable;
}

export interface NotebooksAdapter {
  /** 定义已冻结；prepare / complete / fail 已包装，插件停用或注销后调用会抛错，prepare 的返回值已校验 */
  registerOutput(
    context: PluginContext,
    definition: Readonly<PluginNotebookOutputDefinition>
  ): Disposable;
}

export interface ActionsAdapter {
  /** 定义已冻结；run 已包装，插件停用或动作注销后调用会抛错 */
  register(context: PluginContext, definition: Readonly<PluginActionDefinition>): Disposable;
}

export interface SidebarAdapter {
  registerGroup(
    context: PluginContext,
    definition: PluginSidebarGroupDefinition
  ): PluginSidebarGroupHandle;
  registerItem(
    context: PluginContext,
    definition: PluginSidebarItemDefinition,
    pageId: string
  ): SidebarItemResource;
}

/** 宿主侧的条目资源：update 收到已校验、回调已包装的完整状态 */
export interface SidebarItemResource extends Disposable {
  update(state: PluginSidebarItemState): void;
}
export type { PluginSidebarItemState } from "./sidebar";

/** 宿主负责命名空间（来源类型即插件 ID）与工作区绑定；参数已复制为 JSON。 */
export interface ExcerptsAdapter {
  register(context: PluginContext, definition: PluginExcerptProviderDefinition): Disposable;
  replace(
    context: PluginContext,
    source: PluginExcerptSource,
    items: PluginExcerptItem[]
  ): Promise<PluginExcerptSyncResult>;
  patch(
    context: PluginContext,
    source: PluginExcerptSource,
    change: PluginExcerptChange
  ): Promise<PluginExcerptSyncResult>;
  sources(context: PluginContext): Promise<PluginExcerptSourceSummary[]>;
  items(context: PluginContext, sourceKey: string): Promise<PluginExcerptEntry[]>;
}

/** 业务数据的授权由宿主决定：已获准直接返回，否则询问用户或抛出 PluginPermissionError。 */
export interface PermissionsAdapter {
  subscribe?(listener: () => void): () => void;
  ensure(
    context: PluginContext,
    plugin: PluginOwner,
    permissions: readonly PluginPermission[]
  ): Promise<void>;
  query(context: PluginContext, permission: PluginPermission): Promise<PluginPermissionState>;
  request(
    context: PluginContext,
    plugin: PluginOwner,
    permissions: readonly PluginPermission[]
  ): Promise<boolean>;
}

export type DataEntity = "card" | "article" | "document" | "whiteboard" | "project";
/** 可读取的实体：DataEntity 之外的 Notebook、材料与对话只读 */
export type ReadableEntity = DataEntity | "notebook" | "material" | "chat-session";
/** 持有正文的实体：正文的访问按它们的权限放行 */
export type ContentOwnerEntity = "card" | "article" | "document";
export type ContentAccessOwner = ContentOwnerEntity | "calendar-event" | "todo";

/** 宿主负责工作区绑定；参数已校验并复制，返回值由 PluginHost 再复制后交给插件。 */
export interface ScheduleDataAdapter {
  readonly supportsLocations?: boolean;
  readonly supportsTimeZones?: boolean;
  readonly supportsRecurrence?: boolean;
  get(
    context: PluginContext,
    entity: "todo" | "event" | "todo-list" | "calendar",
    id: string
  ): Promise<PluginTodo | PluginCalendarEvent | PluginTodoList | PluginCalendar | null>;
  directories(
    context: PluginContext,
    entity: "todo-list" | "calendar",
    query: PluginDirectoryQuery & { limit: number }
  ): Promise<PluginPage<PluginTodoList | PluginCalendar>>;
}

export type DirectoryWrite =
  | {
      entity: DirectoryEntity;
      action: "create";
      input: TodoListInput | CalendarDirectoryInput;
      requestId?: string;
      requestHash?: string;
    }
  | {
      entity: DirectoryEntity;
      action: "update";
      id: string;
      patch: TodoListPatch | CalendarDirectoryPatch;
      expectedRevision: string;
    };

export interface DataAdapter {
  directoryWrites?: {
    write(context: PluginContext, write: DirectoryWrite): Promise<PluginTodoList | PluginCalendar>;
  };
  todoRecurrence?: {
    write(
      context: PluginContext,
      write: TodoWrite | TodoRecurrenceWrite
    ): Promise<PluginTodo | null>;
    states(
      context: PluginContext,
      query: PluginTodoOccurrenceQuery & { limit: number }
    ): Promise<PluginTodoOccurrencePage>;
  };
  readChanges?(
    context: PluginContext,
    request: DataChangesReadRequest
  ): Promise<DataChangesReadPage>;
  /** 完整待办/日程契约；缺失时新字段写入和目录读取明确拒绝。 */
  schedule?: ScheduleDataAdapter;
  query(
    context: PluginContext,
    entity: ReadableEntity,
    query: Required<Pick<PluginEntityQuery, "limit">> & PluginEntityQuery
  ): Promise<PluginPage<unknown>>;
  get(context: PluginContext, entity: ReadableEntity, id: string): Promise<unknown | null>;
  notebookResources(
    context: PluginContext,
    notebookId: string
  ): Promise<PluginNotebookResource[] | null>;
  todos(
    context: PluginContext,
    query: PluginTodoQuery & { limit: number }
  ): Promise<PluginPage<PluginTodo>>;
  calendar(
    context: PluginContext,
    query: PluginCalendarQuery & { limit: number }
  ): Promise<PluginPage<PluginCalendarEvent>>;
  /** owners 为引用这份正文的实体类型，own 表示是本插件实体的正文；两者都没有时宿主按不存在处理 */
  readContent(
    context: PluginContext,
    ref: PluginContentRef,
    format: "markdown" | "nodes"
  ): Promise<{
    snapshot: PluginContentSnapshot;
    owners: ContentAccessOwner[];
    own: boolean;
  } | null>;
  /** 以下写入由宿主记录来源插件；revision 不是最新时抛出 PluginConflictError */
  create(
    context: PluginContext,
    entity: CreatableEntity,
    input: PluginCardInput | PluginArticleInput | PluginWhiteboardInput | PluginProjectInput
  ): Promise<unknown>;
  update(
    context: PluginContext,
    entity: DataEntity,
    id: string,
    patch:
      | PluginCardPatch
      | PluginArticlePatch
      | PluginDocumentPatch
      | PluginWhiteboardPatch
      | PluginProjectPatch,
    expectedRevision: string
  ): Promise<unknown>;
  remove(
    context: PluginContext,
    entity: DeletableEntity,
    id: string,
    expectedRevision: string
  ): Promise<void>;
  writeTodo(context: PluginContext, write: TodoWrite): Promise<PluginTodo | null>;
  /** 实例写入独立接线，防止旧宿主忽略实例日期后修改整系列。 */
  writeTodoOccurrence?(
    context: PluginContext,
    write: Exclude<TodoWrite, { action: "create" }>
  ): Promise<PluginTodo | null>;
  writeCalendar(context: PluginContext, write: CalendarWrite): Promise<PluginCalendarEvent | null>;
  /** 正文的所属实体类型与是否为本插件实体的正文，供宿主在写入前校验权限；正文不存在时都为空 */
  contentOwners(
    context: PluginContext,
    ref: PluginContentRef
  ): Promise<{ owners: ContentAccessOwner[]; own: boolean }>;
  editContent(
    context: PluginContext,
    ref: PluginContentRef,
    edit: PluginContentEdit,
    expectedRevision: string
  ): Promise<{ revision: string }>;
  projectTree(context: PluginContext, projectId: string): Promise<PluginProjectNode[] | null>;
  createDocument(context: PluginContext, input: PluginDocumentInput): Promise<unknown>;
  moveDocument(
    context: PluginContext,
    id: string,
    move: PluginDocumentMove,
    expectedRevision: string
  ): Promise<{ revision: string }>;
}

/** 可删除的实体，删除可在插件详情页恢复 */
export type DeletableEntity = DataEntity;
export type CreatableEntity = "card" | "article" | "whiteboard" | "project";

export type TodoWrite =
  | { action: "create"; input: PluginTodoInput; requestId?: string; requestHash?: string }
  | {
      action: "update";
      id: string;
      patch: PluginTodoPatch & { ensureDescription?: boolean };
      expectedRevision: string;
    }
  | {
      action: "complete";
      id: string;
      completed: boolean;
      completedAt?: number;
      expectedRevision: string;
    }
  | { action: "delete"; id: string; expectedRevision: string };

export type TodoRecurrenceWrite =
  | {
      action: "recurrence";
      id: string;
      change: PluginTodoRecurrenceChange;
      expectedRevision: string;
    }
  | { action: "state"; id: string; patch: PluginTodoOccurrencePatch; expectedRevision: string };

export type CalendarWrite =
  | { action: "notes"; id: string; expectedRevision: string }
  | { action: "create"; input: PluginCalendarInput; requestId?: string; requestHash?: string }
  | {
      action: "update";
      id: string;
      patch: PluginCalendarPatch;
      expectedRevision: string;
      scope?: PluginCalendarRecurrenceScope;
    }
  | {
      action: "delete";
      id: string;
      expectedRevision: string;
      scope?: PluginCalendarRecurrenceScope;
    };

/** 插件实体的存取：只读写本插件的实体；参数已校验，返回值由 PluginHost 复制后交给插件。 */
/** 校验后的实体查询；kind 的索引声明已代入条件与排序 */
export interface EntityQueryFilter {
  kind?: string;
  where: PluginQueryCondition[];
  titleContains?: string;
}

/** 校验后的新建实体参数 */
export type EntityCreateInput = Required<Omit<PluginOwnEntityInput, "content">> & {
  meta: PluginOwnEntityMeta;
  content?: PluginContentInput;
};

export interface EntitiesAdapter {
  /** indexes：类型声明的索引字段，宿主写入前核对 meta 中对应字段的类型 */
  create(
    context: PluginContext,
    input: EntityCreateInput,
    indexes: PluginIndexes
  ): Promise<PluginOwnEntity>;
  get(context: PluginContext, id: string): Promise<PluginOwnEntity | null>;
  find(context: PluginContext, kind: string, key: string): Promise<PluginOwnEntity | null>;
  query(
    context: PluginContext,
    query: EntityQueryFilter & { orderBy: PluginQueryOrder[]; cursor?: string; limit: number }
  ): Promise<PluginPage<PluginOwnEntity>>;
  count(context: PluginContext, filter: EntityQueryFilter): Promise<number>;
  /** indexes：各已声明类型的索引字段，宿主按实体的类型核对 meta */
  update(
    context: PluginContext,
    id: string,
    patch: PluginOwnEntityPatch,
    expectedRevision: string,
    indexes: Record<string, PluginIndexes>
  ): Promise<PluginOwnEntity>;
  /** 删除后由用户在插件详情页恢复，宿主负责记录可恢复的快照 */
  delete(context: PluginContext, id: string, expectedRevision: string): Promise<void>;
  /** 引用了本插件某项内容的来源；entity 为 null 表示不属于卡片 / 文章 / 项目文档，宿主只计数 */
  backlinks(
    context: PluginContext,
    id: string
  ): Promise<
    Array<
      { entity: Exclude<ContentOwnerEntity, "calendar-event"> | null; id: string } & Omit<
        PluginOwnEntityBacklink,
        "ref"
      >
    >
  >;
  /** 宿主登记类型名、图标与打开方式，供检索结果、打开与 @ 使用；停用时由返回值注销 */
  registerKind?(context: PluginContext, definition: PluginOwnEntityKind): Disposable;
}

/**
 * 插件记录的存取：只读写本插件的记录；参数已校验，indexes 为集合声明的索引字段，
 * 宿主写入前据此核对 data。新记录的 ID 由 PluginHost 生成。
 */
export interface RecordsAdapter {
  insert(
    context: PluginContext,
    collection: string,
    record: { id: string; data: PluginRecordData },
    indexes: PluginIndexes
  ): Promise<PluginRecord>;
  get(context: PluginContext, collection: string, id: string): Promise<PluginRecord | null>;
  query(
    context: PluginContext,
    collection: string,
    query: {
      where: PluginQueryCondition[];
      orderBy: PluginQueryOrder[];
      cursor?: string;
      limit: number;
    }
  ): Promise<PluginPage<PluginRecord>>;
  count(context: PluginContext, collection: string, where: PluginQueryCondition[]): Promise<number>;
  update(
    context: PluginContext,
    collection: string,
    id: string,
    data: PluginRecordData,
    expectedRevision: string,
    indexes: PluginIndexes
  ): Promise<PluginRecord>;
  delete(
    context: PluginContext,
    collection: string,
    id: string,
    expectedRevision: string
  ): Promise<void>;
}

/**
 * 插件关联的存取：来源须是本插件的内容。readable 为插件是否已获准读取目标的类型，
 * 宿主据此与用户选择过的引用判断目标是否可关联。新关联的 ID 由 PluginHost 生成。
 */
export interface LinksAdapter {
  add(
    context: PluginContext,
    link: { id: string; from: string; to: PluginEntityRef; role: string; data: PluginLinkData },
    readable: boolean
  ): Promise<PluginLink>;
  list(context: PluginContext, from: string, role?: string): Promise<PluginLink[]>;
  remove(context: PluginContext, id: string): Promise<void>;
  reorder(context: PluginContext, from: string, ids: string[]): Promise<void>;
}

/** 事务里的一条写入，参数已按单独调用时的规则校验；不带 expectedRevision 即不核对版本 */
export type PluginTransactionOp =
  | { op: "entity.create"; id: string; input: EntityCreateInput; indexes: PluginIndexes }
  | {
      op: "entity.update";
      id: string;
      patch: PluginOwnEntityPatch;
      expectedRevision?: string;
      indexes: Record<string, PluginIndexes>;
    }
  | { op: "entity.delete"; id: string; expectedRevision?: string }
  | {
      op: "record.insert";
      collection: string;
      id: string;
      data: PluginRecordData;
      indexes: PluginIndexes;
    }
  | {
      op: "record.update";
      collection: string;
      id: string;
      data: PluginRecordData;
      expectedRevision?: string;
      indexes: PluginIndexes;
    }
  | { op: "record.delete"; collection: string; id: string; expectedRevision?: string }
  | {
      op: "link.add";
      id: string;
      from: string;
      to: PluginEntityRef;
      role: string;
      data: PluginLinkData;
      readable: boolean;
    }
  | { op: "link.remove"; id: string }
  | { op: "link.reorder"; from: string; ids: string[] };

/** 原子提交：宿主在一个数据库事务里按顺序执行，任何一条失败全部回滚 */
export interface TransactionAdapter {
  /** 预留一个插件内容 ID，供同一事务里新建时使用 */
  reserveEntityId(context: PluginContext): Promise<string>;
  commit(context: PluginContext, ops: PluginTransactionOp[]): Promise<void>;
}

/** 选择与打开由宿主界面完成；参数已校验，返回值由 PluginHost 复制后交给插件。 */
export interface AppAdapter {
  openWeb?(context: PluginContext, url: string): Promise<void>;
  pick(
    context: PluginContext,
    plugin: PluginOwner,
    options: Required<PluginPickOptions>
  ): Promise<PluginPickedEntity[]>;
  /** 系统选择对话框；取消返回空数组。不实现时插件调用会拒绝 */
  pickLocalPaths?(
    context: PluginContext,
    options: Required<Omit<PluginLocalPathOptions, "title">> & { title?: string }
  ): Promise<string[]>;
  open(
    context: PluginContext,
    ref: PluginEntityRef,
    options: { placement: "page" | "window" | "dock"; at?: PluginContentLocation }
  ): Promise<void>;
  /** 界面关闭后返回；新建类返回新内容的引用，取消为 null */
  run(
    context: PluginContext,
    plugin: PluginOwner,
    request: PluginAppRunRequest
  ): Promise<PluginEntityRef | null | void>;
  /**
   * 按 refs 顺序返回描述；readable 为插件已获准读取的类型。宿主另放行用户选择过的引用与本插件
   * 自己的内容，其余返回 denied（permission 由 PluginHost 补上）。
   */
  describe(
    context: PluginContext,
    refs: readonly PluginEntityRef[],
    readable: readonly PluginEntityKind[]
  ): Promise<Array<{ status: "ok"; title: string } | { status: "missing" } | { status: "denied" }>>;
}

const MAX_DESCRIBE = 200;

export type PluginAppRunRequest =
  | { action: "content.export"; ref: PluginContentRef; format: PluginExportFormat }
  | { action: "content.present" | "content.share"; ref: PluginContentRef }
  | { action: "card.create"; content?: PluginContentInput; tags?: string[] }
  | { action: "project.insertDocument"; content: PluginContentInput; title?: string }
  | {
      action: "notebook.create";
      title: string;
      sources: PluginEntityRef[];
      from?: PluginEntityRef;
    }
  | {
      action: "chat.start";
      prompt: string;
      context: PluginEntityRef[];
      placement: "page" | "dock";
    };

/** 新建类动作：宿主返回新内容的引用，用户取消为 null */
const CREATING_ACTIONS = new Set<string>([
  "card.create",
  "project.insertDocument",
  "notebook.create",
  "chat.start",
]);
const chatContextKinds = new Set<string>(PLUGIN_CHAT_CONTEXT_KINDS);
const MAX_CHAT_PROMPT = 20_000;
const MAX_CHAT_CONTEXT = 20;
const notebookFromKinds = new Set<string>(PLUGIN_NOTEBOOK_FROM_KINDS);
const MAX_NOTEBOOK_SOURCES = 200;

const entityKinds = new Set<string>(PLUGIN_ENTITY_KINDS);
const appActions = new Set<string>(PLUGIN_APP_ACTIONS);
const exportFormats = new Set<string>(PLUGIN_EXPORT_FORMATS);

const MAX_ENTITY_META = 64 * 1024;

function isComponentType(value: unknown): boolean {
  return (
    typeof value === "function" || !!(value && typeof value === "object" && "$$typeof" in value)
  );
}

function readEntityMeta(value: unknown): PluginOwnEntityMeta {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("meta 必须是对象");
  const meta = copyJson(value) as PluginOwnEntityMeta;
  if (JSON.stringify(meta).length > MAX_ENTITY_META) throw new Error("meta 超过 64 KB");
  return meta;
}

function readEntityKind(value: unknown): PluginOwnEntityKind {
  const definition = value as PluginOwnEntityKind | undefined;
  if (!definition || typeof definition !== "object") throw new Error("类型声明无效");
  assertLocalId(definition.kind);
  const page = definition.open?.page;
  if (typeof page !== "string") throw new Error("open.page 无效");
  assertLocalId(page);
  const params = definition.open.params;
  if (params !== undefined && typeof params !== "function")
    throw new Error("open.params 必须是函数");
  if (definition.mentionable !== undefined && typeof definition.mentionable !== "boolean")
    throw new Error("mentionable 无效");
  const icon = definition.icon;
  if (icon !== undefined && !isComponentType(icon)) throw new Error("icon 必须是 SVG 组件");
  return Object.freeze({
    kind: definition.kind,
    label: readText(definition.label, "类型名", 50),
    ...(icon ? { icon } : {}),
    open: Object.freeze({ page, ...(params ? { params } : {}) }),
    mentionable: definition.mentionable ?? false,
    indexes: readIndexes(definition.indexes, ENTITY_SORT_FIELDS),
  });
}

const ENTITY_SORT_FIELDS = ["createdAt", "updatedAt", "title"] as const;
const RECORD_SORT_FIELDS = ["createdAt", "updatedAt"] as const;
const DEFAULT_RECORD_ORDER: PluginQueryOrder[] = [{ builtin: "createdAt", direction: "asc" }];
const MAX_RECORD_DATA = 64 * 1024;

function readRecordData(value: unknown): PluginRecordData {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("data 必须是对象");
  const data = copyJson(value) as PluginRecordData;
  if (JSON.stringify(data).length > MAX_RECORD_DATA) throw new Error("data 超过 64 KB");
  return data;
}

const MAX_LINK_DATA = 4 * 1024;
const MAX_TRANSACTION_OPS = 500;

/** 事务里的 revision 可以省略；给了就必须有效 */
function readOptionalRevision(options: unknown): string | undefined {
  if (options === undefined) return undefined;
  if (!options || typeof options !== "object") throw new Error("参数无效");
  const revision = (options as PluginTransactionWriteOptions).expectedRevision;
  return revision === undefined ? undefined : readRevision(options);
}

function readReorderIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_REORDER)
    throw new Error(`ids 必须是 1–${MAX_REORDER} 项的数组`);
  const values = ids.map(readId);
  if (new Set(values).size !== values.length) throw new Error("ids 有重复");
  return values;
}
const MAX_REORDER = 1000;

function readLinkOptions(value: unknown): { role: string; data: PluginLinkData } {
  if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value)))
    throw new Error("参数无效");
  const { role = "", data = {} } = (value ?? {}) as PluginLinkOptions;
  if (role !== "") assertLocalId(role);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("data 必须是对象");
  const copy = copyJson(data) as PluginLinkData;
  if (JSON.stringify(copy).length > MAX_LINK_DATA) throw new Error("data 超过 4 KB");
  return { role, data: copy };
}

function readRecordCollection(value: unknown): Required<PluginRecordCollection> {
  const definition = value as PluginRecordCollection | undefined;
  if (!definition || typeof definition !== "object") throw new Error("集合声明无效");
  assertLocalId(definition.name);
  return Object.freeze({
    name: definition.name,
    indexes: readIndexes(definition.indexes, RECORD_SORT_FIELDS),
  });
}
const DEFAULT_ENTITY_ORDER: PluginQueryOrder[] = [{ builtin: "createdAt", direction: "desc" }];
const MAX_QUERY_CURSOR = 16 * 1024;

function readRunRequest(action: unknown, options: unknown): PluginAppRunRequest {
  if (typeof action !== "string" || !appActions.has(action)) throw new Error("未知的动作");
  if (action === "card.create") {
    const raw = options ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("参数无效");
    const { content, tags } = raw as { content?: unknown; tags?: unknown };
    return {
      action,
      ...(content !== undefined
        ? { content: readContentInput(content, { allowEmpty: true }) }
        : {}),
      ...(tags !== undefined ? { tags: readTags(tags) } : {}),
    };
  }
  if (action === "chat.start") {
    const raw = options ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("参数无效");
    const { prompt, context, placement } = raw as {
      prompt?: unknown;
      context?: unknown;
      placement?: unknown;
    };
    if (context !== undefined && (!Array.isArray(context) || context.length > MAX_CHAT_CONTEXT))
      throw new Error(`context 必须是数组，最多 ${MAX_CHAT_CONTEXT} 项`);
    const refs = (context ?? []).map(readEntityRef);
    if (refs.some(ref => !chatContextKinds.has(ref.kind)))
      throw new Error("对话上下文只支持卡片、文章与项目文档");
    if (placement !== undefined && placement !== "page" && placement !== "dock")
      throw new Error("placement 无效");
    return {
      action,
      prompt: prompt === undefined ? "" : readText(prompt, "提示词", MAX_CHAT_PROMPT, true),
      context: refs,
      placement: placement ?? "page",
    };
  }
  if (action === "notebook.create") {
    const raw = options ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("参数无效");
    const { title, sources, from } = raw as { title?: unknown; sources?: unknown; from?: unknown };
    if (sources !== undefined && (!Array.isArray(sources) || sources.length > MAX_NOTEBOOK_SOURCES))
      throw new Error(`sources 必须是数组，最多 ${MAX_NOTEBOOK_SOURCES} 项`);
    const source = from === undefined ? undefined : readEntityRef(from);
    if (source && !notebookFromKinds.has(source.kind))
      throw new Error("这类内容不能作为 Notebook 的来源");
    return {
      action,
      title: readText(title, "标题", MAX_TITLE),
      sources: (sources ?? []).map(readEntityRef),
      ...(source ? { from: source } : {}),
    };
  }
  if (action === "project.insertDocument") {
    const raw = options ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("参数无效");
    const { content, title } = raw as { content?: unknown; title?: unknown };
    if (content === undefined) throw new Error("缺少要插入的正文");
    return {
      action,
      content: readContentInput(content, { allowEmpty: true, share: true }),
      ...(title !== undefined ? { title: readText(title, "标题", MAX_TITLE) } : {}),
    };
  }
  const value = options as { ref?: unknown; format?: unknown } | undefined;
  if (typeof value?.ref !== "string" || !value.ref) throw new Error("正文引用无效");
  if (action !== "content.export")
    return { action: action as "content.present" | "content.share", ref: value.ref };
  if (typeof value.format !== "string" || !exportFormats.has(value.format))
    throw new Error("导出格式无效");
  return { action, ref: value.ref, format: value.format as PluginExportFormat };
}

/** 打开位置与定位按宿主能力限定：独立窗口与停靠栏只开正文实体（停靠栏另开主对话），定位只对有正文的内容 */
const WINDOW_KINDS = new Set<string>(["card", "article", "document"]);
const DOCK_KINDS = new Set<string>(["card", "article", "document", "diary", "chat-session"]);
const LOCATABLE_KINDS = new Set<string>(["card", "article", "document", "diary", "plugin-entity"]);

function readOpenOptions(
  ref: PluginEntityRef,
  value: unknown
): { placement: "page" | "window" | "dock"; at?: PluginContentLocation } {
  const raw = value ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("打开选项无效");
  const { placement = "page", at } = raw as { placement?: unknown; at?: unknown };
  if (placement !== "page" && placement !== "window" && placement !== "dock")
    throw new Error("placement 无效");
  if (placement === "window" && !WINDOW_KINDS.has(ref.kind))
    throw new Error("只有卡片、文章与项目文档能在独立窗口打开");
  if (placement === "dock" && !DOCK_KINDS.has(ref.kind))
    throw new Error("只有卡片、文章、项目文档、日记与对话能在停靠栏打开");
  if (at === undefined) return { placement };
  const block = (at as { block?: unknown } | null)?.block;
  if (!Number.isSafeInteger(block) || (block as number) < 0) throw new Error("at.block 无效");
  if (!LOCATABLE_KINDS.has(ref.kind)) throw new Error("这类内容不支持定位");
  if (placement === "window") throw new Error("独立窗口不支持定位");
  return { placement, at: { block: block as number } };
}

function readEntityRef(value: unknown): PluginEntityRef {
  const ref = value as PluginEntityRef | undefined;
  if (!ref || !entityKinds.has(ref.kind)) throw new Error("内容类型无效");
  return { kind: ref.kind, id: readId(ref.id) };
}

/**
 * 宿主事件源：只负责投递本工作区的事件，类型与权限过滤由 PluginHost 完成。
 * entity.* 与 record.* 只投递 context 所属插件自己的实体与记录。
 */
export interface EventsAdapter {
  subscribe(context: PluginContext, listener: (event: PluginDomainEvent) => void): Disposable;
}

const ENTITY_PERMISSIONS: Record<ReadableEntity, PluginPermission> = {
  card: "cards:read",
  article: "articles:read",
  document: "documents:read",
  whiteboard: "whiteboards:read",
  project: "projects:read",
  notebook: "notebooks:read",
  material: "materials:read",
  "chat-session": "chats:read",
};
/** 有标签、可按 tag 查询的实体 */
const TAGGED_ENTITIES = new Set<ReadableEntity>(["card", "article", "document", "whiteboard"]);
const WRITE_PERMISSIONS: Record<DataEntity, PluginPermission> = {
  card: "cards:write",
  article: "articles:write",
  document: "documents:write",
  whiteboard: "whiteboards:write",
  project: "projects:write",
};

const MAX_TITLE = 500;
const MAX_DESCRIPTION = 10_000;
/** 各类可修改的字段；description 可清空 */
const PATCH_FIELDS: Record<DataEntity, Record<string, FieldRule>> = {
  card: { tags: "tags", pinned: "boolean" },
  article: { title: MAX_TITLE, tags: "tags", pinned: "boolean" },
  document: { title: MAX_TITLE, tags: "tags" },
  whiteboard: {
    title: MAX_TITLE,
    description: { max: MAX_DESCRIPTION, allowEmpty: true },
    tags: "tags",
  },
  project: { title: MAX_TITLE, archived: "boolean", pinned: "boolean" },
};
/** 访问一份正文所需的权限候选：拥有任一所属实体的读取（写入）权限即可；正文接口与组件层共用。 */
export function contentPermissions(
  owners: readonly ContentAccessOwner[],
  mode: "read" | "write"
): PluginPermission[] {
  const table = mode === "read" ? ENTITY_PERMISSIONS : WRITE_PERMISSIONS;
  return [
    ...new Set(
      owners.map(owner =>
        owner === "calendar-event"
          ? mode === "read"
            ? ("calendar:read" as const)
            : ("calendar:write" as const)
          : owner === "todo"
            ? mode === "read"
              ? "todos:read"
              : "todos:write"
            : table[owner]
      )
    ),
  ];
}
const DELETE_PERMISSIONS: Record<DeletableEntity, PluginPermission> = {
  card: "cards:delete",
  article: "articles:delete",
  document: "documents:delete",
  whiteboard: "whiteboards:delete",
  project: "projects:delete",
};

const MAX_MARKDOWN = CONTENT_INPUT_LIMITS.markdown;

function readText(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()) || value.length > max)
    throw new Error(`${name}无效`);
  return value;
}

const MAX_PATH_FILTERS = 20;

function readLocalPathOptions(
  options: PluginLocalPathOptions
): Required<Omit<PluginLocalPathOptions, "title">> & { title?: string } {
  if (options?.type !== "file" && options?.type !== "directory") throw new Error("type 无效");
  if (options.multiple !== undefined && typeof options.multiple !== "boolean")
    throw new Error("multiple 无效");
  const filters = options.filters ?? [];
  if (!Array.isArray(filters) || filters.length > MAX_PATH_FILTERS) throw new Error("filters 无效");
  return {
    type: options.type,
    multiple: options.multiple ?? false,
    ...(options.title === undefined ? {} : { title: readText(options.title, "标题", 100) }),
    filters:
      options.type === "file"
        ? filters.map(filter => {
            const extensions = filter?.extensions;
            if (
              !Array.isArray(extensions) ||
              !extensions.length ||
              extensions.length > 50 ||
              extensions.some(ext => typeof ext !== "string" || !/^(\*|[\w-]{1,20})$/.test(ext))
            )
              throw new Error("filters 无效");
            return { name: readText(filter.name, "筛选名称", 100), extensions: [...extensions] };
          })
        : [],
  };
}

function readTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error("标签无效");
  return [...new Set(value.map(tag => readText(tag, "标签", 200).trim()))];
}

function readRevision(options: unknown): string {
  const revision = (options as PluginWriteOptions | undefined)?.expectedRevision;
  if (typeof revision !== "string" || !revision) throw new Error("缺少 expectedRevision");
  return revision;
}

function readId(id: unknown): string {
  if (typeof id !== "string" || !id || id.length > 200) throw new Error("ID 无效");
  return id;
}

/** 字段规则：数字为非空字符串的最大长度，对象形式可允许空串；meta 为插件自有内容的 meta */
type FieldRule =
  | "event-location"
  | "calendar-recurrence"
  | "parent-id"
  | "todo-priority"
  | "todo-tags"
  | "todo-rule"
  | "todo-reminders"
  | number
  | { max: number; allowEmpty: true }
  | "boolean"
  | "tags"
  | "nullable-time"
  | "meta"
  | "reminders"
  | "content";

/** 按字段表读取输入：string 可带最大长度，tags 为标签数组；required 中的字段必填，至少要有一个字段 */
function readFields<T>(
  value: unknown,
  fields: Record<string, FieldRule>,
  required: readonly string[] = []
): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("参数无效");
  const result: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(fields)) {
    const item = (value as Record<string, unknown>)[key];
    if (item === undefined) {
      if (required.includes(key)) throw new Error(`缺少 ${key}`);
      continue;
    }
    if (rule === "boolean") {
      if (typeof item !== "boolean") throw new Error(`${key} 无效`);
      result[key] = item;
    } else if (rule === "event-location") {
      if (
        item !== null &&
        (typeof item !== "string" || Array.from(item).length > MAX_EVENT_LOCATION_LENGTH)
      )
        throw new Error("日程地点无效");
      result[key] = item;
    } else if (rule === "calendar-recurrence") {
      result[key] = readCalendarRecurrenceRule(item);
    } else if (rule === "parent-id") result[key] = item === null ? null : readTodoParentId(item);
    else if (rule === "todo-priority") {
      if (!isTodoPriority(item)) throw new Error("待办优先级无效");
      result[key] = item;
    } else if (rule === "todo-tags") {
      if (!Array.isArray(item) || !item.every(tag => typeof tag === "string"))
        throw new Error("待办标签必须是文本数组");
      result[key] = normalizeTodoTags(item);
    } else if (rule === "todo-rule") result[key] = readTodoRule(item);
    else if (rule === "todo-reminders") result[key] = readTodoReminders(item);
    else if (rule === "reminders") {
      if (!Array.isArray(item)) throw new Error("提醒列表无效");
      result[key] = item.map(value => {
        if (!value || typeof value !== "object" || !Number.isSafeInteger(value.offsetMs))
          throw new Error("提醒偏移须为安全整数毫秒");
        return { offsetMs: value.offsetMs };
      });
    } else if (rule === "content") result[key] = readContentInput(item, { allowEmpty: true });
    else if (rule === "meta") result[key] = readEntityMeta(item);
    else if (rule === "tags") result[key] = readTags(item);
    else if (rule === "nullable-time") result[key] = item === null ? null : readText(item, key, 64);
    else if (typeof rule === "object") result[key] = readText(item, key, rule.max, true);
    else result[key] = readText(item, key, rule);
  }
  if (!Object.keys(result).length) throw new Error("没有要修改的字段");
  return result as T;
}

function readDocumentMove(value: unknown): PluginDocumentMove {
  const move = value as Partial<PluginDocumentMove> | undefined;
  if (!move || typeof move !== "object") throw new Error("移动参数无效");
  const parent = (id: unknown) => (id === null ? null : readId(id));
  if (move.from === undefined || move.to === undefined) throw new Error("移动需要 from 与 to");
  if (move.index !== undefined && (!Number.isSafeInteger(move.index) || (move.index as number) < 0))
    throw new Error("index 必须是非负整数");
  return {
    projectId: readId(move.projectId),
    from: parent(move.from),
    to: parent(move.to),
    ...(move.index !== undefined ? { index: move.index } : {}),
  };
}

function readContentEdit(value: unknown): PluginContentEdit {
  const edit = value as PluginContentEdit | undefined;
  switch (edit?.op) {
    case "append":
    case "prepend":
      return { op: edit.op, content: readContentInput(edit.content, { allowEmpty: false }) };
    case "replaceAll":
      return { op: edit.op, content: readContentInput(edit.content, { allowEmpty: true }) };
    case "replaceText":
      return {
        op: edit.op,
        find: readText(edit.find, "find", MAX_MARKDOWN),
        markdown: readText(edit.markdown, "markdown", MAX_MARKDOWN, true),
      };
    default:
      throw new Error("未知的正文修改");
  }
}

function readLimit(value: unknown, max: number): number {
  if (value === undefined) return Math.min(50, max);
  if (!Number.isSafeInteger(value) || (value as number) < 1 || (value as number) > max)
    throw new Error(`limit 必须是 1–${max} 的整数`);
  return value as number;
}

/** 只保留约定字段并校验类型，避免把任意对象透传给宿主命令。 */
function pickQuery<T extends object>(
  value: unknown,
  fields: Record<string, "string" | "number" | "boolean">
): Partial<T> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("查询参数无效");
  const result: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(fields)) {
    const item = (value as Record<string, unknown>)[key];
    if (item === undefined) continue;
    if (typeof item !== type || (type === "number" && !Number.isSafeInteger(item)))
      throw new Error(`查询参数 ${key} 无效`);
    result[key] = item;
  }
  return result as Partial<T>;
}

export interface MaterialsAdapter {
  actions(context: PluginContext, ref: PluginMaterialRef): Promise<PluginMaterialAction[]>;
}

export interface MCPAdapter {
  register(
    context: PluginContext,
    definition: PluginMCPDefinition,
    owner: PluginOwner & { executionIdentity: string }
  ): Disposable;
}

export interface ChatAdapter {
  prepare(
    context: PluginContext,
    definition: PluginToolRendererDefinition
  ): Promise<() => Disposable>;
}

export type PluginState =
  | "disabled"
  | "activating"
  | "active"
  | "deactivating"
  | "failed"
  | "restart-required";

export interface CommandInfo {
  id: string;
  pluginId: string;
  pluginName: string;
  title: string;
}

/** 贡献的归属插件，供宿主展示来源。 */
export interface PluginOwner {
  id: string;
  name: string;
}

/** 插件激活后实际注册的贡献类别，供管理界面展示「此插件提供」。 */
export type PluginContributionKind =
  | "page"
  | "navigation"
  | "sidebar"
  | "command"
  | "settings"
  | "sync"
  | "upload"
  | "tts"
  | "asr"
  | "images"
  | "embeddings"
  | "video"
  | "audio"
  | "publish"
  | "mcp"
  | "chat"
  | "skill"
  | "ai"
  | "editor"
  | "whiteboard"
  | "excerpts"
  | "home"
  | "action"
  | "entity-panel"
  | "agent-extension-provider"
  | "notebook-output"
  | "importer";

export interface PluginInfo {
  backend?: import("./package").PluginBackendManifest;
  id: string;
  name: string;
  version: string;
  state: PluginState;
  error?: string;
  /** manifest 声明的业务数据权限上限 */
  permissions?: readonly PluginPermission[];
  i18n?: import("./catalog-i18n").PluginManifestI18n;
  locales?: readonly string[];
}

interface Activation {
  messages?: I18nDefinition;
  i18n?: I18nRuntime;
  context?: PluginContext;
  windows?: PluginContext["windows"];
  contributions: Map<PluginContributionKind, number>;
  ai?: PluginAIFeatures;
  controller: AbortController;
  resources: Disposable[];
  instance?: PluginInstance;
  onActivated: Array<() => void>;
  beforeActivated: Array<() => void>;
}

function tally(activation: Activation, kind: PluginContributionKind, delta: number) {
  if (delta) activation.contributions.set(kind, (activation.contributions.get(kind) ?? 0) + delta);
}

type PluginMetadata = Pick<PluginDefinition, "id" | "name" | "version" | "apiVersion"> & {
  readonly backend?: import("./package").PluginBackendManifest;
  readonly permissions?: readonly PluginPermission[];
  /** manifest 声明的包内 Skill 目录；Skill 由宿主从包文件读取，这里只计入贡献。 */
  readonly skills?: readonly string[];
  /** manifest 传入多语言展示元信息；registerTrusted 传入的 PluginDefinition.i18n 为运行时词典，不作为展示元信息。 */
  readonly i18n?: import("./catalog-i18n").PluginManifestI18n | I18nDefinition;
  readonly locales?: readonly string[];
};
type StoredPluginMetadata = Omit<PluginMetadata, "i18n"> & {
  readonly i18n?: import("./catalog-i18n").PluginManifestI18n;
};
const isManifestI18n = (
  value: PluginMetadata["i18n"]
): value is import("./catalog-i18n").PluginManifestI18n =>
  Boolean(
    value && typeof value === "object" && !("fallbackLocale" in value && "resources" in value)
  );
type WindowBinding = (
  context: PluginContext,
  definition: Omit<PluginDefinition, "windows"> & {
    readonly windows?: readonly PluginWindowDefinition[];
  }
) => Promise<
  | {
      api: NonNullable<PluginContext["windows"]>;
      ready(): Promise<void>;
    }
  | undefined
>;

type DefinitionResolver = (signal: AbortSignal) => PluginDefinition | Promise<PluginDefinition>;

interface Entry {
  metadata: StoredPluginMetadata;
  packageManifest?: JsonValue;
  resolveDefinition: DefinitionResolver;
  bindWindows?: WindowBinding;
  state: PluginState;
  activation?: Activation;
  pending: Promise<void>;
  removing?: boolean;
  error?: string;
}

interface RegisteredCommand {
  info: CommandInfo;
  entry: Entry;
  activation: Activation;
  run: PluginCommand["run"];
}

type MutablePluginContext = { -readonly [K in keyof PluginContext]: PluginContext[K] };

/** context() 的共享运行时：同一激活实例的登记、权限与数据访问闭包，供各域构建方法使用 */
interface ContextDeps {
  context: PluginContext;
  entry: Entry;
  activation: Activation;
  scope: StorageScope;
  pages: WeakMap<
    PluginPageHandle,
    { id: string; active: () => boolean; navigation: Set<Disposable> }
  >;
  mcps: Map<string, PluginMCPDefinition>;
  owner: PluginOwner;
  declared: Set<PluginPermission>;
  register(resource: Disposable): Disposable;
  registerAs(kind: PluginContributionKind, resource: Disposable): Disposable;
  permissionsAdapter(): PermissionsAdapter;
  assertDeclared(permissions: readonly PluginPermission[]): void;
  guard(permission: PluginPermission): Promise<void>;
  dataAdapter(): DataAdapter;
  deliver<T>(value: unknown): T;
  entityKindDefinitions: Map<string, PluginOwnEntityKind>;
  recordCollections: Map<string, Required<PluginRecordCollection>>;
  collectionOf(name: unknown): Required<PluginRecordCollection>;
  kindIndexes(kind: string): PluginIndexes;
  allKindIndexes(): Record<string, PluginIndexes>;
  readEntityCreate(input: unknown): { input: EntityCreateInput; indexes: PluginIndexes };
  readEntityPatch(patch: unknown): PluginOwnEntityPatch;
  readLinkAdd(
    from: unknown,
    to: unknown,
    options: unknown
  ): Promise<{
    from: string;
    to: PluginEntityRef;
    role: string;
    data: PluginLinkData;
    readable: boolean;
  }>;
}

export interface NotificationsAdapter {
  send(context: PluginContext, plugin: PluginOwner, options: PluginNotificationOptions): Disposable;
}

/** 宿主语音输入：授权已由 PluginHost 检查；signal 在插件停用时同样中止 */
export interface SpeechAdapter {
  unavailableReason(): string | null;
  start(
    context: PluginContext,
    options: { signal: AbortSignal; onPreview(text: string): void }
  ): Promise<PluginSpeechSession>;
}

/** 宿主语音合成：授权已由 PluginHost 检查；signal 在插件停用时同样中止，届时宿主须释放会话 */
export interface TTSSynthesisAdapter {
  unavailableReason(): string | null;
  open(
    context: PluginContext,
    signal: AbortSignal
  ): Promise<{
    providerName: string;
    textInstructions?: string;
    getVoices(signal: AbortSignal): Promise<TTSVoice[]>;
    synthesize(request: TTSSynthesizeRequest, signal: AbortSignal): Promise<TTSAudio>;
    close(): Promise<void>;
  }>;
}

/** prepare 的返回值：只取公开字段，文字长度按提示词预算收窄 */
function readNotebookOutputPlan(value: unknown): PluginNotebookOutputPlan {
  if (!value || typeof value !== "object") throw new Error("prepare 必须返回任务说明");
  const plan = value as Record<string, unknown>;
  if (typeof plan.entity !== "string" || !/^\d+$/.test(plan.entity))
    throw new Error("prepare 返回的 entity 必须是插件实体 ID");
  if (typeof plan.title !== "string" || !plan.title.trim()) throw new Error("prepare 需要 title");
  if (typeof plan.instructions !== "string" || !plan.instructions.trim())
    throw new Error("prepare 需要 instructions");
  if (plan.instructions.length > 20000) throw new Error("instructions 最多 20000 字");
  const reminders = plan.reminders;
  if (
    reminders !== undefined &&
    (!Array.isArray(reminders) ||
      reminders.length > 20 ||
      reminders.some(item => typeof item !== "string" || item.length > 500))
  )
    throw new Error("reminders 最多 20 条，每条最多 500 字");
  return Object.freeze({
    entity: plan.entity,
    title: plan.title.trim().slice(0, 100),
    instructions: plan.instructions,
    ...(reminders ? { reminders: Object.freeze([...(reminders as string[])]) } : {}),
  });
}

/** 只接收宿主显式信任的代码；此宿主不提供第三方沙箱或授权界面。 */
export class PluginHost {
  private readonly entries = new Map<string, Entry>();
  private readonly commands = new Map<string, RegisteredCommand>();
  private closed = false;
  private disposal?: Promise<void>;
  private revision = 0;
  private readonly listeners = new Set<() => void>();
  private readonly restartRequired: Set<string>;
  private readonly unsubscribeEnvironment: (() => void) | undefined;
  private readonly environmentSource: PluginEnvironmentSource | undefined;

  constructor(
    private readonly options: {
      workspaceId: string;
      environment?: PluginEnvironmentInput;
      environmentSource?: PluginEnvironmentSource;
      navigation?: {
        registerEntry(context: PluginContext, definition: PluginNavigationEntry): Disposable;
      };
      backend?: (context: PluginContext) => import("./backend").PluginBackendClient;
      storage: StorageAdapter;
      secrets?: (scope: StorageScope) => PluginContext["secrets"];
      pages?: PagesAdapter;
      ai?: {
        bind(
          plugin: PluginOwner,
          features: readonly PluginAIFeature[],
          signal: AbortSignal
        ): Promise<PluginAIFeatures>;
        bindCapability?(
          plugin: PluginOwner,
          capability: PluginAICapability,
          signal: AbortSignal
        ): Promise<PluginAICapabilityClient>;
      };
      settings?: SettingsAdapter;
      publish?: {
        register(context: PluginContext, definition: PublishProviderDefinition): Disposable;
      };
      sync?: { register(context: PluginContext, definition: SyncProviderDefinition): Disposable };
      upload?: {
        register(context: PluginContext, definition: UploadProviderDefinition): Disposable;
        uploadRemote?(file: UploadFile, signal: AbortSignal): Promise<string>;
        save?(file: UploadFile, signal: AbortSignal): Promise<string>;
      };
      tts?: { register(context: PluginContext, definition: TTSProviderDefinition): Disposable };
      ttsSynthesis?: TTSSynthesisAdapter;
      asr?: { register(context: PluginContext, definition: ASRProviderDefinition): Disposable };
      websocket?: PluginWebSocket;
      images?: {
        register(context: PluginContext, definition: ImageProviderDefinition): Disposable;
      };
      embeddings?: {
        register(context: PluginContext, definition: EmbeddingProviderDefinition): Disposable;
      };
      video?: {
        register(context: PluginContext, definition: VideoProviderDefinition): Disposable;
      };
      audio?: {
        register(context: PluginContext, definition: AudioProviderDefinition): Disposable;
      };
      sidebar?: SidebarAdapter;
      home?: HomeAdapter;
      actions?: ActionsAdapter;
      textDecorations?: {
        register(
          context: PluginContext,
          provider: PluginTextDecorationProvider,
          owner: { readonly name: string }
        ): PluginTextDecorationHandle;
      };
      importers?: {
        register(context: PluginContext, definition: ImporterDefinition): Disposable;
      };
      views?: ViewsAdapter;
      notebooks?: NotebooksAdapter;
      excerpts?: ExcerptsAdapter;
      materials?: MaterialsAdapter;
      materialActionFeedback?: { success(label: string): void; error(message: string): void };
      flashcards?: FlashcardsAdapter;
      mcp?: MCPAdapter;
      chat?: ChatAdapter;
      agentExtensions?: {
        expose?(
          context: Pick<PluginContext, "pluginId" | "workspaceId" | "signal">,
          reference: AgentPluginServiceRef,
          definition: AgentPluginServiceDefinition
        ): Disposable;
        runtime?(
          context: Pick<PluginContext, "pluginId" | "workspaceId" | "signal">,
          manifest: JsonValue,
          entry: string,
          signal: AbortSignal
        ): Disposable & { readonly ready: Promise<AgentRuntimeModuleRef> };
        register(
          context: Pick<PluginContext, "pluginId" | "workspaceId" | "signal">,
          provider: AgentExtensionProvider
        ): Disposable;
      };
      permissions?: PermissionsAdapter;
      entities?: EntitiesAdapter;
      records?: RecordsAdapter;
      links?: LinksAdapter;
      transaction?: TransactionAdapter;
      data?: DataAdapter;
      events?: EventsAdapter;
      app?: AppAdapter;
      notifications?: NotificationsAdapter;
      speech?: SpeechAdapter;
      fetch?: (
        input: RequestInfo | URL,
        init?: RequestInit,
        owner?: { pluginId: string }
      ) => Promise<Response>;
      services?: PluginServices;
      /** 同一运行环境重建宿主时共享，避免旧副作用未结束就重启插件。 */
      restartRequired?: Set<string>;
    }
  ) {
    if (!options.workspaceId.trim()) throw new Error("插件宿主需要明确的工作区身份");
    if (options.environment && options.environmentSource)
      throw new Error("环境快照与环境源不能同时提供");
    this.environmentSource =
      options.environmentSource ??
      (options.environment ? createPluginEnvironmentStore(options.environment) : undefined);
    if (this.environmentSource) snapshotPluginEnvironment(this.environmentSource.getSnapshot());
    this.options = Object.freeze({
      ...options,
      ...(options.environment
        ? { environment: snapshotPluginEnvironment(options.environment) }
        : {}),
    });
    this.restartRequired = options.restartRequired ?? new Set();
    let locale = this.environmentSource?.getSnapshot().locale;
    this.unsubscribeEnvironment = this.environmentSource?.subscribe(() => {
      const next = this.environmentSource?.getSnapshot().locale;
      if (next === locale) return;
      locale = next;
      this.changed();
    });
  }

  getRevision = (): number => this.revision;

  subscribe = (listener: () => void): (() => void) => {
    if (this.closed) return () => undefined;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 权限只能随登记声明（本地包来自 manifest），不能由插件运行时追加。 */
  registerTrusted(
    definition: PluginDefinition & Pick<PluginMetadata, "permissions" | "backend" | "skills">,
    bindWindows?: WindowBinding
  ): void {
    const snapshot = Object.freeze({ ...definition });
    this.register(definition, () => snapshot, bindWindows);
  }

  /** 包入口在启用时加载，静态贡献与生命周期统一由宿主处理。 */
  registerDeferred(
    metadata: PluginMetadata,
    resolveDefinition: DefinitionResolver,
    bindWindows?: WindowBinding,
    packageManifest?: unknown
  ): void {
    this.register(metadata, resolveDefinition, bindWindows, packageManifest);
  }

  private register(
    definition: PluginMetadata,
    resolveDefinition: DefinitionResolver,
    bindWindows?: WindowBinding,
    packageManifest?: unknown
  ): void {
    this.assertOpen();
    assertLocalId(definition.id);
    if (definition.apiVersion !== 1) throw new Error("不支持的插件 API 版本");
    if (!definition.name.trim() || !definition.version.trim()) throw new Error("插件元信息不完整");
    if (this.entries.has(definition.id)) throw new Error(`插件已注册：${definition.id}`);
    this.entries.set(definition.id, {
      ...(packageManifest === undefined ? {} : { packageManifest: agentJson(packageManifest) }),
      metadata: Object.freeze({
        id: definition.id,
        name: definition.name,
        version: definition.version,
        apiVersion: definition.apiVersion,
        ...(definition.backend ? { backend: structuredClone(definition.backend) } : {}),
        ...(definition.permissions?.length
          ? { permissions: Object.freeze([...definition.permissions]) }
          : {}),
        ...(definition.skills?.length ? { skills: Object.freeze([...definition.skills]) } : {}),
        ...(isManifestI18n(definition.i18n) ? { i18n: structuredClone(definition.i18n) } : {}),
        ...(definition.locales?.length ? { locales: Object.freeze([...definition.locales]) } : {}),
      }),
      resolveDefinition,
      bindWindows,
      state: this.restartRequired.has(definition.id) ? "restart-required" : "disabled",
      pending: Promise.resolve(),
    });
    this.changed();
  }

  getState(id: string): PluginState {
    return this.entry(id).state;
  }

  /** 仅统计已启用插件；停用后贡献已回收，返回空对象。 */
  listContributions(id: string): Partial<Record<PluginContributionKind, number>> {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== "active" || !entry.activation) return {};
    return Object.fromEntries([...entry.activation.contributions].filter(([, count]) => count > 0));
  }

  listPlugins(): PluginInfo[] {
    return [...this.entries.values()].map(({ metadata, state, error }) => ({
      id: metadata.id,
      name: metadata.name,
      version: metadata.version,
      state,
      ...(error === undefined ? {} : { error }),
      ...(metadata.permissions ? { permissions: metadata.permissions } : {}),
      ...(metadata.backend ? { backend: structuredClone(metadata.backend) } : {}),
      ...(metadata.i18n ? { i18n: metadata.i18n } : {}),
      ...(metadata.locales ? { locales: metadata.locales } : {}),
    }));
  }

  enable(id: string): Promise<void> {
    this.assertOpen();
    const entry = this.entry(id);
    return this.enqueue(entry, async () => {
      this.assertOpen();
      if (entry.removing) throw new Error("插件正在注销");
      if (this.restartRequired.has(id)) throw new Error("插件清理未能确认完成，请重启应用后再启用");
      if (entry.state === "active") return;
      entry.error = undefined;
      entry.state = "activating";
      this.changed();
      try {
        const activation: Activation = {
          controller: new AbortController(),
          resources: [],
          contributions: new Map(),
          onActivated: [],
          beforeActivated: [],
        };
        entry.activation = activation;
        await waitForLifecycle(
          async () => {
            const definition = await entry.resolveDefinition(activation.controller.signal);
            this.assertActive(entry, activation);
            if (
              definition.id !== entry.metadata.id ||
              definition.name !== entry.metadata.name ||
              definition.version !== entry.metadata.version ||
              definition.apiVersion !== entry.metadata.apiVersion ||
              typeof definition.create !== "function"
            )
              throw new Error("插件定义与登记元信息不一致");
            if (definition.i18n) {
              activation.messages = defineI18n(definition.i18n);
              activation.i18n = createI18nRuntime({
                localeSource: {
                  getSnapshot: () => this.environmentSource?.getSnapshot().locale ?? "zh-CN",
                  subscribe: listener =>
                    this.environmentSource?.subscribe(listener) ?? (() => undefined),
                },
              });
            }
            activation.instance = definition.create();
            if (!activation.instance || typeof activation.instance.activate !== "function")
              throw new Error("插件实例缺少 activate");
            tally(activation, "skill", entry.metadata.skills?.length ?? 0);
            tally(activation, "editor", definition.editorExtensions?.length ?? 0);
            tally(activation, "whiteboard", definition.whiteboardExtensions?.length ?? 0);
            if (definition.ai) {
              const ids = new Set<string>();
              if (!Array.isArray(definition.ai.features) || definition.ai.features.length > 32)
                throw new Error("AI 功能声明无效");
              for (const feature of definition.ai.features) {
                assertLocalId(feature.id);
                if (!feature.name?.trim() || ids.has(feature.id))
                  throw new Error("AI 功能名称或 ID 无效");
                ids.add(feature.id);
              }
              tally(activation, "ai", definition.ai.features.length);
              activation.ai = await this.options.ai?.bind(
                { id: entry.metadata.id, name: entry.metadata.name },
                definition.ai.features,
                activation.controller.signal
              );
              this.assertActive(entry, activation);
            }
            const context = this.context(entry, activation);
            activation.context = context;
            const windows = await entry.bindWindows?.(activation.context, {
              ...definition,
              windows: definition.windows?.map(window =>
                bindI18nFields(window, ["title"], context.i18n.resolve)
              ),
            });
            this.assertActive(entry, activation);
            activation.windows = windows?.api;
            await activation.instance.activate(activation.context);
            this.assertActive(entry, activation);
            await windows?.ready();
          },
          Date.now() + ACTIVATION_TIMEOUT_MS,
          "激活",
          activation.controller.signal
        );
        this.assertActive(entry, activation);
        for (const validate of activation.beforeActivated.splice(0)) validate();
        entry.state = "active";
        for (const commit of activation.onActivated.splice(0)) commit();
        this.changed();
      } catch (error) {
        if (error instanceof LifecycleTimeoutError) this.restartRequired.add(id);
        const errors = await this.cleanup(entry);
        entry.state = this.restartRequired.has(id) ? "restart-required" : "failed";
        entry.error = error instanceof Error ? error.message : "插件激活失败";
        this.changed();
        if (errors.length) throw new AggregateError([error, ...errors], "插件激活与回收失败");
        throw error;
      }
    });
  }

  disable(id: string): Promise<void> {
    const entry = this.entry(id);
    entry.activation?.controller.abort();
    this.changed();
    return this.enqueue(entry, async () => {
      entry.state = "deactivating";
      const errors = await this.cleanup(entry);
      entry.state = this.restartRequired.has(id) ? "restart-required" : "disabled";
      if (errors.length) entry.error = "插件部分清理失败，需要重启应用";
      else if (entry.state === "disabled") entry.error = undefined;
      this.changed();
      if (errors.length) throw new AggregateError(errors, "插件已停用，但部分清理失败");
    });
  }

  async unregister(id: string): Promise<void> {
    const entry = this.entry(id);
    entry.removing = true;
    try {
      await this.disable(id);
    } finally {
      if (this.entries.get(id) === entry) this.entries.delete(id);
      this.changed();
    }
  }

  listCommands(): CommandInfo[] {
    return [...this.commands.values()]
      .filter(
        command => command.entry.state === "active" && !command.activation.controller.signal.aborted
      )
      .map(command => ({ ...command.info }));
  }

  async executeCommand(id: string, input: JsonValue = null): Promise<JsonValue> {
    this.assertOpen();
    const command = this.commands.get(id);
    if (!command || command.entry.state !== "active") throw new Error(`命令不可用：${id}`);
    this.assertActive(command.entry, command.activation);
    const result = await command.run(copyJson(input));
    // 已提交的外部副作用不会回滚，但旧实例不能继续向调用者交付有效结果。
    this.assertActive(command.entry, command.activation);
    return copyJson(result);
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.closed = true;
    this.unsubscribeEnvironment?.();
    this.disposal = (async () => {
      const results = await Promise.allSettled(
        [...this.entries.keys()].map(id => this.disable(id))
      );
      this.entries.clear();
      this.listeners.clear();
      const errors = results.flatMap(result =>
        result.status === "rejected" ? [result.reason] : []
      );
      if (errors.length) throw new AggregateError(errors, "插件宿主清理失败");
    })();
    return this.disposal;
  }

  /** 宿主装配静态内容交互时复用同一激活实例的存储；不暴露整个上下文。 */
  getStorage(id: string): PluginStorage {
    const entry = this.entries.get(id);
    if (!entry || entry.state !== "active" || !entry.activation?.context)
      throw new Error(`插件 ${id} 尚未启用或已失活`);
    this.assertActive(entry, entry.activation);
    return entry.activation.context.storage;
  }

  private context(entry: Entry, activation: Activation): PluginContext {
    const environmentSource = this.environmentSource;
    const pages = new WeakMap<
      PluginPageHandle,
      { id: string; active: () => boolean; navigation: Set<Disposable> }
    >();
    const mcps = new Map<string, PluginMCPDefinition>();
    const scope: StorageScope = Object.freeze({
      pluginId: entry.metadata.id,
      workspaceId: this.options.workspaceId,
      signal: activation.controller.signal,
    });
    const register = (resource: Disposable): Disposable => {
      this.assertActive(entry, activation);
      let disposed = false;
      let disposal: Promise<void> | undefined;
      const owned = {
        dispose: () => {
          if (disposed) return disposal;
          disposed = true;
          try {
            disposal = Promise.resolve(resource.dispose());
          } catch (error) {
            disposal = Promise.reject(error);
          }
          // 作者提前调用 dispose 后，宿主仍需跟踪未完成或失败的清理。
          void disposal.catch(() => undefined);
          return disposal;
        },
      };
      activation.resources.push(owned);
      return owned;
    };
    const registerAs = (kind: PluginContributionKind, resource: Disposable): Disposable => {
      const owned = register(resource);
      tally(activation, kind, 1);
      let counted = true;
      return {
        dispose: () => {
          if (counted) {
            counted = false;
            tally(activation, kind, -1);
          }
          return owned.dispose();
        },
      };
    };
    const owner: PluginOwner = { id: entry.metadata.id, name: entry.metadata.name };
    const declared = new Set<PluginPermission>(entry.metadata.permissions ?? []);
    const permissionsAdapter = () => {
      this.assertActive(entry, activation);
      if (!this.options.permissions) throw new Error("当前宿主不支持业务数据");
      return this.options.permissions;
    };
    const assertDeclared = (permissions: readonly PluginPermission[]) => {
      for (const permission of permissions)
        if (!declared.has(permission)) throw new PluginPermissionError(permission, "undeclared");
    };
    const guard = async (permission: PluginPermission) => {
      assertDeclared([permission]);
      await permissionsAdapter().ensure(context, owner, [permission]);
      this.assertActive(entry, activation);
    };
    const dataAdapter = () => {
      this.assertActive(entry, activation);
      if (!this.options.data) throw new Error("当前宿主不支持业务数据");
      return this.options.data;
    };
    const entityKindDefinitions = new Map<string, PluginOwnEntityKind>();
    const recordCollections = new Map<string, Required<PluginRecordCollection>>();
    const collectionOf = (name: unknown) => {
      if (typeof name !== "string") throw new Error("集合名无效");
      const collection = recordCollections.get(name);
      if (!collection) throw new Error(`集合 ${name} 未声明，请先 registerCollection`);
      return collection;
    };
    const kindIndexes = (kind: string): PluginIndexes =>
      entityKindDefinitions.get(kind)?.indexes ?? {};
    const allKindIndexes = (): Record<string, PluginIndexes> =>
      Object.fromEntries(
        [...entityKindDefinitions].map(([kind, definition]) => [kind, definition.indexes ?? {}])
      );
    const readEntityCreate = (input: unknown) => {
      const value = readFields<PluginOwnEntityInput>(
        input,
        { kind: 128, key: 200, title: MAX_TITLE, meta: "meta" },
        ["kind", "key"]
      );
      if (!entityKindDefinitions.has(value.kind))
        throw new Error(`类型 ${value.kind} 未声明，请先 registerKind`);
      const content = (input as PluginOwnEntityInput).content;
      return {
        input: {
          kind: value.kind,
          key: value.key,
          title: value.title ?? "",
          meta: value.meta ?? {},
          ...(content !== undefined
            ? { content: readContentInput(content, { allowEmpty: true }) }
            : {}),
        } as EntityCreateInput,
        indexes: kindIndexes(value.kind),
      };
    };
    const readEntityPatch = (patch: unknown): PluginOwnEntityPatch =>
      readFields<PluginOwnEntityPatch>(patch, { title: MAX_TITLE, meta: "meta" });
    const readLinkAdd = async (from: unknown, to: unknown, options: unknown) => {
      const target = readEntityRef(to);
      const { role, data } = readLinkOptions(options);
      const permission = PLUGIN_ENTITY_READ_PERMISSIONS[target.kind];
      // 只查询已有授权，不弹窗
      const readable = Boolean(
        permission &&
        declared.has(permission) &&
        (await permissionsAdapter().query(context, permission)) === "granted"
      );
      return { from: readId(from), to: target, role, data, readable };
    };
    const deliver = <T>(value: unknown): T => {
      this.assertActive(entry, activation);
      return copyJson(value) as unknown as T;
    };
    // 先建壳再按原属性顺序填域：域构建方法的闭包经 deps 持有同一个 context 引用
    const context = {
      get windows() {
        return activation.windows;
      },
      get environment() {
        if (!environmentSource) throw new Error("当前宿主未提供插件环境");
        return environmentSource.getSnapshot();
      },
    } as MutablePluginContext;
    const deps: ContextDeps = {
      context,
      entry,
      activation,
      scope,
      pages,
      mcps,
      register,
      registerAs,
      owner,
      declared,
      permissionsAdapter,
      assertDeclared,
      guard,
      dataAdapter,
      deliver,
      entityKindDefinitions,
      recordCollections,
      collectionOf,
      kindIndexes,
      allKindIndexes,
      readEntityCreate,
      readEntityPatch,
      readLinkAdd,
    };
    const resolveText = (text: DisplayText): string => {
      this.assertActive(entry, activation);
      if (typeof text === "string") return text;
      if (!activation.i18n || !activation.messages) throw new Error("插件未声明 i18n 词典");
      return activation.i18n.get(activation.messages).resolve(text);
    };
    context.i18n = Object.freeze({
      resolve: resolveText,
      t: (key: string, values?: TranslationValues) =>
        resolveText({ kind: "i18n", key, ...(values ? { values } : {}) }),
    });
    context.environmentChanges = Object.freeze({
      subscribe: (listener: (environment: PluginEnvironment) => void) => {
        this.assertActive(entry, activation);
        if (!environmentSource) throw new Error("当前宿主未提供插件环境");
        const off = environmentSource.subscribe(() => {
          if (!activation.controller.signal.aborted) listener(environmentSource.getSnapshot());
        });
        return register({ dispose: off });
      },
    });
    context.navigation = this.buildNavigationContext(deps);
    context.backend = this.buildBackendContext(deps);
    context.pluginId = scope.pluginId;
    context.publish = this.buildPublishContext(deps);
    context.images = this.buildImagesContext(deps);
    context.embeddings = this.buildEmbeddingsContext(deps);
    context.video = this.buildVideoContext(deps);
    context.audio = this.buildAudioContext(deps);
    context.asr = this.buildASRContext(deps);
    context.websocket = this.buildWebSocketContext(deps);
    context.tts = this.buildTTSContext(deps);
    context.upload = this.buildUploadContext(deps);
    context.sync = this.buildSyncContext(deps);
    context.workspaceId = scope.workspaceId;
    context.signal = scope.signal;
    context.register = register;
    context.ai = this.buildAIContext(deps);
    context.agentExtensions = this.buildAgentExtensionsContext(deps);
    context.chat = this.buildChatContext(deps);
    context.mcp = this.buildMCPContext(deps);
    context.services = bindPluginServices(this.options.services, scope.signal, () =>
      this.assertActive(entry, activation)
    );
    context.fetch = async (input, init) => {
      this.assertActive(entry, activation);
      const execute = this.options.fetch;
      if (!execute) throw new Error("当前宿主不支持 fetch");
      const source =
        init?.signal === undefined && input instanceof Request ? input.signal : init?.signal;
      const signal = AbortSignal.any([scope.signal, ...(source ? [source] : [])]);
      const response = await execute(input, { ...init, signal }, { pluginId: entry.metadata.id });
      if (signal.aborted) {
        void response.body?.cancel().catch(() => undefined);
        signal.throwIfAborted();
      }
      this.assertActive(entry, activation);
      return response;
    };
    context.settings = this.buildSettingsContext(deps);
    context.commands = this.buildCommandsContext(deps);
    context.storage = this.buildStorageContext(deps);
    context.secrets = this.buildSecretsContext(deps);
    context.excerpts = this.buildExcerptsContext(deps);
    context.flashcards = this.buildFlashcardsContext(deps);
    context.materials = this.buildMaterialsContext(deps);
    context.permissions = this.buildPermissionsContext(deps);
    context.data = Object.freeze({
      ...this.buildDataContext(deps),
      todos: this.buildTodosContext(deps),
      calendar: this.buildCalendarContext(deps),
    });
    context.notifications = this.buildNotificationsContext(deps);
    context.speech = this.buildSpeechContext(deps);
    context.app = this.buildAppContext(deps);
    context.entities = this.buildOwnEntityContext(deps);
    context.links = this.buildLinksContext(deps);
    context.records = this.buildRecordsContext(deps);
    context.transaction = this.buildTransactionContext(deps);
    context.events = this.buildEventsContext(deps);
    context.content = this.buildContentContext(deps);
    context.sidebar = this.buildSidebarContext(deps);
    context.views = this.buildViewsContext(deps);
    context.notebooks = this.buildNotebooksContext(deps);
    context.actions = this.buildActionsContext(deps);
    const importers = this.options.importers;
    if (importers) {
      context.importers = Object.freeze({
        register: (definition: ImporterDefinition) => {
          this.assertActive(entry, activation);
          return registerAs("importer", importers.register(context, definition));
        },
      });
    }
    const decorations = this.options.textDecorations;
    if (decorations) {
      context.textDecorations = Object.freeze({
        register: async (input: PluginTextDecorationProvider) => {
          if (!Array.isArray(input.sources) || !input.sources.length)
            throw new Error("文字装饰至少需要一种来源");
          const sources = [
            ...new Set<PluginTextDecorationProvider["sources"][number]>(input.sources),
          ];
          if (sources.some(kind => kind !== "card" && kind !== "article" && kind !== "document"))
            throw new Error("不支持的文字装饰来源");
          const { getDecorations, onActivate, getPreview } = input;
          if (
            typeof getDecorations !== "function" ||
            (getPreview !== undefined && typeof getPreview !== "function") ||
            (onActivate !== undefined && typeof onActivate !== "function")
          )
            throw new Error("无效的文字装饰回调");
          const required = sources.map(kind => `${kind}s:read` as const);
          assertDeclared(required);
          await permissionsAdapter().ensure(context, owner, required);
          this.assertActive(entry, activation);
          const handle = decorations.register(
            context,
            Object.freeze({
              sources: Object.freeze(sources),
              getDecorations,
              onActivate,
              getPreview,
            }),
            owner
          );
          const owned = register(handle);
          return Object.freeze({ invalidate: handle.invalidate, dispose: owned.dispose });
        },
      });
    }
    context.home = this.buildHomeContext(deps);
    context.pages = this.buildPagesContext(deps);
    return Object.freeze(context);
  }

  /**
   * 提供方登记的同构模板（publish/images/embeddings/video/asr/tts）：校验归属 → 确认
   * 适配器 → 绑定 create 并登记为对应贡献类型；宿主每次调用 create 都复查活性与激活态。
   * invoke 负责参数转发（各域 create 元数不同）与实例后校验（video/asr）。
   */
  private makeProviderRegister<
    R extends {
      id: string;
      name: string;
      create(config: JsonValue, modelId: string): unknown;
    },
  >(
    deps: ContextDeps,
    spec: {
      kind: PluginContributionKind;
      ownerError: string;
      unavailableError: string;
      notActiveError: string;
      adapter: { register(context: PluginContext, definition: R): Disposable } | undefined;
      validate?(definition: R): void;
      extraFields?(definition: R): Partial<R>;
      invoke(create: R["create"], config: JsonValue, modelId: string): ReturnType<R["create"]>;
    }
  ): (definition: R) => Disposable {
    const { context, entry, activation, scope, registerAs } = deps;
    return definition => {
      this.assertActive(entry, activation);
      if (
        definition.id !== scope.pluginId ||
        !definition.name.trim() ||
        typeof definition.create !== "function"
      )
        throw new Error(spec.ownerError);
      spec.validate?.(definition);
      if (!spec.adapter) throw new Error(spec.unavailableError);
      const create = definition.create.bind(definition);
      return registerAs(
        spec.kind,
        spec.adapter.register(context, {
          id: scope.pluginId,
          name: definition.name,
          ...spec.extraFields?.(definition),
          create: (config: JsonValue, modelId: string) => {
            this.assertActive(entry, activation);
            if (entry.state !== "active") throw new Error(spec.notActiveError);
            return spec.invoke(create, config, modelId);
          },
        } as R)
      );
    };
  }

  /**
   * todos/calendar 写接口的同构模板：readFields → readRevision → guard → write(action
   * 载荷) → deliver / assertActive。query 各有专属校验，不进模板。
   */
  private makeResourceCrud<W, E, O extends PluginWriteOptions = PluginWriteOptions>(
    deps: ContextDeps,
    spec: {
      createFields: Record<string, FieldRule>;
      createRequired: readonly string[];
      updateFields: Record<string, FieldRule>;
      writePermission: PluginPermission;
      deletePermission: PluginPermission;
      readWriteExtra?: (options: O) => Record<string, unknown>;
      write(write: W): Promise<unknown>;
    }
  ): {
    create(input: unknown, options?: PluginCreateOptions): Promise<E>;
    update(id: string, patch: unknown, options: O): Promise<E>;
    delete(id: string, options: O): Promise<void>;
  } {
    const { entry, activation, guard, deliver } = deps;
    return {
      create: async (input, options) => {
        const value = readFields(input, spec.createFields, spec.createRequired);
        const requestId =
          options?.requestId === undefined
            ? undefined
            : readText(options.requestId, "requestId", 128);
        await guard(spec.writePermission);
        const requestHash =
          requestId === undefined
            ? undefined
            : await hashCreateInput([spec.writePermission, value]);
        this.assertActive(entry, activation);
        return deliver<E>(
          await spec.write({
            action: "create",
            input: value,
            ...(requestId === undefined ? {} : { requestId, requestHash }),
          } as W)
        );
      },
      update: async (id, patch, options) => {
        const value = readFields(patch, spec.updateFields);
        const expectedRevision = readRevision(options);
        const extra = spec.readWriteExtra?.(options) ?? {};
        await guard(spec.writePermission);
        return deliver<E>(
          await spec.write({
            action: "update",
            id: readId(id),
            patch: value,
            expectedRevision,
            ...extra,
          } as W)
        );
      },
      delete: async (id, options) => {
        const expectedRevision = readRevision(options);
        const extra = spec.readWriteExtra?.(options) ?? {};
        await guard(spec.deletePermission);
        await spec.write({ action: "delete", id: readId(id), expectedRevision, ...extra } as W);
        this.assertActive(entry, activation);
      },
    };
  }

  private buildNavigationContext(deps: ContextDeps): PluginContext["navigation"] {
    const { context, entry, activation, pages, registerAs } = deps;
    const navigationIds = new Set<string>();
    return Object.freeze({
      registerEntry: (input: Localized<PluginNavigationEntry>) => {
        const definition = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        if (!definition.title.trim()) throw new Error("功能入口标题不能为空");
        if (navigationIds.has(definition.id)) throw new Error("功能入口重复注册");
        const page = pages.get(definition.page);
        if (!page?.active()) throw new Error("功能入口必须关联本插件有效页面");
        if (!this.options.navigation) throw new Error("当前宿主不支持功能入口");
        const handle = this.options.navigation.registerEntry(
          context,
          bindI18nFields(
            {
              ...input,
              params: Object.freeze(normalizePageParams(definition.params ?? {})),
            },
            ["title"],
            context.i18n.resolve
          )
        );
        navigationIds.add(definition.id);
        const owned = registerAs("navigation", {
          dispose: () => {
            navigationIds.delete(definition.id);
            page.navigation.delete(owned);
            return handle.dispose();
          },
        });
        page.navigation.add(owned);
        return owned;
      },
    });
  }

  private buildBackendContext(deps: ContextDeps): PluginContext["backend"] {
    const { context, entry, activation, register } = deps;
    let backendClient: import("./backend").PluginBackendClient | undefined;
    const backend = () => {
      this.assertActive(entry, activation);
      if (!this.options.backend) throw new Error("当前宿主不支持插件后台");
      return (backendClient ??= this.options.backend(context));
    };
    return Object.freeze<import("./backend").PluginBackendClient>({
      call: async (method, input, options) => {
        const result = await backend().call(method, copyJson(input), options);
        this.assertActive(entry, activation);
        return copyJson(result);
      },
      subscribe: (event, listener) => register(backend().subscribe(event, listener)),
      getState: async () => backend().getState(),
    });
  }

  private buildAgentExtensionsContext(deps: ContextDeps): PluginContext["agentExtensions"] {
    const { context, entry, activation, register, registerAs } = deps;
    const ids = new Set<string>();
    const serviceIds = new Set<string>();
    return Object.freeze({
      expose: (definition: AgentPluginServiceDefinition) => {
        this.assertActive(entry, activation);
        const adapter = this.options.agentExtensions?.expose;
        if (!adapter)
          throw new AgentProtocolError("SERVICE_UNAVAILABLE", "当前宿主不支持插件服务暴露");
        if (typeof definition.execute !== "function")
          throw new AgentProtocolError("INVALID_SERVICE", "插件服务缺少执行器");
        const reference = parseAgentPluginServiceRef({
          kind: "tau.plugin-service.v1",
          pluginId: context.pluginId,
          workspaceId: context.workspaceId,
          generation: crypto.randomUUID(),
          method: {
            domain: definition.domain,
            method: definition.method,
            payloadVersion: definition.payloadVersion,
          },
        });
        const id = JSON.stringify([
          reference.method.domain,
          reference.method.method,
          reference.method.payloadVersion.major,
        ]);
        if (serviceIds.has(id))
          throw new AgentProtocolError("SERVICE_CONFLICT", "插件服务版本已注册");
        serviceIds.add(id);
        const local = new AbortController();
        const signal = AbortSignal.any([context.signal, local.signal]);
        let resource: Disposable | undefined;
        const owned = register({
          dispose: () => {
            local.abort();
            serviceIds.delete(id);
            return resource?.dispose();
          },
        });
        const execute = definition.execute.bind(definition);
        const snapshot: AgentPluginServiceDefinition = {
          ...reference.method,
          execute: async (payload, call) => {
            this.assertActive(entry, activation);
            if (entry.state !== "active")
              throw new AgentProtocolError("SERVICE_INACTIVE", "插件服务尚未激活");
            const combined = AbortSignal.any([signal, call.signal]);
            combined.throwIfAborted();
            const result = await execute(agentJson(payload), {
              ...call,
              signal: combined,
              report: async operation => {
                combined.throwIfAborted();
                await call.report(parseAgentOperation(operation));
              },
            });
            this.assertActive(entry, activation);
            combined.throwIfAborted();
            return agentJson(result);
          },
        };
        const commit = () => {
          if (!signal.aborted)
            resource = adapter(
              { pluginId: context.pluginId, workspaceId: context.workspaceId, signal },
              reference,
              snapshot
            );
        };
        if (entry.state === "active") {
          try {
            commit();
          } catch (error) {
            void owned.dispose();
            throw error;
          }
        } else activation.onActivated.push(commit);
        return Object.freeze({ reference, dispose: () => owned.dispose() });
      },
      runtime: async (path: string, options?: { readonly signal?: AbortSignal }) => {
        this.assertActive(entry, activation);
        const adapter = this.options.agentExtensions?.runtime;
        if (!adapter || entry.packageManifest === undefined)
          throw new AgentProtocolError("SERVICE_UNAVAILABLE", "当前插件没有可准备的运行模块包");
        if (typeof path !== "string" || !path.trim())
          throw new AgentProtocolError("INVALID_ARGUMENT", "运行模块入口无效");
        const signal = options?.signal
          ? AbortSignal.any([context.signal, options.signal])
          : context.signal;
        signal.throwIfAborted();
        const preparation = adapter(
          { pluginId: context.pluginId, workspaceId: context.workspaceId, signal: context.signal },
          agentJson(entry.packageManifest),
          path,
          signal
        );
        const owned = register(preparation);
        try {
          const reference = await preparation.ready;
          this.assertActive(entry, activation);
          signal.throwIfAborted();
          if (reference.pluginId !== context.pluginId || reference.entry !== path)
            throw new AgentProtocolError("INVALID_MODULE_REFERENCE", "宿主返回了其他运行模块");
          return Object.freeze({ ...reference });
        } catch (error) {
          await owned.dispose();
          throw error;
        }
      },
      register: (definition: AgentExtensionProvider) => {
        this.assertActive(entry, activation);
        const adapter = this.options.agentExtensions;
        if (!adapter)
          throw new AgentProtocolError("SERVICE_UNAVAILABLE", "当前宿主不支持 Agent 扩展提供方");
        if (
          typeof definition.id !== "string" ||
          !definition.id.trim() ||
          typeof definition.list !== "function" ||
          typeof definition.prepare !== "function"
        )
          throw new AgentProtocolError("INVALID_PROVIDER", "Agent 扩展提供方定义无效");
        const id = definition.id;
        if (ids.has(id))
          throw new AgentProtocolError("PROVIDER_CONFLICT", "Agent 扩展提供方已注册");
        ids.add(id);
        const local = new AbortController();
        const signal = AbortSignal.any([context.signal, local.signal]);
        let resource: Disposable | undefined;
        const owned = registerAs("agent-extension-provider", {
          dispose: () => {
            local.abort();
            ids.delete(id);
            return resource?.dispose();
          },
        });
        const active = () => {
          this.assertActive(entry, activation);
          signal.throwIfAborted();
          if (entry.state !== "active")
            throw new AgentProtocolError("PROVIDER_INACTIVE", "Agent 扩展插件尚未激活");
        };
        const list = definition.list.bind(definition);
        const prepare = definition.prepare.bind(definition);
        const snapshot: AgentExtensionProvider = {
          id,
          list: async call => {
            active();
            const combined = AbortSignal.any([signal, call.signal]);
            combined.throwIfAborted();
            const result = await list({ ...call, signal: combined });
            active();
            combined.throwIfAborted();
            if (!Array.isArray(result))
              throw new AgentProtocolError("INVALID_PROVIDER_RESULT", "Agent 扩展列表无效");
            return result.map(parsePreparedAgentExtension);
          },
          prepare: async (request, call) => {
            active();
            const combined = AbortSignal.any([signal, call.signal]);
            combined.throwIfAborted();
            const result = await prepare(request, { ...call, signal: combined });
            active();
            combined.throwIfAborted();
            return parsePreparedAgentExtension(result);
          },
        };
        const commit = () => {
          if (!signal.aborted)
            resource = adapter.register(
              { pluginId: context.pluginId, workspaceId: context.workspaceId, signal },
              snapshot
            );
        };
        if (entry.state === "active") {
          try {
            commit();
          } catch (error) {
            void owned.dispose();
            throw error;
          }
        } else activation.onActivated.push(commit);
        return owned;
      },
    });
  }

  private buildPublishContext(deps: ContextDeps): PluginContext["publish"] {
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "publish",
        ownerError: "发布提供方必须属于当前插件",
        unavailableError: "当前宿主不支持发布提供方",
        notActiveError: "发布插件尚未激活",
        adapter: this.options.publish,
        // create 只收 config，不接收 modelId
        invoke: (create, config) => create(copyJson(config)),
      }),
    });
  }

  private buildImagesContext(deps: ContextDeps): PluginContext["images"] {
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "images",
        ownerError: "图片提供方必须属于当前插件",
        unavailableError: "当前宿主不支持图片提供方",
        notActiveError: "图片插件尚未激活",
        adapter: this.options.images,
        invoke: (create, config, modelId) => create(copyJson(config), modelId),
      }),
    });
  }

  private buildEmbeddingsContext(deps: ContextDeps): PluginContext["embeddings"] {
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "embeddings",
        ownerError: "嵌入提供方必须属于当前插件",
        unavailableError: "当前宿主不支持嵌入提供方",
        notActiveError: "嵌入插件尚未激活",
        adapter: this.options.embeddings,
        validate: definition => {
          if (
            definition.maxBatchSize !== undefined &&
            (!Number.isInteger(definition.maxBatchSize) || definition.maxBatchSize < 1)
          )
            throw new Error("嵌入提供方单批上限必须是正整数");
        },
        extraFields: definition => ({ maxBatchSize: definition.maxBatchSize }),
        invoke: (create, config, modelId) => create(copyJson(config), modelId),
      }),
    });
  }

  private buildVideoContext(deps: ContextDeps): PluginContext["video"] {
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "video",
        ownerError: "视频提供方必须属于当前插件",
        unavailableError: "当前宿主不支持视频提供方",
        notActiveError: "视频插件尚未激活",
        adapter: this.options.video,
        validate: definition => {
          if (!isComponentType(definition.picker))
            throw new Error("视频提供方必须提供选片组件 picker");
          if (definition.icon !== undefined && !isComponentType(definition.icon))
            throw new Error("视频提供方的图标必须是 React 组件");
          if (
            definition.pickerSize !== undefined &&
            definition.pickerSize !== "md" &&
            definition.pickerSize !== "lg"
          )
            throw new Error("视频提供方的弹窗尺寸必须是 md 或 lg");
        },
        extraFields: definition => ({
          picker: definition.picker,
          ...(definition.icon ? { icon: definition.icon } : {}),
          ...(definition.pickerSize ? { pickerSize: definition.pickerSize } : {}),
        }),
        invoke: (create, config) => {
          const instance = create(copyJson(config));
          for (const method of ["cacheKey", "getPlayback"] as const)
            if (typeof instance?.[method] !== "function")
              throw new Error(`视频提供方缺少 ${method} 方法`);
          if (instance.getCaptions !== undefined && typeof instance.getCaptions !== "function")
            throw new Error("视频提供方 getCaptions 必须是方法");
          if (instance.matches !== undefined && typeof instance.matches !== "function")
            throw new Error("视频提供方 matches 必须是方法");
          if (instance.resolveUrl !== undefined && typeof instance.resolveUrl !== "function")
            throw new Error("视频提供方 resolveUrl 必须是方法");
          return instance;
        },
      }),
    });
  }

  private buildAudioContext(deps: ContextDeps): PluginContext["audio"] {
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "audio",
        ownerError: "音频提供方必须属于当前插件",
        unavailableError: "当前宿主不支持音频提供方",
        notActiveError: "音频插件尚未激活",
        adapter: this.options.audio,
        validate: definition => {
          if (!isComponentType(definition.picker))
            throw new Error("音频提供方必须提供选音组件 picker");
          if (definition.icon !== undefined && !isComponentType(definition.icon))
            throw new Error("音频提供方的图标必须是 React 组件");
          if (
            definition.pickerSize !== undefined &&
            definition.pickerSize !== "md" &&
            definition.pickerSize !== "lg"
          )
            throw new Error("音频提供方的弹窗尺寸必须是 md 或 lg");
        },
        extraFields: definition => ({
          picker: definition.picker,
          ...(definition.icon ? { icon: definition.icon } : {}),
          ...(definition.pickerSize ? { pickerSize: definition.pickerSize } : {}),
        }),
        invoke: (create, config) => {
          const instance = create(copyJson(config));
          if (typeof instance?.getPlayback !== "function")
            throw new Error("音频提供方缺少 getPlayback 方法");
          if (instance.matches !== undefined && typeof instance.matches !== "function")
            throw new Error("音频提供方 matches 必须是方法");
          if (instance.resolveUrl !== undefined && typeof instance.resolveUrl !== "function")
            throw new Error("音频提供方 resolveUrl 必须是方法");
          return instance;
        },
      }),
    });
  }

  private buildASRContext(deps: ContextDeps): PluginContext["asr"] {
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "asr",
        ownerError: "识别提供方必须属于当前插件",
        unavailableError: "当前宿主不支持语音识别插件",
        notActiveError: "识别插件尚未激活",
        adapter: this.options.asr,
        invoke: (create, config, modelId) => {
          const instance = create(copyJson(config), modelId);
          if (
            typeof instance?.probe !== "function" ||
            (!instance.openStream && !instance.transcribeFile)
          )
            throw new Error("识别提供方实现不完整");
          return instance;
        },
      }),
    });
  }

  private buildWebSocketContext(deps: ContextDeps): PluginContext["websocket"] {
    const { entry, activation, scope } = deps;
    return Object.freeze({
      connect: (
        url: string,
        protocols: string | string[] = [],
        options: PluginSocketOptions = {}
      ) => {
        this.assertActive(entry, activation);
        if (!this.options.websocket) throw new Error("当前宿主不支持 WebSocket");
        const signal = AbortSignal.any([scope.signal, ...(options.signal ? [options.signal] : [])]);
        return this.options.websocket.connect(url, protocols, { ...options, signal });
      },
    });
  }

  private buildTTSContext(deps: ContextDeps): PluginContext["tts"] {
    const { context, entry, activation, scope, guard } = deps;
    return Object.freeze({
      register: this.makeProviderRegister(deps, {
        kind: "tts",
        ownerError: "语音提供方必须属于当前插件",
        unavailableError: "当前宿主不支持语音提供方",
        notActiveError: "语音插件尚未激活",
        adapter: this.options.tts,
        invoke: (create, config, modelId) => create(copyJson(config), modelId),
      }),
      unavailableReason: () => {
        this.assertActive(entry, activation);
        if (!this.options.ttsSynthesis) return "当前设备不支持插件语音合成";
        return this.options.ttsSynthesis.unavailableReason();
      },
      open: async (options?: { signal?: AbortSignal }): Promise<TTSSynthesisSession> => {
        this.assertActive(entry, activation);
        const adapter = this.options.ttsSynthesis;
        if (!adapter) throw new Error("TTS_UNAVAILABLE：当前宿主不支持插件语音合成");
        await guard("tts:synthesize");
        const signal = options?.signal
          ? AbortSignal.any([options.signal, scope.signal])
          : scope.signal;
        signal.throwIfAborted();
        const session = await adapter.open(context, signal);
        let closed = false;
        const close = async () => {
          if (closed) return;
          closed = true;
          scope.signal.removeEventListener("abort", onAbort);
          await session.close();
        };
        const onAbort = () => void close().catch(error => console.error("关闭语音会话失败", error));
        scope.signal.addEventListener("abort", onAbort, { once: true });
        const callSignal = (callOptions?: { signal?: AbortSignal }) => {
          this.assertActive(entry, activation);
          if (closed) throw new DOMException("语音会话已关闭", "AbortError");
          const merged = callOptions?.signal
            ? AbortSignal.any([callOptions.signal, scope.signal])
            : scope.signal;
          merged.throwIfAborted();
          return merged;
        };
        return Object.freeze({
          providerName: String(session.providerName),
          ...(typeof session.textInstructions === "string"
            ? { textInstructions: session.textInstructions }
            : {}),
          getVoices: async (callOptions?: { signal?: AbortSignal }) => {
            const voices = await session.getVoices(callSignal(callOptions));
            this.assertActive(entry, activation);
            return voices.map((voice): TTSVoice => ({
              id: String(voice.id),
              name: String(voice.name),
              type: voice.type,
              ...(voice.description ? { description: String(voice.description) } : {}),
            }));
          },
          synthesize: async (
            request: TTSSynthesizeRequest,
            callOptions?: { signal?: AbortSignal }
          ) => {
            if (typeof request?.text !== "string" || !request.text.trim())
              throw new Error("朗读文字不能为空");
            if (typeof request.voiceId !== "string" || !request.voiceId)
              throw new Error("请指定音色");
            const signal = callSignal(callOptions);
            const audio = await session.synthesize(
              {
                text: request.text,
                voiceId: request.voiceId,
                ...(request.options ? { options: { ...request.options } } : {}),
              },
              signal
            );
            signal.throwIfAborted();
            this.assertActive(entry, activation);
            return { audio: new Uint8Array(audio.audio), mime: String(audio.mime) };
          },
          close,
        });
      },
    });
  }

  private buildUploadContext(deps: ContextDeps): PluginContext["upload"] {
    const { context, entry, activation, scope, registerAs } = deps;
    return Object.freeze({
      save: async (file: UploadFile, options?: { signal?: AbortSignal }) => {
        this.assertActive(entry, activation);
        const save = this.options.upload?.save;
        if (!save) throw new Error("UPLOAD_UNAVAILABLE：当前宿主不支持保存资源文件");
        if (
          typeof file?.name !== "string" ||
          !file.name.trim() ||
          typeof file.mimeType !== "string" ||
          !(file.content instanceof Uint8Array)
        )
          throw new Error("文件无效");
        const signal = AbortSignal.any([
          scope.signal,
          ...(options?.signal ? [options.signal] : []),
        ]);
        signal.throwIfAborted();
        const url = await save({ ...file, content: new Uint8Array(file.content) }, signal);
        signal.throwIfAborted();
        this.assertActive(entry, activation);
        return url;
      },
      uploadRemote: async (file: UploadFile, options?: { signal?: AbortSignal }) => {
        this.assertActive(entry, activation);
        const uploadRemote = this.options.upload?.uploadRemote;
        if (!uploadRemote) throw new Error("当前宿主不支持远端上传");
        const signal = AbortSignal.any([
          scope.signal,
          ...(options?.signal ? [options.signal] : []),
        ]);
        signal.throwIfAborted();
        const url = await uploadRemote({ ...file, content: new Uint8Array(file.content) }, signal);
        signal.throwIfAborted();
        this.assertActive(entry, activation);
        return url;
      },
      register: (definition: UploadProviderDefinition) => {
        this.assertActive(entry, activation);
        if (
          definition.id !== scope.pluginId ||
          !definition.name.trim() ||
          typeof definition.upload !== "function"
        )
          throw new Error("上传提供方必须属于当前插件");
        if (!this.options.upload) throw new Error("当前宿主不支持资源上传提供方");
        const upload = definition.upload.bind(definition);
        return registerAs(
          "upload",
          this.options.upload.register(
            context,
            Object.freeze({
              id: scope.pluginId,
              name: definition.name,
              upload: async (file: UploadFile, config: JsonValue, signal: AbortSignal) => {
                this.assertActive(entry, activation);
                if (entry.state !== "active") throw new Error("上传插件尚未激活");
                const executionSignal = AbortSignal.any([scope.signal, signal]);
                executionSignal.throwIfAborted();
                const result = await upload(file, config, executionSignal);
                executionSignal.throwIfAborted();
                this.assertActive(entry, activation);
                const url = new URL(result);
                if (!["http:", "https:"].includes(url.protocol))
                  throw new Error("上传插件必须返回HTTP(S)资源地址");
                return result;
              },
            })
          )
        );
      },
    });
  }

  private buildSyncContext(deps: ContextDeps): PluginContext["sync"] {
    const { context, entry, activation, scope, registerAs } = deps;
    return Object.freeze({
      register: (definition: SyncProviderDefinition) => {
        this.assertActive(entry, activation);
        if (
          definition.id !== scope.pluginId ||
          !definition.name.trim() ||
          typeof definition.create !== "function"
        )
          throw new Error("同步提供方必须属于当前插件");
        if (!this.options.sync) throw new Error("当前宿主不支持同步提供方");
        return registerAs(
          "sync",
          this.options.sync.register(context, Object.freeze({ ...definition }))
        );
      },
    });
  }

  private buildAIContext(deps: ContextDeps): PluginContext["ai"] {
    const { context, entry, activation, owner, guard, permissionsAdapter } = deps;
    const capabilityClients = new Map<PluginAICapability, Promise<PluginAICapabilityClient>>();
    const requestCapability = async (
      capability: PluginAICapability
    ): Promise<PluginAICapabilityClient> => {
      if (!isPluginAICapability(capability))
        throw new Error("AI_UNDECLARED_CAPABILITY：不支持的宿主 AI 能力");
      const binding = this.options.ai?.bindCapability;
      if (!binding) throw new Error("AI_UNAVAILABLE：当前宿主不支持 AI 能力");
      const permission: PluginPermission = `ai:${capability}`;
      await guard(permission);
      let pending = capabilityClients.get(capability);
      if (!pending) {
        pending = binding
          .call(this.options.ai, owner, capability, activation.controller.signal)
          .catch(error => {
            capabilityClients.delete(capability);
            throw error;
          });
        capabilityClients.set(capability, pending);
      }
      const client = await pending;
      const check = async () => {
        this.assertActive(entry, activation);
        if ((await permissionsAdapter().query(context, permission)) !== "granted")
          throw new PluginPermissionError(permission, "denied");
        this.assertActive(entry, activation);
      };
      await check();
      const stream = async function* (
        request: PluginAICapabilityRequest
      ): AsyncGenerator<PluginAIEvent> {
        const { signal: callerSignal, ...input } = request;
        const snapshot = structuredClone(input);
        const controller = new AbortController();
        const signal = AbortSignal.any([
          activation.controller.signal,
          controller.signal,
          ...(callerSignal ? [callerSignal] : []),
        ]);
        const unsubscribe = permissionsAdapter().subscribe?.(() => {
          void check().catch(error => controller.abort(error));
        });
        try {
          await check();
          signal.throwIfAborted();
          for await (const event of client.stream({ ...snapshot, signal })) {
            await check();
            signal.throwIfAborted();
            yield structuredClone(event);
          }
          signal.throwIfAborted();
        } finally {
          unsubscribe?.();
        }
      };
      return Object.freeze({
        stream,
        async chat(request: PluginAICapabilityRequest) {
          for await (const event of stream(request)) if (event.type === "done") return event.result;
          throw new Error("AI_REQUEST_FAILED");
        },
      });
    };
    const available = Boolean(this.options.ai?.bindCapability || activation.ai);
    return Object.freeze({ ...(activation.ai ?? unavailableAI), available, requestCapability });
  }

  private buildChatContext(deps: ContextDeps): PluginContext["chat"] {
    const { context, entry, activation, scope, mcps, registerAs } = deps;
    const toolRenderers = new Set<string>();
    return Object.freeze({
      registerToolRenderer: async (definition: PluginToolRendererDefinition) => {
        this.assertActive(entry, activation);
        const declared = snapshotToolRendererDefinition(definition);
        const adapter = this.options.chat;
        if (!adapter) throw new Error("当前宿主不支持聊天工具渲染");
        const key = JSON.stringify([declared.mcpId, declared.toolName]);
        if (toolRenderers.has(key)) throw new Error("工具渲染器已注册");
        toolRenderers.add(key);
        const local = new AbortController();
        const signal = AbortSignal.any([scope.signal, local.signal]);
        let resource: Disposable | undefined;
        const owned = registerAs("chat", {
          dispose: () => {
            local.abort();
            toolRenderers.delete(key);
            return resource?.dispose();
          },
        });
        const validate = () => {
          if (signal.aborted) return;
          const mcp = mcps.get(declared.mcpId);
          if (!mcp || (mcp.tools && !mcp.tools.some(tool => tool.name === declared.toolName)))
            throw new Error("工具渲染器只能绑定本插件已注册的 MCP 工具");
        };
        try {
          const commit = await adapter.prepare({ ...context, signal }, declared);
          this.assertActive(entry, activation);
          signal.throwIfAborted();
          if (entry.state === "active") {
            validate();
            resource = commit();
          } else {
            activation.beforeActivated.push(validate);
            activation.onActivated.push(() => {
              if (!signal.aborted) resource = commit();
            });
          }
          return owned;
        } catch (error) {
          await owned.dispose();
          throw error;
        }
      },
    });
  }

  private buildMCPContext(deps: ContextDeps): PluginContext["mcp"] {
    const { context, entry, activation, scope, mcps, registerAs } = deps;
    return Object.freeze({
      register: (definition: PluginMCPDeclaration) => {
        this.assertActive(entry, activation);
        const declared = bindMCPDeclaration(definition, context.i18n.resolve, context.signal);
        if (declared.transport?.type === "stdio") {
          const transport = declared.transport;
          const backend = entry.metadata.backend;
          if (
            !backend?.systemAccess.includes("process") ||
            !backend.tools?.some(
              tool =>
                tool.command === transport.command &&
                (tool.args ?? []).every((arg, index) => transport.args?.[index] === arg)
            )
          )
            throw new Error("插件 stdio MCP 必须在 backend.tools 声明外部程序并获得后台授权");
        }
        const adapter = this.options.mcp;
        if (!adapter) throw new Error("当前宿主不支持 MCP");
        if (mcps.has(definition.id)) throw new Error("MCP 已注册");
        const local = new AbortController();
        const signal = AbortSignal.any([scope.signal, local.signal]);
        const snapshot: PluginMCPDefinition = declared.transport
          ? declared
          : {
              ...declared,
              tools: declared.tools.map(tool => ({
                ...tool,
                execute: async (args, call) => {
                  this.assertActive(entry, activation);
                  signal.throwIfAborted();
                  if (entry.state !== "active") throw new Error("插件尚未激活");
                  const executionSignal = AbortSignal.any([signal, call.signal]);
                  executionSignal.throwIfAborted();
                  const result = await tool.execute(copyJson(args) as typeof args, {
                    signal: executionSignal,
                  });
                  executionSignal.throwIfAborted();
                  this.assertActive(entry, activation);
                  return snapshotMCPToolResult(result);
                },
              })),
            };
        copyMCPDisplayFields(declared, snapshot);
        mcps.set(definition.id, declared);
        let resource: Disposable | undefined;
        const commit = () => {
          if (signal.aborted) return;
          resource = adapter.register({ ...context, signal }, snapshot, {
            id: scope.pluginId,
            name: entry.metadata.name,
            executionIdentity: crypto.randomUUID(),
          });
        };
        const owned = registerAs("mcp", {
          dispose: () => {
            local.abort();
            mcps.delete(definition.id);
            return resource?.dispose();
          },
        });
        if (entry.state === "active") {
          try {
            commit();
          } catch (error) {
            void owned.dispose();
            throw error;
          }
        } else activation.onActivated.push(commit);
        return owned;
      },
    });
  }

  private buildSettingsContext(deps: ContextDeps): PluginContext["settings"] {
    const { context, entry, activation, registerAs } = deps;
    return Object.freeze({
      register: (input: PluginSettingsDeclaration) => {
        const bound = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(bound.id);
        if (!bound.title.trim()) throw new Error("设置分区标题不能为空");
        const descriptors = Object.getOwnPropertyDescriptors(bound);
        if (descriptors.description)
          descriptors.description = bindLiveTextDescriptor(
            descriptors.description,
            context.i18n.resolve
          );
        const form = bound.form;
        if (form) {
          if (!bound.target) throw new Error("form 需要声明提供方目标");
          if (bound.component) throw new Error("设置分区不能同时声明 form 与组件");
          descriptors.form = {
            enumerable: true,
            value: resolveProviderForm(form, context.i18n.resolve),
          };
        } else if (typeof bound.component !== "function") throw new Error("设置分区缺少组件");
        const definition = Object.freeze(
          Object.defineProperties({}, descriptors)
        ) as PluginSettingsDefinition;
        if (!this.options.settings) throw new Error("当前宿主不支持设置分区");
        const handle = this.options.settings.register(context, definition);
        let disposed = false;
        const resource = registerAs("settings", {
          dispose: () => {
            disposed = true;
            return handle.dispose();
          },
        });
        return Object.freeze({
          id: handle.id,
          open: async () => {
            this.assertActive(entry, activation);
            if (disposed) throw new Error("设置分区已注销");
            await handle.open();
          },
          dispose: resource.dispose,
        });
      },
    });
  }

  private buildCommandsContext(deps: ContextDeps): PluginContext["commands"] {
    const { context, entry, activation, scope, registerAs } = deps;
    return Object.freeze({
      register: (input: Localized<PluginCommand>) => {
        const command = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(command.id);
        if (!command.title.trim()) throw new Error("命令标题不能为空");
        const id = `${scope.pluginId}:${command.id}`;
        if (this.commands.has(id)) throw new Error(`命令已注册：${id}`);
        const value = {
          info: bindI18nFields(
            {
              id,
              pluginId: scope.pluginId,
              pluginName: entry.metadata.name,
              title: input.title,
            },
            ["title"],
            context.i18n.resolve
          ),
          entry,
          activation,
          run: command.run,
        };
        this.commands.set(id, value);
        this.changed();
        return registerAs("command", {
          dispose: () => {
            if (this.commands.get(id) === value) this.commands.delete(id);
            this.changed();
          },
        });
      },
    });
  }

  private buildSecretsContext({ entry, activation, scope }: ContextDeps): PluginContext["secrets"] {
    const secrets = this.options.secrets?.(scope);
    const access = (key: string) => {
      this.assertActive(entry, activation);
      assertLocalId(key);
      if (!secrets) throw new Error("当前宿主未提供系统安全存储");
      return secrets;
    };
    return Object.freeze({
      get: async (key: string) => {
        const value = await access(key).get(key);
        this.assertActive(entry, activation);
        return value;
      },
      set: async (key: string, value: string) => {
        if (typeof value !== "string") throw new Error("凭据必须是字符串");
        await access(key).set(key, value);
      },
      delete: async (key: string) => {
        await access(key).delete(key);
      },
    });
  }

  private buildStorageContext(deps: ContextDeps): PluginContext["storage"] {
    const { entry, activation, scope } = deps;
    const prepareStorage = (key: string) => {
      this.assertActive(entry, activation);
      assertLocalId(key);
    };
    return Object.freeze({
      get: async (key: string) => {
        prepareStorage(key);
        const value = await this.options.storage.get(scope, key);
        this.assertActive(entry, activation);
        return value === undefined ? undefined : copyJson(value);
      },
      set: async (key: string, value: JsonValue) => {
        prepareStorage(key);
        await this.options.storage.set(scope, key, copyJson(value));
      },
      delete: async (key: string) => {
        prepareStorage(key);
        await this.options.storage.delete(scope, key);
      },
    });
  }

  private buildExcerptsContext(deps: ContextDeps): PluginContext["excerpts"] {
    const { context, entry, activation, registerAs } = deps;
    let excerptProvider: Disposable | undefined;
    const excerptsAdapter = () => {
      this.assertActive(entry, activation);
      if (!this.options.excerpts) throw new Error("当前宿主不支持摘录");
      return this.options.excerpts;
    };
    const excerptWrite = async <T>(write: (adapter: ExcerptsAdapter) => Promise<T>) => {
      const adapter = excerptsAdapter();
      if (!excerptProvider) throw new Error("写入摘录前须先注册摘录提供方");
      const result = await write(adapter);
      this.assertActive(entry, activation);
      return copyJson(result) as T;
    };
    return Object.freeze({
      register: (definition: PluginExcerptProviderDefinition) => {
        const adapter = excerptsAdapter();
        if (excerptProvider) throw new Error("摘录提供方已注册");
        if (typeof definition.label !== "string" || !definition.label.trim())
          throw new Error("摘录提供方名称不能为空");
        if (definition.open !== undefined && typeof definition.open !== "function")
          throw new Error("摘录提供方 open 必须是函数");
        const handle = adapter.register(context, Object.freeze({ ...definition }));
        const owned = registerAs("excerpts", {
          dispose: () => {
            if (excerptProvider === owned) excerptProvider = undefined;
            return handle.dispose();
          },
        });
        excerptProvider = owned;
        return owned;
      },
      replace: (source: PluginExcerptSource, items: PluginExcerptItem[]) =>
        excerptWrite(adapter =>
          adapter.replace(
            context,
            copyJson(source) as unknown as PluginExcerptSource,
            copyJson(items) as unknown as PluginExcerptItem[]
          )
        ),
      patch: (source: PluginExcerptSource, change: PluginExcerptChange) =>
        excerptWrite(adapter =>
          adapter.patch(
            context,
            copyJson(source) as unknown as PluginExcerptSource,
            copyJson(change) as unknown as PluginExcerptChange
          )
        ),
      sources: async () => {
        const result = await excerptsAdapter().sources(context);
        this.assertActive(entry, activation);
        return copyJson(result) as unknown as PluginExcerptSourceSummary[];
      },
      items: async (sourceKey: string) => {
        if (typeof sourceKey !== "string" || !sourceKey) throw new Error("摘录来源无效");
        const result = await excerptsAdapter().items(context, sourceKey);
        this.assertActive(entry, activation);
        return copyJson(result) as unknown as PluginExcerptEntry[];
      },
    });
  }

  private buildFlashcardsContext(deps: ContextDeps): PluginContext["flashcards"] {
    const { context, entry, activation, guard } = deps;
    return Object.freeze(
      Object.fromEntries(
        (
          [
            "listDecks",
            "createDeck",
            "createCard",
            "openCreate",
            "generate",
            "generateAndSave",
          ] as const
        ).map(method => [
          method,
          async (...args: unknown[]) => {
            this.assertActive(entry, activation);
            const snapshot = structuredClone(args);
            if (method === "listDecks") await guard("flashcards:read");
            if (method === "createDeck" || method === "createCard" || method === "generateAndSave")
              await guard("flashcards:write");
            const adapter = this.options.flashcards;
            if (!adapter) throw new Error("当前宿主不支持闪卡");
            const call = adapter[method] as (
              context: PluginContext,
              ...args: unknown[]
            ) => Promise<unknown>;
            const result = await call(context, ...snapshot);
            this.assertActive(entry, activation);
            return structuredClone(result);
          },
        ])
      )
    ) as unknown as PluginFlashcards;
  }

  private buildMaterialsContext(deps: ContextDeps): PluginContext["materials"] {
    const { context, entry, activation } = deps;
    return Object.freeze({
      actions: async (ref: PluginMaterialRef) => {
        this.assertActive(entry, activation);
        if (!this.options.materials) throw new Error("当前宿主不支持材料动作");
        const actions = await this.options.materials.actions(
          context,
          copyJson(ref) as unknown as PluginMaterialRef
        );
        this.assertActive(entry, activation);
        return actions.map(action =>
          Object.freeze({
            id: action.id,
            label: action.label,
            run: async () => {
              this.assertActive(entry, activation);
              const feedback = this.options.materialActionFeedback;
              try {
                await action.run();
                this.assertActive(entry, activation);
                feedback?.success(action.label);
              } catch (error) {
                if (!feedback || context.signal.aborted) throw error;
                feedback.error(
                  error instanceof Error ? error.message : String(error) || "材料操作失败"
                );
              }
            },
          })
        );
      },
    });
  }

  private buildPermissionsContext(deps: ContextDeps): PluginContext["permissions"] {
    const { context, entry, activation, owner, declared, permissionsAdapter, assertDeclared } =
      deps;
    return Object.freeze({
      query: async (permission: PluginPermission) => {
        if (!declared.has(permission)) return "denied" as const;
        const state = await permissionsAdapter().query(context, permission);
        this.assertActive(entry, activation);
        return state;
      },
      request: async (permissions: readonly PluginPermission[]) => {
        if (!Array.isArray(permissions) || !permissions.length) throw new Error("请指定权限");
        assertDeclared(permissions);
        const granted = await permissionsAdapter().request(context, owner, [
          ...new Set(permissions),
        ]);
        this.assertActive(entry, activation);
        return granted;
      },
    });
  }

  private buildDataContext(deps: ContextDeps): Omit<PluginContext["data"], "todos" | "calendar"> {
    const { context, entry, activation, guard, dataAdapter, deliver } = deps;
    const updater = (entity: DataEntity) => ({
      update: async (id: string, patch: unknown, options: PluginWriteOptions) => {
        const value = readFields<PluginCardPatch>(patch, PATCH_FIELDS[entity]);
        const revision = readRevision(options);
        await guard(WRITE_PERMISSIONS[entity]);
        return deliver<never>(
          await dataAdapter().update(context, entity, readId(id), value, revision)
        );
      },
    });
    const reader = (entity: ReadableEntity) =>
      Object.freeze({
        get: async (id: string) => {
          if (typeof id !== "string" || !id) throw new Error("实体 ID 无效");
          await guard(ENTITY_PERMISSIONS[entity]);
          return deliver<never>(await dataAdapter().get(context, entity, id));
        },
        query: async (query?: PluginEntityQuery) => {
          const picked = pickQuery<PluginEntityQuery>(query, {
            createdAfter: "number",
            createdBefore: "number",
            updatedAfter: "number",
            updatedBefore: "number",
            tag: "string",
            sort: "string",
            cursor: "string",
          });
          if (picked.sort !== undefined && picked.sort !== "created" && picked.sort !== "updated")
            throw new Error("查询参数 sort 无效");
          if (!TAGGED_ENTITIES.has(entity) && picked.tag !== undefined)
            throw new Error("这类内容没有标签，不能按 tag 查询");
          const limit = readLimit((query as PluginEntityQuery | undefined)?.limit, 200);
          await guard(ENTITY_PERMISSIONS[entity]);
          return deliver<never>(await dataAdapter().query(context, entity, { ...picked, limit }));
        },
      });
    const creator = (entity: CreatableEntity) => ({
      create: async (input: unknown) => {
        const raw = input ?? {};
        if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("参数无效");
        if (entity === "whiteboard" || entity === "project") {
          const value = readFields<PluginWhiteboardInput | PluginProjectInput>(
            raw,
            entity === "whiteboard"
              ? { title: MAX_TITLE, description: PATCH_FIELDS.whiteboard.description, tags: "tags" }
              : { title: MAX_TITLE },
            ["title"]
          );
          await guard(WRITE_PERMISSIONS[entity]);
          return deliver<never>(await dataAdapter().create(context, entity, value));
        }
        const { content, ...fields } = raw as Record<string, unknown>;
        const value: PluginCardInput | PluginArticleInput =
          entity === "card"
            ? Object.keys(fields).length
              ? readFields<PluginCardInput>(fields, { tags: "tags", pinned: "boolean" })
              : {}
            : readFields<PluginArticleInput>(fields, { title: MAX_TITLE, tags: "tags" }, ["title"]);
        // copyOf、shareOf 只核对目标的写入权限：正文不离开用户的库，插件也拿不到内容
        if (content !== undefined)
          value.content = readContentInput(content, { allowEmpty: true, share: true });
        await guard(WRITE_PERMISSIONS[entity]);
        return deliver<never>(await dataAdapter().create(context, entity, value));
      },
    });
    const remover = (entity: DeletableEntity) => ({
      delete: async (id: string, options: PluginWriteOptions) => {
        const revision = readRevision(options);
        await guard(DELETE_PERMISSIONS[entity]);
        await dataAdapter().remove(context, entity, readId(id), revision);
        this.assertActive(entry, activation);
      },
    });
    const directory = (entity: "todo-list" | "calendar") =>
      Object.freeze({
        create: async (input: unknown, options?: PluginCreateOptions) => {
          const value = readDirectoryFields(entity, input, true) as
            | TodoListInput
            | CalendarDirectoryInput;
          const requestId =
            options?.requestId === undefined
              ? undefined
              : readText(options.requestId, "requestId", 128);
          await guard(entity === "todo-list" ? "todos:write" : "calendar:write");
          const adapter = dataAdapter().directoryWrites;
          if (!adapter) throw new Error("当前宿主不支持清单与日历目录写入");
          const requestHash =
            requestId === undefined ? undefined : await hashCreateInput([entity, value]);
          this.assertActive(entry, activation);
          return deliver<never>(
            await adapter.write(context, {
              entity,
              action: "create",
              input: value,
              ...(requestId === undefined ? {} : { requestId, requestHash }),
            })
          );
        },
        update: async (id: string, patch: unknown, options: PluginWriteOptions) => {
          const value = readDirectoryFields(entity, patch, false);
          const expectedRevision = readRevision(options);
          const target = readId(id);
          await guard(entity === "todo-list" ? "todos:write" : "calendar:write");
          const adapter = dataAdapter().directoryWrites;
          if (!adapter) throw new Error("当前宿主不支持清单与日历目录写入");
          return deliver<never>(
            await adapter.write(context, {
              entity,
              action: "update",
              id: target,
              patch: value,
              expectedRevision,
            })
          );
        },
        get: async (id: string) => {
          await guard(entity === "todo-list" ? "todos:read" : "calendar:read");
          const schedule = dataAdapter().schedule;
          if (!schedule) throw new Error("当前宿主不支持待办清单与日历目录");
          return deliver<never>(await schedule.get(context, entity, readId(id)));
        },
        query: async (query?: PluginDirectoryQuery) => {
          const picked = pickQuery<PluginDirectoryQuery>(query, {
            archived: "boolean",
            cursor: "string",
          });
          const limit = readLimit(query?.limit, 100);
          await guard(entity === "todo-list" ? "todos:read" : "calendar:read");
          const schedule = dataAdapter().schedule;
          if (!schedule) throw new Error("当前宿主不支持待办清单与日历目录");
          return deliver<never>(await schedule.directories(context, entity, { ...picked, limit }));
        },
      });
    return Object.freeze({
      changes: Object.freeze({
        query: async (query: PluginChangesQuery) => {
          const value = normalizeChangesQuery(query);
          const permissions = [
            ...new Set(
              value.domains.map(domain =>
                domain === "todo" || domain === "todo-list"
                  ? ("todos:read" as const)
                  : ("calendar:read" as const)
              )
            ),
          ];
          deps.assertDeclared(permissions);
          await deps.permissionsAdapter().ensure(context, deps.owner, permissions);
          this.assertActive(entry, activation);
          const adapter = dataAdapter();
          if (!adapter.readChanges) throw new Error("当前宿主不支持业务变更读取");
          const binding = JSON.stringify([
            context.pluginId,
            [...(entry.metadata.permissions ?? [])]
              .filter(permission => permission.endsWith(":read"))
              .sort(),
          ]);
          const read = adapter.readChanges;
          const permissionAdapter = deps.permissionsAdapter();
          let permissionVersion = 0;
          const unsubscribe = permissionAdapter.subscribe?.(() => {
            permissionVersion++;
          });
          const beforeVersion = permissionVersion;
          try {
            const result = await queryDataChanges(value, binding, request =>
              read.call(adapter, context, request)
            );
            this.assertActive(entry, activation);
            for (const permission of permissions)
              if ((await permissionAdapter.query(context, permission)) !== "granted")
                throw new PluginPermissionError(permission, "denied");
            if (permissionVersion !== beforeVersion)
              throw new PluginSyncResetRequiredError("scope-changed");
            return deliver<import("./data-changes").PluginChangesPage>(result);
          } finally {
            unsubscribe?.();
          }
        },
      }),
      todoLists: directory("todo-list"),
      calendars: directory("calendar"),
      cards: Object.freeze({
        ...reader("card"),
        ...updater("card"),
        ...creator("card"),
        ...remover("card"),
      }),
      articles: Object.freeze({
        ...reader("article"),
        ...updater("article"),
        ...creator("article"),
        ...remover("article"),
      }),
      whiteboards: Object.freeze({
        ...reader("whiteboard"),
        ...updater("whiteboard"),
        ...creator("whiteboard"),
        ...remover("whiteboard"),
      }),
      projects: Object.freeze({
        ...reader("project"),
        ...updater("project"),
        ...creator("project"),
        ...remover("project"),
        tree: async (id: string) => {
          const projectId = readId(id);
          await guard(ENTITY_PERMISSIONS.project);
          return deliver<PluginProjectNode[] | null>(
            await dataAdapter().projectTree(context, projectId)
          );
        },
      }),
      notebooks: Object.freeze({
        ...reader("notebook"),
        resources: async (id: string) => {
          const notebookId = readId(id);
          await guard(ENTITY_PERMISSIONS.notebook);
          return deliver<PluginNotebookResource[] | null>(
            await dataAdapter().notebookResources(context, notebookId)
          );
        },
      }),
      materials: reader("material"),
      chats: reader("chat-session"),
      documents: Object.freeze({
        ...reader("document"),
        ...updater("document"),
        ...remover("document"),
        create: async (input: unknown) => {
          const raw = (input ?? {}) as Record<string, unknown>;
          if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("参数无效");
          const { content, projectId, parentId, ...fields } = raw;
          const value: PluginDocumentInput = {
            ...readFields<Pick<PluginDocumentInput, "title" | "tags">>(
              fields,
              { title: MAX_TITLE, tags: "tags" },
              ["title"]
            ),
            projectId: readId(projectId),
            ...(parentId !== undefined ? { parentId: readId(parentId) } : {}),
            ...(content !== undefined
              ? { content: readContentInput(content, { allowEmpty: true, share: true }) }
              : {}),
          };
          await guard(WRITE_PERMISSIONS.document);
          return deliver<never>(await dataAdapter().createDocument(context, value));
        },
        move: async (id: string, move: unknown, options: PluginWriteOptions) => {
          const value = readDocumentMove(move);
          const revision = readRevision(options);
          await guard(WRITE_PERMISSIONS.document);
          return deliver<{ revision: string }>(
            await dataAdapter().moveDocument(context, readId(id), value, revision)
          );
        },
      }),
    });
  }

  private buildTodosContext(deps: ContextDeps): PluginContext["data"]["todos"] {
    const { context, guard, dataAdapter, deliver } = deps;
    const writeTodo = (write: TodoWrite) => {
      const adapter = dataAdapter();
      const fields =
        write.action === "create" ? write.input : write.action === "update" ? write.patch : {};
      if (
        write.action === "update" &&
        ("priority" in fields ||
          "tags" in fields ||
          "parentId" in fields ||
          "startAt" in fields ||
          "ensureDescription" in fields)
      ) {
        const target = parseTaskKey(write.id);
        if (target?.taskRef.kind !== "todo" || target.occurrenceDate)
          throw new Error("此字段仅支持独立待办本身");
      }
      if (
        "recurrence" in fields ||
        ("reminders" in fields &&
          ((write.action !== "create" && write.id.startsWith("document:")) ||
            (fields.reminders as unknown[])?.some(
              value => !!value && typeof value === "object" && "at" in value
            )))
      ) {
        if (!adapter.todoRecurrence) throw new Error("当前宿主不支持重复规则或正文提醒");
        return adapter.todoRecurrence.write(context, write);
      }
      if (
        ("listId" in fields ||
          "parentId" in fields ||
          "startAt" in fields ||
          "description" in fields ||
          "ensureDescription" in fields ||
          "reminders" in fields ||
          (write.action === "create" && write.requestId !== undefined)) &&
        !adapter.schedule
      )
        throw new Error("当前宿主不支持完整待办字段或创建请求 ID");
      if (write.action !== "create" && /@\d{4}-\d{2}-\d{2}$/.test(write.id)) {
        if (!adapter.writeTodoOccurrence)
          throw new Error("当前宿主尚未开放周期实例写入，未修改整系列");
        return adapter.writeTodoOccurrence(context, write);
      }
      return adapter.writeTodo(context, write);
    };
    const crud = this.makeResourceCrud<TodoWrite, PluginTodo>(deps, {
      createFields: {
        priority: "todo-priority",
        tags: "todo-tags",
        startAt: "nullable-time",
        parentId: "parent-id",
        description: "content",
        recurrence: "todo-rule",
        title: MAX_TITLE,
        dueAt: "nullable-time",
        listId: 200,
        reminders: "todo-reminders",
      },
      createRequired: ["title"],
      updateFields: {
        priority: "todo-priority",
        tags: "todo-tags",
        startAt: "nullable-time",
        parentId: "parent-id",
        title: MAX_TITLE,
        dueAt: "nullable-time",
        listId: 200,
        reminders: "todo-reminders",
      },
      writePermission: "todos:write",
      deletePermission: "todos:delete",
      write: writeTodo,
    });
    const recurrenceAdapter = () => {
      const adapter = dataAdapter().todoRecurrence;
      if (!adapter) throw new Error("当前宿主尚未开放重复与实例能力");
      return adapter;
    };
    return Object.freeze({
      ensureDescription: async (id: string, options: PluginWriteOptions) => {
        const expectedRevision = readRevision(options);
        await guard("todos:write");
        return deliver<PluginTodo>(
          await writeTodo({
            action: "update",
            id: readId(id),
            expectedRevision,
            patch: { ensureDescription: true },
          })
        );
      },
      setRecurrence: async (
        id: string,
        change: PluginTodoRecurrenceChange,
        options: PluginWriteOptions
      ) => {
        const value = readRecurrenceChange(change),
          expectedRevision = readRevision(options);
        await guard("todos:write");
        return deliver<PluginTodo>(
          await recurrenceAdapter().write(context, {
            action: "recurrence",
            id: readId(id),
            change: value,
            expectedRevision,
          })
        );
      },
      setOccurrenceState: async (
        id: string,
        patch: PluginTodoOccurrencePatch,
        options: PluginWriteOptions
      ) => {
        const value = readOccurrencePatch(patch),
          expectedRevision = readRevision(options);
        await guard("todos:write");
        return deliver<PluginTodo>(
          await recurrenceAdapter().write(context, {
            action: "state",
            id: readId(id),
            patch: value,
            expectedRevision,
          })
        );
      },
      occurrenceStates: Object.freeze({
        query: async (query: PluginTodoOccurrenceQuery) => {
          const taskId = readId(query?.taskId),
            limit = readLimit(query?.limit, 100);
          const cursor =
            query?.cursor === undefined ? undefined : readText(query.cursor, "cursor", 8192);
          await guard("todos:read");
          const page = await recurrenceAdapter().states(context, {
            taskId,
            limit,
            ...(cursor === undefined ? {} : { cursor }),
          });
          await guard("todos:read");
          return deliver<PluginTodoOccurrencePage>(page);
        },
      }),
      get: async (id: string) => {
        await guard("todos:read");
        const schedule = dataAdapter().schedule;
        if (!schedule) throw new Error("当前宿主不支持按 ID 读取待办");
        return deliver<PluginTodo | null>(await schedule.get(context, "todo", readId(id)));
      },
      create: crud.create,
      update: crud.update,
      setCompleted: async (
        id: string,
        completed: boolean,
        options: PluginTodoCompletionOptions
      ) => {
        if (typeof completed !== "boolean") throw new Error("completed 无效");
        const expectedRevision = readRevision(options);
        const completedAt = readTodoCompletionTime(id, completed, options.completedAt);
        await guard("todos:write");
        return deliver<PluginTodo>(
          await writeTodo({
            action: "complete",
            id: readId(id),
            completed,
            ...(completedAt === undefined ? {} : { completedAt }),
            expectedRevision,
          })
        );
      },
      delete: crud.delete,
      query: async (query?: PluginTodoQuery) => {
        const picked = pickQuery<PluginTodoQuery>(query, {
          parentId: "string",
          source: "string",
          view: "string",
          completed: "boolean",
          archived: "boolean",
          listId: "string",
          keyword: "string",
          start: "string",
          end: "string",
          cursor: "string",
        });
        if (picked.parentId !== undefined) readTodoParentId(picked.parentId);
        if (picked.source !== undefined && !["all", "todo", "document"].includes(picked.source))
          throw new Error("查询参数 source 无效");
        if (picked.view !== undefined && !["tasks", "occurrences"].includes(picked.view))
          throw new Error("查询参数 view 无效");
        if (picked.view === "occurrences" && (!picked.start || !picked.end))
          throw new Error("周期实例查询须同时提供 start/end");
        const limit = readLimit(query?.limit, 100);
        await guard("todos:read");
        if (
          (picked.listId !== undefined ||
            picked.parentId !== undefined ||
            picked.archived !== undefined) &&
          !dataAdapter().schedule
        )
          throw new Error("当前宿主不支持待办清单、父项与归档筛选");
        return deliver<PluginPage<PluginTodo>>(
          await dataAdapter().todos(context, { ...picked, limit })
        );
      },
    });
  }

  private buildCalendarContext(deps: ContextDeps): PluginContext["data"]["calendar"] {
    const { context, guard, dataAdapter, deliver } = deps;
    const crud = this.makeResourceCrud<
      CalendarWrite,
      PluginCalendarEvent,
      PluginCalendarWriteOptions
    >(deps, {
      createFields: {
        location: "event-location",
        recurrence: "calendar-recurrence",
        title: MAX_TITLE,
        start: 64,
        end: 64,
        allDay: "boolean",
        startTimeZone: 128,
        endTimeZone: 128,
        calendarId: 200,
        reminders: "reminders",
        notes: "content",
      },
      createRequired: ["title", "start", "end", "allDay"],
      updateFields: {
        location: "event-location",
        recurrence: "calendar-recurrence",
        title: MAX_TITLE,
        start: 64,
        end: 64,
        allDay: "boolean",
        startTimeZone: 128,
        endTimeZone: 128,
        calendarId: 200,
        reminders: "reminders",
      },
      writePermission: "calendar:write",
      deletePermission: "calendar:delete",
      readWriteExtra: options => {
        const scope = readCalendarRecurrenceScope(options);
        return scope === undefined ? {} : { scope };
      },
      write: write => {
        const fields =
          write.action === "create" ? write.input : write.action === "update" ? write.patch : {};
        const adapter = dataAdapter();
        if ("location" in fields && !adapter.schedule?.supportsLocations)
          throw new Error("请升级 Tau 后再写入日程地点");
        if (
          ("startTimeZone" in fields || "endTimeZone" in fields) &&
          !adapter.schedule?.supportsTimeZones
        )
          throw new Error("请升级 Tau 后再写入带时区的日程");
        if ("recurrence" in fields && !adapter.schedule?.supportsRecurrence)
          throw new Error("请升级 Tau 后再写入重复日程");
        if (
          (write.action === "update" || write.action === "delete") &&
          (write.scope !== undefined || /@\d{4}-\d{2}-\d{2}$/.test(write.id)) &&
          !adapter.schedule?.supportsRecurrence
        )
          throw new Error("请升级 Tau 后再按作用域修改或删除重复日程");
        if (
          ("reminders" in fields ||
            "notes" in fields ||
            (write.action === "create" && write.requestId !== undefined)) &&
          !adapter.schedule
        )
          throw new Error("当前宿主不支持完整日程字段或创建请求 ID");
        return adapter.writeCalendar(context, write);
      },
    });
    return Object.freeze({
      supportsLocations: this.options.data?.schedule?.supportsLocations === true,
      supportsTimeZones: this.options.data?.schedule?.supportsTimeZones === true,
      supportsRecurrence: this.options.data?.schedule?.supportsRecurrence === true,
      ensureNotes: async (id: string, options: PluginWriteOptions) => {
        const expectedRevision = readRevision(options);
        const target = readId(id);
        if (/@\d{4}-\d{2}-\d{2}$/.test(target))
          throw new Error("请对日程本体或拆出的例外日程建立备注");
        await guard("calendar:write");
        if (!dataAdapter().schedule) throw new Error("当前宿主不支持日程备注");
        return deliver<PluginCalendarEvent>(
          await dataAdapter().writeCalendar(context, {
            action: "notes",
            id: target,
            expectedRevision,
          })
        );
      },
      get: async (id: string) => {
        const target = readId(id);
        await guard("calendar:read");
        const schedule = dataAdapter().schedule;
        if (!schedule) throw new Error("当前宿主不支持按 ID 读取日程");
        if (/@\d{4}-\d{2}-\d{2}$/.test(target) && !schedule.supportsRecurrence)
          throw new Error("请升级 Tau 后再按实例 ID 读取重复日程");
        return deliver<PluginCalendarEvent | null>(await schedule.get(context, "event", target));
      },
      create: crud.create,
      update: crud.update,
      delete: crud.delete,
      query: async (query: PluginCalendarQuery) => {
        const picked = pickQuery<PluginCalendarQuery>(query, {
          start: "string",
          end: "string",
          view: "string",
          cursor: "string",
        });
        if (picked.view !== undefined && !["display", "stored"].includes(picked.view))
          throw new Error("日程查询 view 无效");
        if (picked.view !== "stored" && (!picked.start || !picked.end))
          throw new Error("日程查询需要 start 与 end");
        if ((picked.start === undefined) !== (picked.end === undefined))
          throw new Error("日程查询须同时提供 start/end");
        const calendarIds =
          query.calendarIds === undefined
            ? undefined
            : (() => {
                if (
                  !Array.isArray(query.calendarIds) ||
                  !query.calendarIds.length ||
                  query.calendarIds.length > 100
                )
                  throw new Error("日历筛选无效");
                return query.calendarIds.map(readId);
              })();
        if ((picked.view === "stored" || calendarIds) && !dataAdapter().schedule)
          throw new Error("当前宿主不支持持久日程查询或日历筛选");
        const limit = readLimit(query?.limit, 100);
        await guard("calendar:read");
        return deliver<PluginPage<PluginCalendarEvent>>(
          await dataAdapter().calendar(context, {
            ...picked,
            ...(calendarIds ? { calendarIds } : {}),
            limit,
          })
        );
      },
    });
  }

  private buildNotificationsContext(deps: ContextDeps): PluginContext["notifications"] {
    const { context, entry, activation, owner, register } = deps;
    return Object.freeze({
      send: (options: PluginNotificationOptions) => {
        this.assertActive(entry, activation);
        const value = readNotificationOptions(options);
        if (!this.options.notifications) throw new Error("当前宿主不支持通知");
        let disposed = false;
        const resource = this.options.notifications.send(context, owner, {
          ...value,
          actions: value.actions?.map(action => ({
            ...action,
            onClick: async () => {
              this.assertActive(entry, activation);
              if (disposed) throw new Error("通知已失效");
              await action.onClick();
              this.assertActive(entry, activation);
            },
          })),
        });
        return register({
          dispose: () => {
            disposed = true;
            return resource.dispose();
          },
        });
      },
    });
  }

  private buildSpeechContext(deps: ContextDeps): PluginContext["speech"] {
    const { context, entry, activation, guard } = deps;
    return Object.freeze({
      unavailableReason: () => {
        this.assertActive(entry, activation);
        if (!this.options.speech) return "当前设备不支持插件语音输入";
        return this.options.speech.unavailableReason();
      },
      start: async (options: PluginSpeechStartOptions = {}): Promise<PluginSpeechSession> => {
        this.assertActive(entry, activation);
        if (options.onPreview !== undefined && typeof options.onPreview !== "function")
          throw new Error("onPreview 必须是函数");
        const adapter = this.options.speech;
        if (!adapter) throw new Error("SPEECH_UNAVAILABLE：当前宿主不支持插件语音输入");
        await guard("speech:input");
        const onPreview = options.onPreview;
        const signal = options.signal
          ? AbortSignal.any([options.signal, activation.controller.signal])
          : activation.controller.signal;
        signal.throwIfAborted();
        const session = await adapter.start(context, {
          signal,
          onPreview: text => {
            if (!signal.aborted) onPreview?.(String(text));
          },
        });
        this.assertActive(entry, activation);
        return Object.freeze({
          result: session.result.then(text => {
            this.assertActive(entry, activation);
            return String(text);
          }),
          stop: () => session.stop(),
          cancel: () => session.cancel(),
        });
      },
    });
  }

  private buildAppContext(deps: ContextDeps): PluginContext["app"] {
    const { context, entry, activation, owner, declared, permissionsAdapter, deliver } = deps;
    return Object.freeze({
      pick: async (options: PluginPickOptions) => {
        const kinds = options?.kinds;
        if (!Array.isArray(kinds) || !kinds.length || kinds.some(kind => !entityKinds.has(kind)))
          throw new Error("请指定可选的内容类型");
        if (options.multiple !== undefined && typeof options.multiple !== "boolean")
          throw new Error("multiple 无效");
        const value: Required<PluginPickOptions> = {
          kinds: [...new Set<PluginEntityKind>(kinds)],
          multiple: options.multiple ?? false,
          title:
            options.title === undefined ? "选择要关联的内容" : readText(options.title, "标题", 100),
        };
        this.assertActive(entry, activation);
        if (!this.options.app) throw new Error("当前宿主不支持选择内容");
        return deliver<PluginPickedEntity[]>(await this.options.app.pick(context, owner, value));
      },
      pickLocalPaths: async (options: PluginLocalPathOptions) => {
        const value = readLocalPathOptions(options);
        this.assertActive(entry, activation);
        if (!this.options.app?.pickLocalPaths) throw new Error("当前宿主不支持选择本机文件");
        const paths = await this.options.app.pickLocalPaths(context, value);
        this.assertActive(entry, activation);
        return deliver<string[]>(paths.filter(path => typeof path === "string"));
      },
      openWeb: async (url: string) => {
        this.assertActive(entry, activation);
        if (!this.options.app?.openWeb) throw new Error("当前宿主不支持网页右栏");
        const target = typeof url === "string" ? URL.parse(url.trim()) : null;
        if (!target || !["http:", "https:"].includes(target.protocol))
          throw new Error("请提供完整的 HTTP 或 HTTPS 网页地址");
        await this.options.app.openWeb(context, target.href);
      },
      open: async (ref: PluginEntityRef, options?: PluginOpenOptions) => {
        const value = readEntityRef(ref);
        const opening = readOpenOptions(value, options);
        this.assertActive(entry, activation);
        if (!this.options.app) throw new Error("当前宿主不支持打开内容");
        await this.options.app.open(context, value, opening);
        this.assertActive(entry, activation);
      },
      describe: async (refs: readonly PluginEntityRef[]) => {
        if (!Array.isArray(refs) || refs.length > MAX_DESCRIBE)
          throw new Error(`refs 必须是最多 ${MAX_DESCRIBE} 项的数组`);
        const values = refs.map(readEntityRef);
        this.assertActive(entry, activation);
        if (!this.options.app) throw new Error("当前宿主不支持读取内容信息");
        // 只查询已有授权，不弹窗：由插件引导用户点击后再 permissions.request
        const readable: PluginEntityKind[] = [];
        for (const kind of new Set(values.map(ref => ref.kind))) {
          const permission = PLUGIN_ENTITY_READ_PERMISSIONS[kind];
          if (
            permission &&
            declared.has(permission) &&
            (await permissionsAdapter().query(context, permission)) === "granted"
          )
            readable.push(kind);
        }
        const results = await this.options.app.describe(context, values, readable);
        this.assertActive(entry, activation);
        if (results.length !== values.length) throw new Error("宿主返回的描述数量不一致");
        return values.map((ref, index): PluginEntityDescription => {
          const result = results[index];
          if (result.status === "ok") return { ref, status: "ok", title: result.title };
          if (result.status === "missing") return { ref, status: "missing" };
          return { ref, status: "denied", permission: PLUGIN_ENTITY_READ_PERMISSIONS[ref.kind] };
        });
      },
      run: async (action: PluginAppAction, options: unknown) => {
        const request = readRunRequest(action, options);
        this.assertActive(entry, activation);
        if (!this.options.app) throw new Error("当前宿主不支持该动作");
        const result = await this.options.app.run(context, owner, request);
        this.assertActive(entry, activation);
        if (!CREATING_ACTIONS.has(request.action)) return undefined as never;
        return (result ? readEntityRef(result) : null) as never;
      },
    });
  }

  private buildOwnEntityContext(deps: ContextDeps): PluginContext["entities"] {
    const {
      context,
      entry,
      activation,
      register,
      deliver,
      declared,
      permissionsAdapter,
      entityKindDefinitions,
      kindIndexes,
      allKindIndexes,
      readEntityCreate,
      readEntityPatch,
    } = deps;
    const entitiesAdapter = () => {
      this.assertActive(entry, activation);
      if (!this.options.entities) throw new Error("当前宿主不支持插件内容");
      return this.options.entities;
    };
    const readEntityFilter = (filter: PluginOwnEntityFilter | undefined): EntityQueryFilter => {
      if (filter !== undefined && (!filter || typeof filter !== "object"))
        throw new Error("参数无效");
      const { kind, where, titleContains } = filter ?? {};
      if (kind !== undefined) readText(kind, "kind", 128);
      if (titleContains !== undefined) readText(titleContains, "titleContains", 200, true);
      if (where !== undefined && kind === undefined) throw new Error("按字段筛选需要同时给出 kind");
      return {
        ...(kind === undefined ? {} : { kind }),
        where: kind === undefined ? [] : readWhere(where, kindIndexes(kind)),
        ...(titleContains ? { titleContains } : {}),
      };
    };
    return Object.freeze({
      registerKind: (definition: PluginOwnEntityKind) => {
        this.assertActive(entry, activation);
        const value = readEntityKind(definition);
        if (entityKindDefinitions.has(value.kind)) throw new Error(`类型 ${value.kind} 已声明`);
        const hosted = this.options.entities?.registerKind?.(context, value);
        entityKindDefinitions.set(value.kind, value);
        return register({
          dispose: () => {
            if (entityKindDefinitions.get(value.kind) === value)
              entityKindDefinitions.delete(value.kind);
            return hosted?.dispose();
          },
        });
      },
      create: async (input: PluginOwnEntityInput) => {
        const value = readEntityCreate(input);
        return deliver<PluginOwnEntity>(
          await entitiesAdapter().create(context, value.input, value.indexes)
        );
      },
      get: async (id: string) =>
        deliver<PluginOwnEntity | null>(await entitiesAdapter().get(context, readId(id))),
      find: async (kind: string, key: string) =>
        deliver<PluginOwnEntity | null>(
          await entitiesAdapter().find(
            context,
            readText(kind, "类型", 128),
            readText(key, "key", 200)
          )
        ),
      query: async (query?: PluginOwnEntityQuery) => {
        const filter = readEntityFilter(query);
        const cursor = query?.cursor;
        if (cursor !== undefined) readText(cursor, "cursor", MAX_QUERY_CURSOR);
        const limit = query?.limit ?? 50;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
          throw new Error("limit 必须是 1–200 的整数");
        const orderBy = readOrderBy(
          query?.orderBy,
          filter.kind === undefined ? {} : kindIndexes(filter.kind),
          ENTITY_SORT_FIELDS
        );
        return deliver<PluginPage<PluginOwnEntity>>(
          await entitiesAdapter().query(context, {
            ...filter,
            orderBy: orderBy.length ? orderBy : DEFAULT_ENTITY_ORDER,
            ...(cursor === undefined ? {} : { cursor }),
            limit,
          })
        );
      },
      count: async (filter?: PluginOwnEntityFilter) =>
        deliver<number>(await entitiesAdapter().count(context, readEntityFilter(filter))),
      backlinks: async (id: string) => {
        const sources = await entitiesAdapter().backlinks(context, readId(id));
        this.assertActive(entry, activation);
        // 只给已获准读取的类型，不弹窗；其余只计数
        const states = new Map<Exclude<ContentOwnerEntity, "calendar-event">, boolean>();
        for (const entity of new Set(sources.flatMap(source => source.entity ?? []))) {
          const permission = ENTITY_PERMISSIONS[entity];
          states.set(
            entity,
            declared.has(permission) &&
              (await permissionsAdapter().query(context, permission)) === "granted"
          );
        }
        const items: PluginOwnEntityBacklink[] = [];
        for (const source of sources)
          if (source.entity && states.get(source.entity))
            items.push({
              ref: { kind: source.entity, id: source.id },
              title: source.title,
              snippets: source.snippets,
            });
        return deliver<{ items: PluginOwnEntityBacklink[]; omitted: number }>({
          items,
          omitted: sources.length - items.length,
        });
      },
      delete: async (id: string, options: PluginWriteOptions) => {
        await entitiesAdapter().delete(context, readId(id), readRevision(options));
        this.assertActive(entry, activation);
      },
      update: async (id: string, patch: PluginOwnEntityPatch, options: PluginWriteOptions) =>
        deliver<PluginOwnEntity>(
          await entitiesAdapter().update(
            context,
            readId(id),
            readEntityPatch(patch),
            readRevision(options),
            allKindIndexes()
          )
        ),
    });
  }

  private buildLinksContext(deps: ContextDeps): PluginContext["links"] {
    const { context, entry, activation, deliver, readLinkAdd } = deps;
    const linksAdapter = () => {
      this.assertActive(entry, activation);
      if (!this.options.links) throw new Error("当前宿主不支持插件关联");
      return this.options.links;
    };
    return Object.freeze({
      add: async (from: string, to: PluginEntityRef, options?: PluginLinkOptions) => {
        const { readable, ...link } = await readLinkAdd(from, to, options);
        return deliver<PluginLink>(
          await linksAdapter().add(context, { id: crypto.randomUUID(), ...link }, readable)
        );
      },
      list: async (from: string, options?: { role?: string }) => {
        const role = options?.role;
        if (role !== undefined && role !== "") assertLocalId(role);
        return deliver<PluginLink[]>(await linksAdapter().list(context, readId(from), role));
      },
      remove: async (id: string) => {
        await linksAdapter().remove(context, readId(id));
        this.assertActive(entry, activation);
      },
      reorder: async (from: string, ids: readonly string[]) => {
        await linksAdapter().reorder(context, readId(from), readReorderIds(ids));
        this.assertActive(entry, activation);
      },
    });
  }

  private buildRecordsContext(deps: ContextDeps): PluginContext["records"] {
    const { context, entry, activation, register, deliver, recordCollections, collectionOf } = deps;
    const recordsAdapter = () => {
      this.assertActive(entry, activation);
      if (!this.options.records) throw new Error("当前宿主不支持插件记录");
      return this.options.records;
    };
    return Object.freeze({
      registerCollection: (definition: PluginRecordCollection) => {
        this.assertActive(entry, activation);
        const value = readRecordCollection(definition);
        if (recordCollections.has(value.name)) throw new Error(`集合 ${value.name} 已声明`);
        recordCollections.set(value.name, value);
        return register({
          dispose: () => {
            if (recordCollections.get(value.name) === value) recordCollections.delete(value.name);
          },
        });
      },
      insert: async (name: string, data: PluginRecordData) => {
        const collection = collectionOf(name);
        return deliver<PluginRecord>(
          await recordsAdapter().insert(
            context,
            collection.name,
            { id: crypto.randomUUID(), data: readRecordData(data) },
            collection.indexes
          )
        );
      },
      get: async (name: string, id: string) =>
        deliver<PluginRecord | null>(
          await recordsAdapter().get(context, collectionOf(name).name, readId(id))
        ),
      query: async (name: string, query?: PluginRecordQuery) => {
        const collection = collectionOf(name);
        if (query !== undefined && (!query || typeof query !== "object"))
          throw new Error("参数无效");
        const cursor = query?.cursor;
        if (cursor !== undefined) readText(cursor, "cursor", MAX_QUERY_CURSOR);
        const limit = query?.limit ?? 50;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
          throw new Error("limit 必须是 1–200 的整数");
        const orderBy = readOrderBy(query?.orderBy, collection.indexes, RECORD_SORT_FIELDS);
        return deliver<PluginPage<PluginRecord>>(
          await recordsAdapter().query(context, collection.name, {
            where: readWhere(query?.where, collection.indexes),
            orderBy: orderBy.length ? orderBy : DEFAULT_RECORD_ORDER,
            ...(cursor === undefined ? {} : { cursor }),
            limit,
          })
        );
      },
      count: async (name: string, filter?: PluginRecordFilter) => {
        const collection = collectionOf(name);
        if (filter !== undefined && (!filter || typeof filter !== "object"))
          throw new Error("参数无效");
        return deliver<number>(
          await recordsAdapter().count(
            context,
            collection.name,
            readWhere(filter?.where, collection.indexes)
          )
        );
      },
      update: async (
        name: string,
        id: string,
        data: PluginRecordData,
        options: PluginWriteOptions
      ) => {
        const collection = collectionOf(name);
        return deliver<PluginRecord>(
          await recordsAdapter().update(
            context,
            collection.name,
            readId(id),
            readRecordData(data),
            readRevision(options),
            collection.indexes
          )
        );
      },
      delete: async (name: string, id: string, options: PluginWriteOptions) => {
        await recordsAdapter().delete(
          context,
          collectionOf(name).name,
          readId(id),
          readRevision(options)
        );
        this.assertActive(entry, activation);
      },
    });
  }

  private buildTransactionContext(deps: ContextDeps): PluginContext["transaction"] {
    const {
      context,
      entry,
      activation,
      readEntityCreate,
      readEntityPatch,
      allKindIndexes,
      collectionOf,
      readLinkAdd,
    } = deps;
    return async <T>(run: (tx: PluginTransaction) => T | Promise<T>): Promise<T> => {
      this.assertActive(entry, activation);
      if (typeof run !== "function") throw new Error("事务回调必须是函数");
      if (!this.options.transaction) throw new Error("当前宿主不支持原子提交");
      const adapter = this.options.transaction;
      const ops: PluginTransactionOp[] = [];
      const pending = new Set<Promise<unknown>>();
      const failures: unknown[] = [];
      let open = true;
      const push = (op: PluginTransactionOp) => {
        if (!open) throw new Error("事务已结束，不能再写入");
        if (ops.length >= MAX_TRANSACTION_OPS)
          throw new Error(`一个事务最多 ${MAX_TRANSACTION_OPS} 条写入`);
        ops.push(op);
      };
      // 每条写入都登记；没有 await 的写入失败同样让整个事务不提交
      const write = <R>(task: () => R | Promise<R>): Promise<R> => {
        const promise = (async () => {
          if (!open) throw new Error("事务已结束，不能再写入");
          this.assertActive(entry, activation);
          return task();
        })();
        pending.add(promise.catch(error => void failures.push(error)));
        return promise;
      };
      const settle = async () => {
        for (let size = -1; size !== pending.size;) {
          size = pending.size;
          await Promise.all(pending);
        }
        open = false;
      };
      const tx: PluginTransaction = Object.freeze({
        entities: Object.freeze({
          create: (input: PluginOwnEntityInput) =>
            write(async () => {
              const value = readEntityCreate(input);
              const id = await adapter.reserveEntityId(context);
              push({ op: "entity.create", id, ...value });
              return { id };
            }),
          update: (id: string, patch: PluginOwnEntityPatch, options?: unknown) =>
            write(() => {
              const revision = readOptionalRevision(options);
              push({
                op: "entity.update",
                id: readId(id),
                patch: readEntityPatch(patch),
                ...(revision === undefined ? {} : { expectedRevision: revision }),
                indexes: allKindIndexes(),
              });
            }),
          delete: (id: string, options?: unknown) =>
            write(() => {
              const revision = readOptionalRevision(options);
              push({
                op: "entity.delete",
                id: readId(id),
                ...(revision === undefined ? {} : { expectedRevision: revision }),
              });
            }),
        }),
        records: Object.freeze({
          insert: (name: string, data: PluginRecordData) =>
            write(() => {
              const collection = collectionOf(name);
              const id = crypto.randomUUID();
              push({
                op: "record.insert",
                collection: collection.name,
                id,
                data: readRecordData(data),
                indexes: collection.indexes,
              });
              return { id };
            }),
          update: (name: string, id: string, data: PluginRecordData, options?: unknown) =>
            write(() => {
              const collection = collectionOf(name);
              const revision = readOptionalRevision(options);
              push({
                op: "record.update",
                collection: collection.name,
                id: readId(id),
                data: readRecordData(data),
                ...(revision === undefined ? {} : { expectedRevision: revision }),
                indexes: collection.indexes,
              });
            }),
          delete: (name: string, id: string, options?: unknown) =>
            write(() => {
              const revision = readOptionalRevision(options);
              push({
                op: "record.delete",
                collection: collectionOf(name).name,
                id: readId(id),
                ...(revision === undefined ? {} : { expectedRevision: revision }),
              });
            }),
        }),
        links: Object.freeze({
          add: (from: string, to: PluginEntityRef, options?: PluginLinkOptions) =>
            write(async () => {
              const link = await readLinkAdd(from, to, options);
              push({ op: "link.add", id: crypto.randomUUID(), ...link });
            }),
          remove: (id: string) => write(() => push({ op: "link.remove", id: readId(id) })),
          reorder: (from: string, ids: readonly string[]) =>
            write(() => push({ op: "link.reorder", from: readId(from), ids: readReorderIds(ids) })),
        }),
      });
      let result: T;
      try {
        result = await run(tx);
      } finally {
        await settle();
      }
      if (failures.length) throw failures[0];
      if (ops.length) await adapter.commit(context, ops);
      this.assertActive(entry, activation);
      return result;
    };
  }

  private buildEventsContext(deps: ContextDeps): PluginContext["events"] {
    const { context, entry, activation, register, assertDeclared, permissionsAdapter } = deps;
    return Object.freeze({
      on: <T extends PluginEventType>(
        types: T | readonly T[],
        listener: (event: PluginEvent<T>) => void
      ) => {
        this.assertActive(entry, activation);
        const wanted = new Set<PluginEventType>(typeof types === "string" ? [types] : types);
        if (!wanted.size || [...wanted].some(type => !isPluginEventType(type)))
          throw new Error("未知的事件类型");
        if (typeof listener !== "function") throw new Error("事件监听必须是函数");
        assertDeclared(
          [...wanted].flatMap(type => {
            const permission = PLUGIN_EVENT_PERMISSIONS[type];
            return permission ? [permission] : [];
          })
        );
        if (!this.options.events) throw new Error("当前宿主不支持业务事件");
        // 权限查询是异步的，串行投递保持事件顺序
        let delivery = Promise.resolve();
        const subscription = this.options.events.subscribe(context, event => {
          if (!wanted.has(event.type) || activation.controller.signal.aborted) return;
          const permission = PLUGIN_EVENT_PERMISSIONS[event.type];
          if (event.type !== "workspace.reset" && (typeof event.id !== "string" || !event.id)) {
            console.error("插件对象事件缺少有效身份");
            return;
          }
          const snapshot = copyJson(event) as unknown as PluginEvent<T>;
          delivery = delivery
            .then(async () => {
              if (
                permission &&
                (await permissionsAdapter().query(context, permission)) !== "granted"
              )
                return;
              this.assertActive(entry, activation);
              await listener(snapshot);
            })
            .catch(error => {
              if (!activation.controller.signal.aborted) console.error("插件事件处理失败", error);
            });
        });
        return register(subscription);
      },
    });
  }

  private buildContentContext(deps: ContextDeps): PluginContext["content"] {
    const {
      context,
      entry,
      activation,
      guard,
      dataAdapter,
      deliver,
      declared,
      permissionsAdapter,
    } = deps;
    return Object.freeze({
      read: async (ref: PluginContentRef, options?: { format?: "markdown" | "nodes" }) => {
        if (typeof ref !== "string" || !ref) throw new Error("正文引用无效");
        const format = options?.format ?? "markdown";
        if (format !== "markdown" && format !== "nodes") throw new Error("正文格式无效");
        const result = await dataAdapter().readContent(context, ref, format);
        this.assertActive(entry, activation);
        if (result && format === "nodes")
          result.snapshot = { ...result.snapshot, schemaVersion: EDITOR_NODE_SCHEMA_VERSION };
        // 本插件实体的正文直接放行
        if (result?.own) return deliver<PluginContentSnapshot>(result.snapshot);
        if (!result?.owners.length) return null;
        const candidates = contentPermissions(result.owners, "read");
        const usable = candidates.filter(permission => declared.has(permission));
        if (!usable.length) throw new PluginPermissionError(candidates[0], "undeclared");
        const adapter = permissionsAdapter();
        const states = await Promise.all(usable.map(item => adapter.query(context, item)));
        const granted = usable.find((_, index) => states[index] === "granted");
        await guard(granted ?? usable[0]);
        return deliver<PluginContentSnapshot>(result.snapshot);
      },
      edit: async (ref: PluginContentRef, edit: PluginContentEdit, options: PluginWriteOptions) => {
        if (typeof ref !== "string" || !ref) throw new Error("正文引用无效");
        const value = readContentEdit(edit);
        const revision = readRevision(options);
        const { owners, own } = await dataAdapter().contentOwners(context, ref);
        this.assertActive(entry, activation);
        if (own)
          return deliver<{ revision: string }>(
            await dataAdapter().editContent(context, ref, value, revision)
          );
        if (!owners.length) throw new Error("正文不存在");
        const candidates = contentPermissions(owners, "write");
        const usable = candidates.filter(permission => declared.has(permission));
        if (!usable.length) throw new PluginPermissionError(candidates[0], "undeclared");
        const adapter = permissionsAdapter();
        const states = await Promise.all(usable.map(item => adapter.query(context, item)));
        await guard(usable.find((_, index) => states[index] === "granted") ?? usable[0]);
        return deliver<{ revision: string }>(
          await dataAdapter().editContent(context, ref, value, revision)
        );
      },
    });
  }

  private buildSidebarContext(deps: ContextDeps): PluginContext["sidebar"] {
    const { context, entry, activation, scope, pages, register, registerAs } = deps;
    return Object.freeze({
      registerGroup: (input: Localized<PluginSidebarGroupDefinition>) => {
        const definition = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        if (!definition.title.trim()) throw new Error("侧边栏分组标题不能为空");
        if (!this.options.sidebar) throw new Error("当前宿主不支持侧边栏");
        const handle = this.options.sidebar.registerGroup(
          context,
          bindI18nFields(input, ["title"], context.i18n.resolve)
        );
        return Object.freeze({ id: handle.id, dispose: register(handle).dispose });
      },
      registerItem: (input: Localized<PluginSidebarItemDefinition>) => {
        const definition = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        if (!definition.title.trim()) throw new Error("侧边栏条目标题不能为空");
        const page = pages.get(definition.page);
        if (!page?.active()) throw new Error("侧边栏条目必须关联本次启用注册的有效页面");
        if (!this.options.sidebar) throw new Error("当前宿主不支持侧边栏");
        const resource = this.options.sidebar.registerItem(
          context,
          bindI18nFields(
            {
              ...input,
              params: Object.freeze(normalizePageParams(definition.params ?? {})),
            },
            ["title"],
            context.i18n.resolve
          ),
          page.id
        );
        const owned = registerAs("sidebar", resource);
        let state: PluginSidebarItemState = Object.freeze({
          badge: 0,
          children: Object.freeze([]),
          action: null,
        });
        let removed = false;
        // 插件停用或条目移除后，宿主不再调用插件的回调
        const wrap =
          <A extends unknown[]>(run: (...args: A) => unknown) =>
          (...args: A) => {
            this.assertActive(entry, activation);
            if (removed) throw new Error("侧边栏条目已移除");
            return run(...args);
          };
        const handle: PluginSidebarItemHandle = {
          update: (patch: PluginSidebarItemUpdateDeclaration) => {
            this.assertActive(entry, activation);
            if (removed) throw new Error("侧边栏条目已移除");
            state = snapshotSidebarUpdate(state, patch, {
              wrap,
              dragType: type => sidebarDragType(scope.pluginId, type),
              resolveText: context.i18n.resolve,
            });
            resource.update(state);
          },
          dispose: () => {
            removed = true;
            return owned.dispose();
          },
        };
        return Object.freeze(handle);
      },
      dragType: (type: string) => sidebarDragType(scope.pluginId, type),
    });
  }

  private buildViewsContext(deps: ContextDeps): PluginContext["views"] {
    const { context, entry, activation, registerAs } = deps;
    return Object.freeze({
      registerEntityPanel: (definition: PluginEntityPanelDefinition) => {
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        if (typeof definition.component !== "function")
          throw new Error("详情区块组件必须是 React 组件");
        const kinds = definition.kinds;
        if (!Array.isArray(kinds) || !kinds.length) throw new Error("详情区块至少要有一类对象");
        for (const kind of kinds)
          if (!PLUGIN_ENTITY_PANEL_KINDS.includes(kind))
            throw new Error(`不支持的详情区块对象：${String(kind)}`);
        if (!this.options.views) throw new Error("当前宿主不支持详情区块");
        return registerAs(
          "entity-panel",
          this.options.views.registerEntityPanel(
            context,
            Object.freeze({
              id: definition.id,
              kinds: Object.freeze([...new Set(kinds)]),
              component: definition.component,
            })
          )
        );
      },
    });
  }

  private buildNotebooksContext(deps: ContextDeps): PluginContext["notebooks"] {
    const { context, entry, activation, scope, registerAs } = deps;
    return Object.freeze({
      registerOutput: (definition: PluginNotebookOutputDeclaration) => {
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        assertLocalId(definition.kind);
        if (
          typeof readContributionText(definition.title, context.i18n.resolve) !== "string" ||
          !readContributionText(definition.title, context.i18n.resolve).trim()
        )
          throw new Error("Notebook 输出的名称不能为空");
        if (definition.icon !== undefined && !isComponentType(definition.icon))
          throw new Error("Notebook 输出的图标必须是 React 组件");
        if (definition.options !== undefined && !isComponentType(definition.options))
          throw new Error("options 必须是 React 组件");
        if (!isComponentType(definition.view)) throw new Error("view 必须是 React 组件");
        if (typeof definition.prepare !== "function" || typeof definition.complete !== "function")
          throw new Error("Notebook 输出必须提供 prepare 与 complete");
        if (definition.fail !== undefined && typeof definition.fail !== "function")
          throw new Error("fail 必须是函数");
        if (!this.options.notebooks) throw new Error("当前宿主不支持 Notebook 输出");
        const { prepare, complete, fail } = definition;
        let removed = false;
        const guardCall = () => {
          this.assertActive(entry, activation);
          if (removed) throw new Error("Notebook 输出已注销");
        };
        const owned = registerAs(
          "notebook-output",
          this.options.notebooks.registerOutput(
            context,
            bindContributionText(
              {
                id: definition.id,
                title: snapshotContributionText(definition.title, true),
                ...(definition.icon ? { icon: definition.icon } : {}),
                ...(typeof readContributionText(definition.description, context.i18n.resolve) ===
                  "string" &&
                (
                  readContributionText(definition.description, context.i18n.resolve) as string
                ).trim()
                  ? {
                      description: snapshotContributionText(
                        definition.description as DisplayText,
                        true
                      ),
                    }
                  : {}),
                kind: definition.kind,
                ...(definition.options ? { options: definition.options } : {}),
                view: definition.view,
                prepare: async (
                  input: Parameters<PluginNotebookOutputDefinition["prepare"]>[0]
                ) => {
                  guardCall();
                  const plan = readNotebookOutputPlan(
                    await prepare({
                      notebook: { ...input.notebook },
                      resources: input.resources.map(item => ({
                        id: String(item.id),
                        name: String(item.name),
                      })),
                      userPrompt: input.userPrompt,
                      options: input.options === undefined ? undefined : copyJson(input.options),
                      signal: AbortSignal.any([input.signal, scope.signal]),
                    })
                  );
                  guardCall();
                  return plan;
                },
                complete: async (
                  input: Parameters<PluginNotebookOutputDefinition["complete"]>[0]
                ) => {
                  guardCall();
                  await complete({
                    entity: input.entity,
                    text: String(input.text),
                    task: input.task,
                    signal: AbortSignal.any([input.signal, scope.signal]),
                  });
                },
                ...(fail
                  ? {
                      fail: async (
                        input: Parameters<NonNullable<PluginNotebookOutputDefinition["fail"]>>[0]
                      ) => {
                        guardCall();
                        await fail({
                          entity: input.entity,
                          reason: input.reason,
                          message: String(input.message),
                        });
                      },
                    }
                  : {}),
              },
              ["title", "description"],
              text => context.i18n.resolve(text).trim()
            )
          )
        );
        return Object.freeze({
          dispose: () => {
            removed = true;
            return owned.dispose();
          },
        });
      },
    });
  }

  private buildActionsContext(deps: ContextDeps): PluginContext["actions"] {
    const { context, entry, activation, registerAs } = deps;
    return Object.freeze({
      register: <K extends PluginActionTargetKind>(input: PluginActionDeclaration<K>) => {
        this.assertActive(entry, activation);
        const definition = input as unknown as PluginActionDeclaration;
        assertLocalId(definition.id);
        if (
          typeof readContributionText(definition.title, context.i18n.resolve) !== "string" ||
          !readContributionText(definition.title, context.i18n.resolve).trim()
        )
          throw new Error("对象动作标题不能为空");
        if (definition.icon !== undefined && !isComponentType(definition.icon))
          throw new Error("对象动作图标必须是 React 组件");
        if (typeof definition.run !== "function") throw new Error("对象动作必须提供 run");
        const targets = definition.targets;
        if (!Array.isArray(targets) || !targets.length) throw new Error("对象动作至少要有一类目标");
        for (const target of targets)
          if (!PLUGIN_ACTION_TARGET_KINDS.includes(target))
            throw new Error(`不支持的对象动作目标：${String(target)}`);
        if (!this.options.actions) throw new Error("当前宿主不支持对象动作");
        const run = definition.run;
        let removed = false;
        const owned = registerAs(
          "action",
          this.options.actions.register(
            context,
            bindContributionText(
              {
                id: definition.id,
                title: definition.title,
                ...(definition.icon ? { icon: definition.icon } : {}),
                targets: Object.freeze([...new Set(targets)]),
                run: (target: Parameters<PluginActionDefinition["run"]>[0]) => {
                  this.assertActive(entry, activation);
                  if (removed) throw new Error("对象动作已注销");
                  return run(snapshotActionTarget(target));
                },
              },
              ["title"],
              context.i18n.resolve
            )
          )
        );
        return {
          dispose: () => {
            removed = true;
            return owned.dispose();
          },
        };
      },
    });
  }

  private buildHomeContext(deps: ContextDeps): PluginContext["home"] {
    const { context, entry, activation, registerAs } = deps;
    return Object.freeze({
      registerPanel: (input: PluginHomePanelInput) => {
        const definition = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        if (typeof definition.title !== "string" || !definition.title.trim())
          throw new Error("首页面板标题不能为空");
        if (typeof definition.component !== "function")
          throw new Error("首页面板组件必须是 React 组件");
        const size = definition.size ?? "wide";
        if (size !== "compact" && size !== "wide") throw new Error("首页面板宽度无效");
        const action = definition.action
          ? bindI18nFields(definition.action, ["title"], context.i18n.resolve)
          : null;
        if (
          action !== null &&
          (typeof action !== "object" ||
            typeof action.title !== "string" ||
            !action.title.trim() ||
            typeof action.run !== "function")
        )
          throw new Error("首页面板入口需要标题和 run 函数");
        if (!this.options.home) throw new Error("当前宿主不支持首页面板");
        return registerAs(
          "home",
          this.options.home.registerPanel(
            context,
            Object.freeze({
              id: definition.id,
              get title() {
                return definition.title;
              },
              component: definition.component,
              size,
              action:
                action &&
                Object.freeze({
                  get title() {
                    return action.title;
                  },
                  run: action.run,
                }),
            })
          )
        );
      },
    });
  }

  private buildPagesContext(deps: ContextDeps): PluginContext["pages"] {
    const { context, entry, activation, pages, registerAs } = deps;
    return Object.freeze({
      register: (input: Localized<PluginPageDefinition>) => {
        const definition = bindI18nFields(input, ["title"], context.i18n.resolve);
        this.assertActive(entry, activation);
        assertLocalId(definition.id);
        if (!definition.title.trim()) throw new Error("页面标题不能为空");
        if (
          definition.match !== undefined &&
          definition.match !== "single" &&
          definition.match !== "params"
        ) {
          throw new Error("不支持的页面匹配方式");
        }
        if (definition.dockable !== undefined && typeof definition.dockable !== "boolean")
          throw new Error("dockable 必须是布尔值");
        if (!this.options.pages) throw new Error("当前宿主不支持页面");
        const registered = bindI18nFields(input, ["title"], context.i18n.resolve);
        const handle = this.options.pages.register(context, registered);
        let disposed = false;
        const navigation = new Set<Disposable>();
        const resource = registerAs("page", {
          dispose: async () => {
            disposed = true;
            const results = await Promise.allSettled([
              ...[...navigation].map(entry => Promise.resolve().then(() => entry.dispose())),
              Promise.resolve().then(() => handle.dispose()),
            ]);
            const errors = results.filter(
              (result): result is PromiseRejectedResult => result.status === "rejected"
            );
            if (errors.length)
              throw new AggregateError(
                errors.map(result => result.reason),
                "页面及入口回收失败"
              );
          },
        });
        const exposed: PluginPageHandle = Object.freeze({
          id: handle.id,
          open: async (params = {}, options?: { placement?: "page" | "dock" }) => {
            this.assertActive(entry, activation);
            if (disposed) throw new Error("页面已注销");
            const clean = normalizePageParams(params);
            if (
              options !== undefined &&
              (!options || typeof options !== "object" || Array.isArray(options))
            )
              throw new Error("页面打开选项无效");
            const placement = options?.placement ?? "page";
            if (placement === "page") return handle.open(clean);
            if (placement !== "dock") throw new Error("页面打开位置无效");
            if (!registered.dockable || !this.options.pages?.supportsDock)
              throw new Error("当前页面或宿主不支持右栏");
            await handle.open(clean, { placement: "dock" });
          },
          dispose: resource.dispose,
        });
        pages.set(exposed, { id: definition.id, active: () => !disposed, navigation });
        return exposed;
      },
    });
  }

  private changed() {
    this.revision++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("插件状态订阅失败", error);
      }
    }
  }

  private async cleanup(entry: Entry): Promise<unknown[]> {
    const activation = entry.activation;
    if (!activation) return [];
    activation.controller.abort();
    const errors: unknown[] = [];
    const deadline = Date.now() + CLEANUP_TIMEOUT_MS;
    try {
      await waitForLifecycle(() => activation.instance?.deactivate?.(), deadline, "停用");
    } catch (error) {
      errors.push(error);
    }
    for (const resource of activation.resources.splice(0).reverse()) {
      try {
        await waitForLifecycle(() => resource.dispose(), deadline, "资源清理");
      } catch (error) {
        errors.push(error);
      }
    }
    activation.i18n?.dispose();
    entry.activation = undefined;
    if (errors.length) this.restartRequired.add(entry.metadata.id);
    return errors;
  }

  private assertActive(entry: Entry, activation: Activation): void {
    if (
      this.closed ||
      entry.activation !== activation ||
      this.entries.get(entry.metadata.id) !== entry
    ) {
      throw new Error("插件实例已失效");
    }
    assertStorageActive({
      pluginId: entry.metadata.id,
      workspaceId: this.options.workspaceId,
      signal: activation.controller.signal,
    });
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("插件宿主已关闭");
  }

  private entry(id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`插件未注册：${id}`);
    return entry;
  }

  private enqueue(entry: Entry, operation: () => Promise<void>): Promise<void> {
    const result = entry.pending.then(operation, operation);
    entry.pending = result.catch(() => undefined);
    return result;
  }
}

async function hashCreateInput(input: unknown): Promise<string> {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object")
      return `{${Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
        .join(",")}}`;
    return JSON.stringify(value) ?? "null";
  };
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(input)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
