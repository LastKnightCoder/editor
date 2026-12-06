import { DesktopTextDecorations } from "./text-decorations";
import { AgentExtensionDirectory } from "@tau/plugins/agent-providers";
import { preparePluginAgentRuntime } from "@/commands/plugin-agent";
import { bindAgentExtensions } from "@/services/agent-extensions";
import { connectAgentServiceRenderer } from "./agent-services";
import { desktopImporterAdapter } from "./importers";
import { isMainWindow } from "@/utils/window-role";
import { useShellStore } from "../shellStore";
import { assertPluginUserActivation } from "./user-activation";
import { rendererASRRegistry } from "./asr-registry";
import { toast } from "@tau/ui";
import { desktopWebSocket } from "@/commands/plugin-websocket";
import type { PluginEnvironmentSource } from "@tau/plugins/environment-host";
import { rendererSyncRegistry } from "./sync-registry";
import { createPluginBackend } from "./backend";
import { rendererTTSRegistry } from "./tts-registry";
import { rendererImagesRegistry } from "./images-registry";
import { rendererEmbeddingsRegistry } from "./embeddings-registry";
import { rendererAudioRegistry, rendererVideoRegistry } from "./video-bridge";
import { rendererPublishRegistry } from "./publish-registry";
import { rendererUploadRegistry } from "./upload-registry";
import { desktopPluginChat } from "./chat";
import { desktopPluginNotifications } from "./notifications";
import { uploadRemoteResource } from "@/services/resource-upload";
import { uploadResource } from "@/hooks/useUploadResource";
import { desktopTTSSynthesis } from "./tts-synthesis";
import type {
  PluginContext,
  PluginServices,
  PluginDefinition,
  PluginPageDefinition,
  PluginPageHandle,
  PluginSettingsDefinition,
  PluginSettingsHandle,
  PluginSidebarGroupDefinition,
  PluginSidebarItemDefinition,
  PluginPageParams,
  PluginSidebarIcon,
  PluginOwnEntityKind,
  RegisteredHomePanelDefinition,
  PluginActionDefinition,
  PluginActionTarget,
  PluginActionTargetKind,
  PluginEntityRef,
  PluginEntityPanelDefinition,
  PluginNotebookOutputDefinition,
  PluginEntityPanelKind,
} from "@tau/plugins";
import {
  notifyPluginPackagesChanged,
  notifyPluginSkillGateChanged,
  setPluginSkillGate,
} from "./skill-registry";
import { registerPluginEntityKind } from "@/services/plugin-entity-kinds";
import { toEntity } from "./entities";
import {
  PluginHost,
  normalizePageParams,
  type AppAdapter,
  type EntitiesAdapter,
  type RecordsAdapter,
  type LinksAdapter,
  type TransactionAdapter,
  type EventsAdapter,
  type ExcerptsAdapter,
  type MaterialsAdapter,
  type FlashcardsAdapter,
  type MCPAdapter,
  type StorageAdapter,
  type StorageScope,
  type PluginSidebarItemState,
} from "@tau/plugins/host";
import type { Navigator } from "@/page/PageProvider";
import { LocalPluginManager } from "./local-manager";
import {
  scanLocalPlugins,
  loadLocalPlugin,
  uninstallLocalPlugin,
  setLocalPluginEnabled,
} from "@/commands/plugin-local";
import type { DesktopPermissionBroker } from "./permissions";
import type { DesktopDataAdapter } from "./data";
import type { RetainedPluginData } from "@/types/plugin-retained-data";

export const PLUGIN_PAGE_KEY = "plugin-page";
export const PLUGIN_WORKBENCH_KEY = "plugin-workbench";
/** 插件中心与管理详情页，插件设置也在此承载。 */
export const PLUGIN_DETAIL_KEY = "plugin-detail";
let nextMountId = 0;

function pageInstanceId(definition: PluginPageDefinition, params: PluginPageParams): string {
  const id =
    definition.match === "params"
      ? (definition.getId?.(params) ?? JSON.stringify(params))
      : "single";
  if (typeof id !== "string") throw new Error("页面实例身份必须是字符串");
  return id;
}

export interface PluginSidebarSnapshot {
  groups: { id: string; title: string }[];
  items: {
    id: string;
    title: string;
    icon?: PluginSidebarIcon;
    group?: string;
    pluginId: string;
    pageId: string;
    instanceId: string;
    open: () => Promise<void>;
    /** 以子项参数打开条目的页面 */
    openWith: (params: PluginPageParams) => Promise<void>;
    /** 角标、子项与动作行单独订阅：插件高频 update 只重渲染这一条目，不经 publish */
    subscribe: (listener: () => void) => () => void;
    getState: () => PluginSidebarItemState;
  }[];
}

const EMPTY_SIDEBAR_STATE: PluginSidebarItemState = Object.freeze({
  badge: 0,
  children: Object.freeze([]),
  action: null,
});

/** 首页的插件面板：同一注册期间对象不变，首页据此缓存包装组件 */
export interface RegisteredPluginHomePanel {
  /** 布局 ID：plugin:<pluginId>:<id> */
  id: string;
  definition: RegisteredHomePanelDefinition;
  context: PluginContext;
  mountId: number;
}

/** 详情区块：同一注册期间对象不变，详情页据此保持组件不重新挂载 */
export interface RegisteredPluginEntityPanel {
  /** plugin:<pluginId>:<id> */
  id: string;
  definition: Readonly<PluginEntityPanelDefinition>;
  context: PluginContext;
  mountId: number;
}

/** Notebook 输出：prepare / complete / fail 已由 PluginHost 包装 */
export interface RegisteredPluginNotebookOutput {
  /** plugin:<pluginId>:<id> */
  id: string;
  definition: Readonly<PluginNotebookOutputDefinition>;
  context: PluginContext;
  mountId: number;
}

/** 对象动作：run 已由 PluginHost 包装，经 runAction 调用 */
export interface RegisteredPluginAction {
  /** plugin:<pluginId>:<id> */
  id: string;
  definition: Readonly<PluginActionDefinition>;
  context: PluginContext;
}

export interface RegisteredPluginPage {
  definition: PluginPageDefinition;
  context: PluginContext;
  mountId: number;
}

export type PluginSettingsKey = `plugin:${string}:${string}`;
export interface RegisteredPluginSettings {
  key: PluginSettingsKey;
  definition: PluginSettingsDefinition;
  context: PluginContext;
  mountId: number;
}

export class DesktopPluginRuntime {
  readonly agentExtensions = new AgentExtensionDirectory();
  readonly textDecorations: DesktopTextDecorations;
  readonly host: PluginHost;
  local?: LocalPluginManager;
  private readonly pages = new Map<string, RegisteredPluginPage>();
  private readonly settings = new Map<string, RegisteredPluginSettings>();
  private readonly sidebarGroups = new Map<
    string,
    { definition: PluginSidebarGroupDefinition; context: PluginContext }
  >();
  private readonly sidebarItems = new Map<
    string,
    {
      definition: PluginSidebarItemDefinition;
      pageId: string;
      page: RegisteredPluginPage;
      context: PluginContext;
      instanceId: string;
      state: PluginSidebarItemState;
      listeners: Set<() => void>;
      subscribe: (listener: () => void) => () => void;
      getState: () => PluginSidebarItemState;
    }
  >();
  private readonly homePanels = new Map<string, RegisteredPluginHomePanel>();
  private readonly actions = new Map<string, RegisteredPluginAction>();
  private readonly entityPanels = new Map<string, RegisteredPluginEntityPanel>();
  private readonly notebookOutputs = new Map<string, RegisteredPluginNotebookOutput>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private disposed = false;
  private readonly unsubscribe: () => void;
  private readonly agentRegistration: { dispose(): void };
  private readonly agentServices: ReturnType<typeof connectAgentServiceRenderer>;

  constructor(
    private readonly options: {
      workspaceId: string;
      /** 当前资料库展示名称（如 data.db），缺省回退 workspaceId */
      workspaceName?: string;
      environmentSource?: PluginEnvironmentSource;
      storage: StorageAdapter;
      secrets?: (scope: StorageScope) => PluginContext["secrets"];
      navigator: Pick<Navigator, "push">;
      plugins: readonly PluginDefinition[];
      openSettings?: (
        key: PluginSettingsKey,
        target?:
          | "sync"
          | "upload"
          | "tts"
          | "asr"
          | "images"
          | "embeddings"
          | "video"
          | "audio"
          | "publish"
      ) => void;
      fetch?: typeof globalThis.fetch;
      services?: PluginServices;
      excerpts?: ExcerptsAdapter;
      materials?: MaterialsAdapter;
      flashcards?: FlashcardsAdapter;
      mcp?: MCPAdapter;
      permissions?: DesktopPermissionBroker;
      data?: DesktopDataAdapter;
      events?: EventsAdapter;
      app?: AppAdapter;
      entities?: EntitiesAdapter;
      records?: RecordsAdapter;
      links?: LinksAdapter;
      transaction?: TransactionAdapter;
      /** 用户对某个对象运行插件动作时，把它登记为插件选择过的引用（同 pick） */
      grantRefs?: (pluginId: string, refs: PluginEntityRef[]) => Promise<void>;
      /** 汇总当前资料库及本机凭据中留有数据的插件 */
      listRetainedData?: () => Promise<RetainedPluginData[]>;
      /** 卸载并清除数据时删除插件在当前库的私有存储 */
      purgeStorage?: (pluginId: string) => Promise<void>;
      restartRequired?: Set<string>;
    }
  ) {
    this.agentServices = connectAgentServiceRenderer({
      databaseName: options.workspaceName ?? options.workspaceId,
      workspaceId: options.workspaceId,
      services: options.services,
    });
    this.textDecorations = new DesktopTextDecorations(options.permissions, options.data);
    this.host = new PluginHost({
      importers: isMainWindow() ? desktopImporterAdapter : undefined,
      textDecorations: isMainWindow() ? this.textDecorations : undefined,
      materialActionFeedback: {
        success: label => {
          toast.success(`已${label}`);
        },
        error: message => {
          toast.error(message);
        },
      },
      workspaceId: options.workspaceId,
      environmentSource: options.environmentSource,
      backend: createPluginBackend,
      agentExtensions: {
        expose: (owner, reference, definition) =>
          this.agentServices.directory.expose(owner, reference, definition),
        register: (owner, provider) => this.agentExtensions.register(owner, provider),
        runtime: preparePluginAgentRuntime,
      },
      sync: rendererSyncRegistry,
      tts: rendererTTSRegistry,
      ttsSynthesis: desktopTTSSynthesis,
      asr: rendererASRRegistry,
      websocket: desktopWebSocket,
      images: rendererImagesRegistry,
      embeddings: rendererEmbeddingsRegistry,
      video: rendererVideoRegistry,
      audio: rendererAudioRegistry,
      publish: rendererPublishRegistry,
      upload: {
        register: (context, definition) => rendererUploadRegistry.register(context, definition),
        uploadRemote: uploadRemoteResource,
        save: (file, signal) =>
          uploadResource(
            new File([file.content.slice().buffer as ArrayBuffer], file.name, {
              type: file.mimeType,
            }),
            signal
          ),
      },
      storage: options.storage,
      secrets: options.secrets,
      fetch: options.fetch,
      services: options.services,
      excerpts: options.excerpts,
      materials: options.materials,
      flashcards: options.flashcards,
      mcp: options.mcp,
      permissions: options.permissions,
      data: options.data,
      events: options.events,
      app: options.app,
      notifications: desktopPluginNotifications,
      entities: options.entities && {
        ...options.entities,
        registerKind: (context, definition) => this.registerEntityKind(context, definition),
      },
      records: options.records,
      links: options.links,
      transaction: options.transaction,
      chat: desktopPluginChat,
      ai: desktopPluginAI,
      restartRequired: options.restartRequired,
      pages: {
        supportsDock: isMainWindow(),
        register: (context, definition) => this.registerPage(context, definition),
      },
      navigation: {
        registerEntry: (context, definition) =>
          this.registerSidebarItem(
            context,
            Object.defineProperty(
              { ...definition, id: `navigation:${definition.id}` },
              "title",
              Object.getOwnPropertyDescriptors(definition).title
            ),
            definition.page.id.slice(context.pluginId.length + 1)
          ),
      },
      home: {
        registerPanel: (context, definition) => this.registerHomePanel(context, definition),
      },
      actions: {
        register: (context, definition) => this.registerAction(context, definition),
      },
      views: {
        registerEntityPanel: (context, definition) => this.registerEntityPanel(context, definition),
      },
      notebooks: {
        registerOutput: (context, definition) => this.registerNotebookOutput(context, definition),
      },
      sidebar: {
        registerGroup: (context, definition) => this.registerSidebarGroup(context, definition),
        registerItem: (context, definition, pageId) =>
          this.registerSidebarItem(context, definition, pageId),
      },
      settings: options.openSettings
        ? {
            register: (context, definition) => this.registerSettings(context, definition),
          }
        : undefined,
    });
    this.unsubscribe = this.host.subscribe(() => {
      this.publish();
      rendererImagesRegistry.notifyChanged();
      rendererEmbeddingsRegistry.notifyChanged();
      rendererPublishRegistry.notifyChanged();
      notifyPluginSkillGateChanged();
    });
    setPluginSkillGate(id => !this.disposed && this.host.getState(id) === "active");
    options.plugins.forEach(plugin => this.host.registerTrusted(plugin));
    this.agentRegistration = bindAgentExtensions(
      this.workspaceName,
      options.workspaceId,
      this.agentExtensions,
      async () => {
        await this.agentServices.ready;
        await this.local?.agentSessionReady();
      }
    );
  }

  getRevision = () => this.revision;
  get workspaceId(): string {
    return this.options.workspaceId;
  }
  get workspaceName(): string {
    return this.options.workspaceName ?? this.options.workspaceId;
  }
  /** 当前宿主是否支持查看和清除已卸载插件的留存数据 */
  get canManageRetainedData(): boolean {
    return Boolean(this.options.listRetainedData && this.options.purgeStorage);
  }
  /** 读取当前资料库及本机安全存储中留有数据的插件摘要 */
  listRetainedData(): Promise<RetainedPluginData[]> {
    if (this.disposed || !this.options.listRetainedData) return Promise.resolve([]);
    return this.options.listRetainedData();
  }
  /** 清除已卸载插件在当前资料库及本机安全存储中的留存数据；仍在安装列表中的插件拒绝清理 */
  async purgeRetainedData(pluginId: string): Promise<void> {
    if (this.disposed) throw new Error("插件运行时已关闭");
    if (!this.options.purgeStorage) throw new Error("当前环境不支持清除插件数据");
    if (this.hasInstalledPackage(pluginId)) throw new Error("请先卸载插件，再清除其数据");
    await this.options.purgeStorage(pluginId);
  }
  private hasInstalledPackage(pluginId: string): boolean {
    return (
      this.host.listPlugins().some(plugin => plugin.id === pluginId) ||
      Boolean(this.local?.owns(pluginId)) ||
      Boolean(this.local?.issues.some(issue => issue.id === pluginId)) ||
      Boolean(this.local?.updates.some(update => update.id === pluginId))
    );
  }
  /** 插件详情页的权限分区与授权弹窗共用 */
  get permissions(): DesktopPermissionBroker | undefined {
    return this.options.permissions;
  }
  /** 插件详情页列出与恢复插件的删除操作 */
  get data(): DesktopDataAdapter | undefined {
    return this.options.data;
  }
  attachLocal(preferences: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">) {
    if (this.disposed || this.local) throw new Error("本地插件管理无法重复装配");
    this.local = new LocalPluginManager(
      this.host,
      this.options.plugins.map(plugin => plugin.id),
      scanLocalPlugins,
      loadLocalPlugin,
      async () => (await import("./shared-modules")).sharedPluginModules,
      preferences,
      () => {
        this.publish();
        notifyPluginPackagesChanged();
      },
      uninstallLocalPlugin,
      setLocalPluginEnabled,
      this.options.purgeStorage
    );
    return this.local;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getPage(pluginId: string, pageId: string): RegisteredPluginPage | undefined {
    const page = this.pages.get(JSON.stringify([pluginId, pageId]));
    if (
      this.disposed ||
      !page ||
      page.context.signal.aborted ||
      this.host.getState(pluginId) !== "active"
    )
      return undefined;
    return page;
  }

  listHomePanels(): RegisteredPluginHomePanel[] {
    if (this.disposed) return [];
    return [...this.homePanels.values()].filter(
      ({ context }) => !context.signal.aborted && this.host.getState(context.pluginId) === "active"
    );
  }

  /** 某类对象详情里的插件区块，按注册顺序 */
  listEntityPanels(kind: PluginEntityPanelKind): RegisteredPluginEntityPanel[] {
    if (this.disposed) return [];
    return [...this.entityPanels.values()].filter(
      ({ context, definition }) =>
        definition.kinds.includes(kind) &&
        !context.signal.aborted &&
        this.host.getState(context.pluginId) === "active"
    );
  }

  /** Notebook 的插件输出，按注册顺序（排在内置生成应用之后） */
  listNotebookOutputs(): RegisteredPluginNotebookOutput[] {
    if (this.disposed) return [];
    return [...this.notebookOutputs.values()].filter(
      ({ context }) => !context.signal.aborted && this.host.getState(context.pluginId) === "active"
    );
  }

  /** 某插件声明的这一类产物对应的输出；插件停用或未声明时为 undefined */
  findNotebookOutput(pluginId: string, kind: string): RegisteredPluginNotebookOutput | undefined {
    return this.listNotebookOutputs().find(
      output => output.context.pluginId === pluginId && output.definition.kind === kind
    );
  }

  /** 把 Notebook 登记为插件选择过的引用：插件此后能显示、打开和关联它 */
  grantNotebook(pluginId: string, notebookId: number) {
    return this.options.grantRefs?.(pluginId, [{ kind: "notebook", id: String(notebookId) }]);
  }

  /** 某类对象可用的插件动作，按注册顺序 */
  listActions(kind: PluginActionTargetKind): RegisteredPluginAction[] {
    if (this.disposed) return [];
    return [...this.actions.values()].filter(
      ({ context, definition }) =>
        definition.targets.includes(kind) &&
        !context.signal.aborted &&
        this.host.getState(context.pluginId) === "active"
    );
  }

  /** 先登记引用再调用插件；插件停用或动作已注销时抛错 */
  async runAction(action: RegisteredPluginAction, target: PluginActionTarget): Promise<void> {
    if (!this.listActions(target.kind).includes(action)) throw new Error("插件动作不可用");
    // 对话消息登记所在会话；文字不是引用，不登记
    const ref =
      target.kind === "chat-message"
        ? { kind: target.session.kind, id: target.session.id }
        : target.kind === "text"
          ? null
          : { kind: target.kind, id: target.id };
    if (ref) await this.options.grantRefs?.(action.context.pluginId, [ref]);
    await action.definition.run(target);
  }

  listSettings(): RegisteredPluginSettings[] {
    if (this.disposed) return [];
    return [...this.settings.values()].filter(
      ({ context }) => !context.signal.aborted && this.host.getState(context.pluginId) === "active"
    );
  }

  listSidebar(): PluginSidebarSnapshot {
    if (this.disposed) return { groups: [], items: [] };
    const active = (context: PluginContext) =>
      !context.signal.aborted && this.host.getState(context.pluginId) === "active";
    return {
      groups: [...this.sidebarGroups]
        .filter(([, entry]) => active(entry.context))
        .map(([id, entry]) => ({ id, title: entry.definition.title })),
      items: [...this.sidebarItems]
        .filter(
          ([, entry]) =>
            active(entry.context) &&
            this.getPage(entry.context.pluginId, entry.pageId) === entry.page
        )
        .map(([id, entry]) => ({
          id,
          title: entry.definition.title,
          icon: entry.definition.icon,
          group: entry.definition.group,
          pluginId: entry.context.pluginId,
          pageId: entry.pageId,
          instanceId: entry.instanceId,
          open: () => entry.definition.page.open(entry.definition.params),
          openWith: (params: PluginPageParams) => entry.definition.page.open(params),
          subscribe: entry.subscribe,
          getState: entry.getState,
        })),
    };
  }

  private registerEntityPanel(
    context: PluginContext,
    definition: Readonly<PluginEntityPanelDefinition>
  ) {
    if (this.disposed) throw new Error("插件运行时已关闭");
    const id = `plugin:${context.pluginId}:${definition.id}`;
    if (this.entityPanels.has(id)) throw new Error(`详情区块已注册：${definition.id}`);
    const panel = { id, definition, context, mountId: ++nextMountId };
    this.entityPanels.set(id, panel);
    this.publish();
    return {
      dispose: () => {
        if (this.entityPanels.get(id) !== panel) return;
        this.entityPanels.delete(id);
        this.publish();
      },
    };
  }

  private registerNotebookOutput(
    context: PluginContext,
    definition: Readonly<PluginNotebookOutputDefinition>
  ) {
    if (this.disposed) throw new Error("插件运行时已关闭");
    const id = `plugin:${context.pluginId}:${definition.id}`;
    if (this.notebookOutputs.has(id)) throw new Error(`Notebook 输出已注册：${definition.id}`);
    const output = { id, definition, context, mountId: ++nextMountId };
    this.notebookOutputs.set(id, output);
    this.publish();
    return {
      dispose: () => {
        if (this.notebookOutputs.get(id) !== output) return;
        this.notebookOutputs.delete(id);
        this.publish();
      },
    };
  }

  private registerAction(context: PluginContext, definition: Readonly<PluginActionDefinition>) {
    if (this.disposed) throw new Error("插件运行时已关闭");
    const id = `plugin:${context.pluginId}:${definition.id}`;
    if (this.actions.has(id)) throw new Error(`对象动作已注册：${definition.id}`);
    const action = { id, definition, context };
    this.actions.set(id, action);
    this.publish();
    return {
      dispose: () => {
        if (this.actions.get(id) !== action) return;
        this.actions.delete(id);
        this.publish();
      },
    };
  }

  private registerHomePanel(context: PluginContext, definition: RegisteredHomePanelDefinition) {
    if (this.disposed) throw new Error("插件运行时已关闭");
    const id = `plugin:${context.pluginId}:${definition.id}`;
    if (this.homePanels.has(id)) throw new Error(`首页面板已注册：${definition.id}`);
    const panel = { id, definition, context, mountId: ++nextMountId };
    this.homePanels.set(id, panel);
    this.publish();
    return {
      dispose: () => {
        if (this.homePanels.get(id) !== panel) return;
        this.homePanels.delete(id);
        this.publish();
      },
    };
  }

  private registerSidebarGroup(context: PluginContext, definition: PluginSidebarGroupDefinition) {
    const id = `plugin:${context.pluginId}:${definition.id}`;
    if (this.sidebarGroups.has(id)) throw new Error(`侧边栏分组已注册：${definition.id}`);
    const entry = { context, definition };
    this.sidebarGroups.set(id, entry);
    this.publish();
    return {
      id,
      dispose: () => {
        if (this.sidebarGroups.get(id) === entry) this.sidebarGroups.delete(id);
        this.publish();
      },
    };
  }

  private registerSidebarItem(
    context: PluginContext,
    definition: PluginSidebarItemDefinition,
    pageId: string
  ) {
    const id = `plugin:${context.pluginId}:${definition.id}`;
    if (this.sidebarItems.has(id)) throw new Error(`侧边栏条目已注册：${definition.id}`);
    if (
      definition.group?.startsWith("plugin:") &&
      !definition.group.startsWith(`plugin:${context.pluginId}:`)
    )
      throw new Error("不能向其他插件的分组注册条目");
    const page = this.pages.get(JSON.stringify([context.pluginId, pageId]));
    if (!page || page.context !== context) throw new Error("侧边栏页面不可用");
    const listeners = new Set<() => void>();
    const entry = {
      context,
      definition,
      pageId,
      page,
      instanceId: pageInstanceId(page.definition, definition.params ?? {}),
      state: EMPTY_SIDEBAR_STATE,
      listeners,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      getState: () => entry.state,
    };
    this.sidebarItems.set(id, entry);
    this.publish();
    return {
      update: (state: PluginSidebarItemState) => {
        if (this.sidebarItems.get(id) !== entry) return;
        entry.state = state;
        listeners.forEach(listener => listener());
      },
      dispose: () => {
        if (this.sidebarItems.get(id) === entry) this.sidebarItems.delete(id);
        listeners.clear();
        this.publish();
      },
    };
  }

  private registerSettings(
    context: PluginContext,
    definition: PluginSettingsDefinition
  ): PluginSettingsHandle {
    if (this.disposed) throw new Error("插件运行时已关闭");
    const key: PluginSettingsKey = `plugin:${context.pluginId}:${definition.id}`;
    if (
      definition.target !== undefined &&
      [...this.settings.values()].some(
        section =>
          section.context.pluginId === context.pluginId &&
          section.definition.target === definition.target
      )
    )
      throw new Error("插件的提供方配置分区已经注册");
    if (this.settings.has(key)) throw new Error(`设置分区已注册：${definition.id}`);
    const section = { key, context, definition, mountId: ++nextMountId };
    this.settings.set(key, section);
    const revoke = () => this.publish();
    context.signal.addEventListener("abort", revoke, { once: true });
    this.publish();
    return {
      id: key,
      open: async () => {
        if (!this.listSettings().includes(section)) throw new Error("插件设置不可用");
        this.options.openSettings?.(key, definition.target);
      },
      dispose: () => {
        context.signal.removeEventListener("abort", revoke);
        if (this.settings.get(key) !== section) return;
        this.settings.delete(key);
        this.publish();
      },
    };
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.agentRegistration.dispose();
    this.local?.cancel();
    this.publish();
    const errors: unknown[] = [];
    try {
      await this.host.dispose();
    } catch (error) {
      errors.push(error);
    } finally {
      this.agentExtensions.dispose();
      this.pages.clear();
      this.settings.clear();
      this.sidebarGroups.clear();
      this.sidebarItems.clear();
      this.homePanels.clear();
      this.actions.clear();
      this.entityPanels.clear();
      this.options.permissions?.dispose();
      this.unsubscribe();
      this.publish();
      this.listeners.clear();
      try {
        await this.agentServices.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "插件运行时清理失败");
  }

  /**
   * 插件内容的类型：从检索结果、@ 等处打开时，按声明的 open 进入插件页面并附上正文定位 at；
   * 类型名与图标交给数据适配随库保存，插件不运行时各处照样显示。
   */
  private registerEntityKind(context: PluginContext, definition: PluginOwnEntityKind) {
    this.options.entities?.registerKind?.(context, definition);
    const dispose = registerPluginEntityKind({
      pluginId: context.pluginId,
      kind: definition.kind,
      label: definition.label,
      mentionable: Boolean(definition.mentionable),
      open: async (entity, at) => {
        const page = this.getPage(context.pluginId, definition.open.page);
        if (!page) throw new Error("插件页面不可用");
        const params = normalizePageParams(definition.open.params?.(toEntity(entity)) ?? {});
        this.options.navigator.push(PLUGIN_PAGE_KEY, {
          pluginId: context.pluginId,
          pageId: definition.open.page,
          // 定位不参与实例身份：同一项内容换个位置打开仍是同一页
          instanceId: pageInstanceId(page.definition, params),
          params: JSON.stringify(at ? { ...params, at } : params),
        });
      },
    });
    return { dispose };
  }

  private registerPage(context: PluginContext, definition: PluginPageDefinition): PluginPageHandle {
    if (this.disposed) throw new Error("插件运行时已关闭");
    const key = JSON.stringify([context.pluginId, definition.id]);
    if (this.pages.has(key)) throw new Error(`插件页面已注册：${definition.id}`);
    const page = { context, definition, mountId: ++nextMountId };
    const releaseDock = () => useShellStore.getState().releasePluginDock(page.mountId);
    context.signal.addEventListener("abort", releaseDock, { once: true });
    this.pages.set(key, page);
    this.publish();
    return {
      id: `${context.pluginId}:${definition.id}`,
      open: async (params = {}, opening) => {
        if (this.getPage(context.pluginId, definition.id) !== page)
          throw new Error("插件页面不可用");
        const clean = normalizePageParams(params);
        const instanceId = pageInstanceId(definition, clean);
        if (opening?.placement === "dock") {
          assertPluginUserActivation();
          const available = () =>
            !this.disposed &&
            !context.signal.aborted &&
            this.getPage(context.pluginId, definition.id) === page;
          const shown = await useShellStore.getState().openPluginDock(
            {
              pluginId: context.pluginId,
              pageId: definition.id,
              mountId: page.mountId,
              instanceId,
              params: Object.freeze(clean),
              title: definition.title,
            },
            available
          );
          if (!shown) throw new Error("已取消在右栏打开页面");
          return;
        }
        this.options.navigator.push(PLUGIN_PAGE_KEY, {
          pluginId: context.pluginId,
          pageId: definition.id,
          instanceId,
          params: JSON.stringify(clean),
        });
      },
      dispose: () => {
        if (this.pages.get(key) === page) {
          context.signal.removeEventListener("abort", releaseDock);
          releaseDock();
          this.pages.delete(key);
          this.publish();
        }
      },
    };
  }

  private publish = () => {
    this.revision++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("插件页面订阅失败", error);
      }
    }
  };
}
import { desktopPluginAI } from "./ai";
