/**
 * PiSessionHost 模块（会话 harness 宿主）：
 * 渲染进程的会话生命周期经 IPC 驱动（create/prompt/steer/abort/dispose；steer = 运行中插话，
 * 见 steerHostSession），
 * AgentSessionEvent 经 pi-session-event 通道按 sessionId 路由回创建窗口。
 * 桌面工具经 pi-tool-call 桥回渲染端 ToolRegistry 执行（结果经 pi-session:tool-* 回传）；
 * 历史（桌面 chat-core 消息）在 create 时转换灌入（desktopMessagesToPi）。
 * 模型注册中心与设置订阅复用 pi-ai 模块的同一数据源（v2 llmProviders）。
 */
import { ipcMain } from "electron";
import assistantMemory from "./assistant-memory";
import { emitMemorySourceChanged, setMemoryForeground } from "./assistant-memory/activity";
import { emitAgentRunEnded } from "./agent-run-events";
import userSettingModule from "./user-setting";
import databaseModule from "./database";
import { getLocalContentRuntime } from "./content-runtime/composition";
import whiteboardDocumentsModule from "./whiteboard-documents";
import PathUtil from "../utils/PathUtil";
import { libraryRegistry } from "../services/library-storage/host";
import { resourceContextForLocation } from "../services/library-storage/resource-context";
import { resolveLibraryResourcePath, type LibraryResourceContext } from "@tau/shared/resource-path";
import {
  applyActiveTools,
  applyChatCompactionThreshold,
  assembleHostSession,
  restrictToHostTools,
  createDisplayEntryWriter,
  createHostModelRuntime,
  createHostResourceLoader,
  detectBashShellPath,
  resolveAgentShellPath,
  steerHostSession,
  transcriptOf,
} from "./pi-session-host-core";
import { piEntriesToDesktopMessages } from "./pi-session-transcript";
import { retryHostSession } from "./pi-session-retry";
import { desktopMessagesToPi, PiToolCallBridge } from "./pi-session-bridge";
import {
  applySessionEdit,
  applySessionEditToFile,
  browserSessionFile,
  listSessionFiles,
  readConversationTree,
  chatTranscriptOf,
  readChatTranscript,
  type SessionEdit,
} from "./pi-session-store";
import { readConversationTurn } from "./pi-conversation-turn-client";
import mainContentIndexDBManager from "./main-content-index-db";
import { installDatabaseDownload, prepareDatabaseDownload } from "./database-download";
import {
  assertSafeSessionId,
  browserSessionDirOf,
  chatSessionDirOf,
  chatSessionRoot,
  findSessionFileById,
  resolveSessionFile,
} from "./pi-session-paths";
import {
  IDLE_SWEEP_INTERVAL_MS,
  idleSessionsOfOtherLibraries,
  idleSessionsToDispose,
  resolveFileConflict,
  type HostedSessionState,
} from "./pi-session-lifecycle";
import { conversationTreeOf, type DesktopDisplayData } from "./pi-session-files";
import {
  checkoutWorkspaceBranch,
  listWorkspaceBranches,
  readWorkspaceInfo,
  resolveSessionCwd,
  resolveWorkspaceCwd,
} from "./pi-workspace";
import type {
  PiHostToolCallResult,
  PiHostToolSpec,
  PiPromptDisplay,
  PiPromptRetry,
  PiSessionLocation,
  PiToolApprovalChoice,
} from "@/types/pi-session";
import { PiSessionInteractions } from "./pi-session-interactions";
import { ownsPPTDraft } from "./ppt-workspace";
import { normalizePermissionMode } from "@/services/tool-permission/mode";
import { resolveV2Providers } from "./pi-ai-runtime-core";
import PiAiRuntimeModule from "./pi-ai-runtime";
import modelUsageModule from "./model-usage";
import {
  createSessionUsageTracker,
  featureOfScope,
  parseSessionScope,
} from "./model-usage/trackers";
import type { UsageSource } from "@/types/model-usage";
import type { LLMProviderSetting, PiThinkingLevel } from "@/types/pi-llm";
import type { ChatSessionMessage, RequestMessage } from "@/types";
import type { AgentSession, ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { basename, dirname, extname, join } from "node:path";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { PiSessionAccess } from "./pi-session-access";
import { PiSubagentHost } from "./pi-subagents/host";
import type { PiPermissionScope } from "./pi-permission-scope";
import { SUBAGENT_TOOL_NAMES, type SubagentSession } from "@/types/subagent";
import { onChatSessionsDeleted } from "./tables/chat-session";
import {
  acquireDatabaseSyncLock,
  assertDatabaseSyncLockOwned,
  assertDatabaseNotSyncing,
  isDatabaseSyncLocked,
} from "@tau/db-schema/sync";

/**
 * 宿主会话的客户端：渲染窗口（WebContents），或不经渲染端直接驱动会话的主进程客户端
 * （浏览器扩展桥 browser-bridge）。只需要这几个能力：发事件、判断是否已断开、断开时通知。
 */
export interface PiSessionClient {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
  once(event: "destroyed" | "render-process-gone", listener: () => void): unknown;
  removeListener(event: "destroyed" | "render-process-gone", listener: () => void): unknown;
}

export interface HostedSession {
  resourceContext?: LibraryResourceContext;
  runStartedAt?: number;
  chatScope?: string;
  manualCompaction?: boolean;
  databaseName: string;
  interactive: boolean;
  hostToolsOnly: boolean;
  childAgent?: SubagentSession;
  toolSpecs: PiHostToolSpec[];
  toolScope?: string;
  operations: Map<AbortController, Promise<unknown>>;
  closing?: Promise<void>;
  session: AgentSession;
  unsubscribe: () => void;
  sender: PiSessionClient;
  bridge: PiToolCallBridge;
  interactions: PiSessionInteractions;
  detachSender: () => void;
  /** 动态 systemPrompt（before_agent_start 每轮替换，渲染端经 set-system-prompt 更新） */
  systemPromptRef: HostSystemPrompt;
  /** main-chat 场景下对应的资料库名，供增量记忆提取使用；其余场景为 undefined */
  memoryDatabase: string | undefined;
  /** 桥接工具名全集：切活跃集时据此只动桥接工具，保留 pi 自己的内置默认 */
  bridgedToolNames: Set<string>;
  scope: string;
  modelRef: { providerId: string; modelId: string };
  thinkingLevel?: PiThinkingLevel;
  /** 渲染端请求的工作目录（原样，收养时据此判断是否需要重建） */
  requestedCwd: string;
  /** 展示 entry 写入器：prompt/steer 登记，用户消息落盘后紧跟着写 */
  displayWriter: ReturnType<typeof createDisplayEntryWriter>;
  /** 最近活动时间（空闲回收用） */
  lastActive: number;
}

export interface PiSessionCreateRequest {
  toolScope?: string;
  databaseName?: string;
  sessionId: string;
  scope: string;
  /** 聊天场景（带所属对象，如 `vibe-learning-chat:12`）；学习项目对话据此固定工作目录 */
  chatScope?: string;
  cwd: string;
  modelRef: { providerId: string; modelId: string };
  systemPrompt?: string;
  /** 持久会话目录相对库名（默认当前活跃库）；传 null 强制 inMemory（测试/单轮） */
  persist?: boolean;
  /**
   * 打开已有会话（resume）：相对当前库会话目录的文件名。
   * pi 从 JSONL 自己恢复上下文，所以这条路不需要 initialMessages。
   */
  sessionFile?: string;
  /**
   * 新建时的 pi 会话 id（= 目录表主键，跨重建稳定）。与 sessionId（本进程内的宿主登记键，
   * 每次重建都换）是两回事：前者标识「这条对话」，后者标识「这一次打开」。
   */
  piSessionId?: string;
  /** 浏览器扩展对话：会话落在 browser-sessions/<页面键>/，按 piSessionId 找文件（与 sessionFile 互斥） */
  browserPageUrl?: string;
  /** 手动指定 bash.exe（pi-dev 面板联调用；产品化的设置项在工具管理落地） */
  shellPath?: string;
  /** 渲染端 ToolRegistry 工具清单（桥接为 pi customTools），含当前停用项 */
  customTools?: PiHostToolSpec[];
  /** 其中本轮活跃的工具名；缺省全部活跃。pi 注册表装配后不可追加，故全集注册、只切活跃集 */
  activeToolNames?: string[];
  /** 推理档位（缺省由 pi 按模型能力取默认） */
  thinkingLevel?: PiThinkingLevel;
  /** 历史灌入（桌面 chat-core 消息；system/tool 消息由转换器忽略） */
  initialMessages?: RequestMessage[];
  /** agent 层自动重试上限（默认 5，对齐旧链路 DEFAULT_CHAT_MAX_RETRIES） */
  retryMaxRetries?: number;
  /** 有审批条与提问卡的入口：注册 ask-question，需确认的工具等待用户 */
  interactive?: boolean;
  /** 不启用 pi 自带的文件与命令工具（read/edit/write/bash…），只用桥接与宿主工具 */
  hostToolsOnly?: boolean;
  /** 用量审计归属；缺省按 scope 推导功能 */
  source?: UsageSource;
}

export interface SubagentSessionOptions {
  agent: SubagentSession;
  directory: string;
  permissionScope: PiPermissionScope;
}

class PiSessionHostModule {
  private static subagentRuntime: PiSubagentHost | undefined;

  public static subagents(): PiSubagentHost {
    return (PiSessionHostModule.subagentRuntime ??= new PiSubagentHost(
      {
        get: id => PiSessionHostModule.sessions.get(id),
        create: (sender, request, child) =>
          PiSessionHostModule.createSession(sender, request, child),
        prompt: (id, text) => PiSessionHostModule.prompt(id, text),
        abort: id => PiSessionHostModule.abort(id),
        dispose: id => PiSessionHostModule.disposeSession(id),
        operation: (id, run) => PiSessionHostModule.runExclusiveSession(id, run),
        systemPrompt: hosted => renderHostSystemPrompt(hosted.systemPromptRef),
      },
      join(PathUtil.getAppDir(), "subagents")
    ));
  }

  private static readonly access = new PiSessionAccess();
  private static readonly creating = new Set<string>();
  private static readonly blockedDirectories = new Set<string>();
  private static readonly libraryLeases = new Map<string, () => void>();
  private static readonly sessions = new Map<string, HostedSession>();
  private static latestProviders: LLMProviderSetting[] = [];
  private static shellPath: string | undefined;
  private static permissionMode = normalizePermissionMode(undefined);
  /** 取证开关：PI_DUMP_REQUESTS=1 时出站请求写 ~/.editor/pi-request-dumps/（image_url 截断防膨胀） */
  private static readonly requestDumpDir: string | undefined = process.env.PI_DUMP_REQUESTS
    ? join(PathUtil.getAppDir(), "pi-request-dumps")
    : undefined;

  public static init() {
    // 对话删除时一起清理它的子 Agent（编排记录与子会话历史）
    onChatSessionsDeleted((database, ids) => {
      void PiSessionHostModule.subagents()
        .forgetParents(database, ids)
        .catch(error => console.error("[PiSessionHost] 清理已删对话的子 Agent 失败:", error));
    });
    ipcMain.handle(
      "pi-session:lock-library",
      async (event, { databaseName }: { databaseName: string }) =>
        PiSessionHostModule.guard(async () => {
          const release = await PiSessionHostModule.acquireLibrary(databaseName);
          const unlock = () => {
            release();
            event.sender.removeListener("destroyed", unlock);
            event.sender.removeListener("render-process-gone", unlock);
            event.sender.removeListener("did-navigate", unlock);
          };
          if (event.sender.isDestroyed()) {
            unlock();
            throw new Error("同步窗口已关闭");
          }
          event.sender.once("destroyed", unlock);
          event.sender.once("render-process-gone", unlock);
          event.sender.once("did-navigate", unlock);
          PiSessionHostModule.libraryLeases.set(chatSessionDirOf(databaseName), unlock);
          return {};
        })
    );
    ipcMain.handle(
      "pi-session:unlock-library",
      (_event, { databaseName }: { databaseName: string }) => {
        const dir = chatSessionDirOf(databaseName);
        PiSessionHostModule.libraryLeases.get(dir)?.();
        PiSessionHostModule.libraryLeases.delete(dir);
        PiSessionHostModule.blockedDirectories.delete(dir);
        return { ok: true };
      }
    );
    ipcMain.handle(
      "pi-session:install-download",
      (
        _event,
        {
          databaseName,
          hasSessions,
          reusedSessionFiles,
        }: {
          databaseName: string;
          hasSessions: boolean;
          reusedSessionFiles?: string[];
        }
      ) =>
        PiSessionHostModule.guard(async () => {
          if (!PiSessionHostModule.libraryLeases.has(chatSessionDirOf(databaseName)))
            throw new Error("同步尚未锁定会话目录");
          const databasePath = libraryRegistry.databasePath(databaseName);
          assertDatabaseSyncLockOwned(databasePath);
          const { default: modules } = await import("../module-init/ModuleInitManager");
          for (const name of ["local-content", "whiteboard-documents"]) {
            const ready = await modules.initModule(name);
            if (!ready.success) throw new Error(ready.error ?? "文档保存服务尚未就绪");
          }
          assertDatabaseSyncLockOwned(databasePath);
          if (
            [...databaseModule.databases.keys()].some(
              name =>
                databaseModule.formatDatabaseName(name) ===
                databaseModule.formatDatabaseName(databaseName)
            )
          )
            throw new Error("替换资料库前必须先关库");
          const downloadPath = `${databasePath}.download.tmp`;
          if (!existsSync(downloadPath)) throw new Error("待安装的资料库文件不存在");
          const downloadedSessions = hasSessions ? `${databasePath}.sessions.download` : undefined;
          if (downloadedSessions && !existsSync(downloadedSessions))
            throw new Error("待安装的对话目录不存在");
          prepareDatabaseDownload(downloadPath);
          await mainContentIndexDBManager.prepareDownload(
            databaseName,
            databasePath,
            downloadPath,
            hasSessions ? (reusedSessionFiles ?? []) : undefined
          );
          await whiteboardDocumentsModule.releaseLibrary(databaseName);
          getLocalContentRuntime(databaseName).releaseLibrary(databaseName);
          assertDatabaseSyncLockOwned(databasePath);
          installDatabaseDownload(
            databasePath,
            downloadPath,
            chatSessionDirOf(databaseName),
            downloadedSessions
          );
          return {};
        })
    );
    PiSessionHostModule.shellPath = detectBashShellPath();
    setInterval(() => PiSessionHostModule.sweepIdleSessions(), IDLE_SWEEP_INTERVAL_MS).unref?.();
    databaseModule.onDatabaseConnected(dbName => {
      if (databaseModule.getCurrentDatabaseName() === dbName)
        PiSessionHostModule.releaseOtherLibraries(dbName);
    });
    if (PiSessionHostModule.requestDumpDir) {
      mkdirSync(PiSessionHostModule.requestDumpDir, { recursive: true });
      console.log(`[PiSessionHost] 请求 dump 已开启：${PiSessionHostModule.requestDumpDir}`);
    }

    userSettingModule.onSettingChanged(({ newSetting }) => {
      PiSessionHostModule.latestProviders = resolveV2Providers(newSetting);
      PiSessionHostModule.permissionMode = normalizePermissionMode(
        newSetting.agentPermission?.mode
      );
      for (const hosted of PiSessionHostModule.sessions.values())
        hosted.interactions.permissions.modeChanged();
    });
    void userSettingModule.getSettingSnapshot().then(setting => {
      PiSessionHostModule.latestProviders = resolveV2Providers(setting);
      PiSessionHostModule.permissionMode = normalizePermissionMode(setting.agentPermission?.mode);
    });

    ipcMain.handle("pi-session:create", async (event, request: PiSessionCreateRequest) => {
      return PiSessionHostModule.createSession(event.sender, request);
    });
    ipcMain.handle("pi-session:interactions", event => ({
      ok: true,
      snapshots: [...PiSessionHostModule.sessions.values()]
        .filter(hosted => hosted.sender === event.sender)
        .map(hosted => hosted.interactions.snapshot()),
    }));
    ipcMain.handle(
      "pi-session:approve-tool",
      (
        event,
        {
          sessionId,
          requestId,
          choice,
        }: {
          sessionId: string;
          requestId: string;
          choice: PiToolApprovalChoice;
        }
      ) => {
        const hosted = PiSessionHostModule.sessions.get(sessionId);
        if (!hosted || hosted.sender !== event.sender) return { ok: false, error: "会话不存在" };
        return hosted.interactions.permissions.decide(requestId, choice)
          ? { ok: true }
          : { ok: false, error: "审批已结束，请刷新会话状态" };
      }
    );
    ipcMain.handle(
      "pi-session:answer-question",
      (
        event,
        {
          sessionId,
          requestId,
          answers,
        }: { sessionId: string; requestId: string; answers: unknown }
      ) => {
        const hosted = PiSessionHostModule.sessions.get(sessionId);
        if (!hosted || hosted.sender !== event.sender) return { ok: false, error: "会话不存在" };
        const error = hosted.interactions.questions.answer(requestId, answers);
        return error ? { ok: false, error } : { ok: true };
      }
    );
    ipcMain.handle(
      "pi-session:prompt",
      async (
        _event,
        {
          sessionId,
          text,
          images,
          display,
          retry,
        }: {
          sessionId: string;
          text: string;
          images?: Array<{ path?: string; dataUrl?: string }>;
          display?: PiPromptDisplay;
          retry?: PiPromptRetry;
        }
      ) => {
        return PiSessionHostModule.prompt(sessionId, text, images, display, retry);
      }
    );
    ipcMain.handle("pi-session:compact", (event, { sessionId }: { sessionId: string }) => {
      const hosted = PiSessionHostModule.sessions.get(sessionId);
      if (!hosted || hosted.sender !== event.sender) return { ok: false, missing: true };
      return PiSessionHostModule.runExclusiveSession(sessionId, async () => {
        if (!hosted.session.isIdle) return { ok: false, error: "请等当前回答结束后再压缩" };
        hosted.manualCompaction = true;
        try {
          const result = await hosted.session.compact();
          return { ok: true, estimatedTokensAfter: result.estimatedTokensAfter };
        } catch (error) {
          if (
            error instanceof Error &&
            ["Already compacted", "Nothing to compact (session too small)"].includes(error.message)
          )
            return { ok: true, unchanged: true };
          throw error;
        } finally {
          hosted.manualCompaction = false;
        }
      });
    });
    ipcMain.handle(
      "pi-session:steer",
      async (
        event,
        {
          sessionId,
          text,
          images,
          display,
        }: {
          sessionId: string;
          text: string;
          images?: Array<{ path?: string; dataUrl?: string }>;
          display?: PiPromptDisplay;
        }
      ) => {
        const hosted = PiSessionHostModule.sessions.get(sessionId);
        if (!hosted || hosted.sender !== event.sender) return { ok: false, error: "会话不存在" };
        return PiSessionHostModule.runWithSession(sessionId, async signal => {
          const runId = hosted.session.activePromptRunId;
          if (runId === undefined) return { ok: false, reason: "not-streaming" };
          const piImages = await Promise.all(
            (images ?? []).map(image => readPromptImage(image, signal, hosted.resourceContext))
          );
          signal.throwIfAborted();
          const displayData = toDisplayData(text, display);
          if (displayData) hosted.displayWriter.expect(displayData);
          const outcome = await steerHostSession(hosted.session, text, piImages, runId);
          if (!outcome.ok && displayData) hosted.displayWriter.discard(displayData);
          return outcome;
        });
      }
    );
    ipcMain.handle(
      "pi-session:abort",
      async (
        event,
        { sessionId, compactionOnly }: { sessionId: string; compactionOnly?: boolean }
      ) => {
        const hosted = PiSessionHostModule.sessions.get(sessionId);
        if (!hosted || hosted.sender !== event.sender) return { ok: false, error: "会话不存在" };
        if (compactionOnly) {
          if (hosted.manualCompaction) hosted.session.abortCompaction();
          return { ok: true };
        }
        await PiSessionHostModule.subagentRuntime?.stop(sessionId);
        await PiSessionHostModule.abort(sessionId);
        // 中止不清 pi 的插话队列：没送达的插话会滞留，等下一次 prompt 开跑时被一起吞进去。
        // 停止的语义是「这些都别发了」，所以这里清空，未送达的文本交渲染端退回待发送队列。
        const cleared = hosted.session.clearQueue();
        return {
          ok: true,
          stranded: [...cleared.steering, ...cleared.followUp],
        };
      }
    );
    ipcMain.handle("pi-session:dispose", async (event, { sessionId }: { sessionId: string }) => {
      if (PiSessionHostModule.sessions.get(sessionId)?.sender !== event.sender)
        return { ok: false, error: "会话不存在" };
      await PiSessionHostModule.disposeSession(sessionId);
      return { ok: true };
    });
    // 命令执行环境：设置页据此显示自动检测到什么、实际会用哪个，并校验用户填的路径
    ipcMain.handle("pi-session:shell-info", async (_event, payload?: { probe?: string }) => {
      const probe = payload?.probe?.trim();
      const setting = await userSettingModule.getSettingSnapshot();
      const configured = (setting.agentShell?.path as string | undefined)?.trim() || undefined;
      const target = probe ?? configured;
      return {
        ok: true,
        detected: PiSessionHostModule.shellPath,
        configured,
        /** 用户填的路径是否真实存在（空表示没填，不作判断） */
        configuredExists: target ? existsSync(target) : undefined,
        effective: PiSessionHostModule.resolveShellPath(setting),
      };
    });
    // 对话工作目录：对话栏据此显示实际目录与仓库分支（空 / 不存在 = 应用数据目录）
    ipcMain.handle("pi-session:workspace-info", async (_event, payload?: { cwd?: string }) =>
      PiSessionHostModule.guard(async () => ({
        info: await readWorkspaceInfo(payload?.cwd, PathUtil.getAppDir()),
      }))
    );
    ipcMain.handle("pi-session:workspace-branches", async (_event, payload: { cwd: string }) =>
      PiSessionHostModule.guard(async () => ({
        branches: await listWorkspaceBranches(
          resolveWorkspaceCwd(payload.cwd, PathUtil.getAppDir()).cwd
        ),
      }))
    );
    ipcMain.handle(
      "pi-session:workspace-checkout",
      async (_event, payload: { cwd: string; branch: string }) =>
        PiSessionHostModule.guard(async () => {
          await checkoutWorkspaceBranch(
            resolveWorkspaceCwd(payload.cwd, PathUtil.getAppDir()).cwd,
            payload.branch
          );
          return {};
        })
    );
    // 打开对话：读会话文件当前叶子路径，投影成桌面展示消息。纯读，不起 pi 会话
    ipcMain.handle("pi-session:transcript", async (_event, location: PiSessionLocation) =>
      PiSessionHostModule.guard(async () => {
        const { file, sessionDir } = await PiSessionHostModule.locate(location);
        return readChatTranscript(file, sessionDir);
      })
    );
    // 树谱视图：只含用户消息的精简树。宿主开着就读它的 SessionManager（内存里最新），否则读文件
    ipcMain.handle("pi-session:tree", async (_event, location: PiSessionLocation) =>
      PiSessionHostModule.guard(async () => {
        const { file, sessionDir } = await PiSessionHostModule.locate(location);
        const hosted = file ? PiSessionHostModule.findByFile(file) : undefined;
        return {
          nodes: hosted
            ? conversationTreeOf(hosted.session.sessionManager)
            : readConversationTree(file, sessionDir),
        };
      })
    );
    // 正文引用的一轮：沿该轮所在分支读（不在当前分支也能读），已删除返回 turn: null
    ipcMain.handle(
      "pi-session:turn",
      async (_event, payload: { location: PiSessionLocation; entryId: string }) =>
        PiSessionHostModule.guard(async () => {
          const { file } = await PiSessionHostModule.locate(payload.location);
          return { turn: await readConversationTurn(file, payload.entryId) };
        })
    );
    // 改会话树：编辑重发/重新生成 = 回退，从这里建分支 = 分叉，切版本，删除 = 省略。
    // 宿主开着这个文件时直接在它的 SessionManager 上改（两个 SessionManager 同时写一个文件会互相
    // 覆盖），改完 refreshContext——会话不重建，本会话的工具授权不丢；运行中不允许改。
    // 没开着就直接打开文件改
    ipcMain.handle(
      "pi-session:edit",
      async (_event, { location, edit }: { location: PiSessionLocation; edit: SessionEdit }) =>
        PiSessionHostModule.guard(async () => {
          const { file, sessionDir } = await PiSessionHostModule.locate(location);
          if (!file) throw new Error("对话还没有保存下来，暂时不能修改历史");
          const release = PiSessionHostModule.access.acquire([file]);
          try {
            const hosted = PiSessionHostModule.findByFile(file);
            if (!hosted) {
              applySessionEditToFile(file, edit);
              notifyMemorySessionEdit(file, location);
              return readChatTranscript(file, sessionDir);
            }
            const { session } = hosted;
            if (
              hosted.closing ||
              hosted.operations.size ||
              session.isStreaming ||
              session.isCompacting
            ) {
              throw new Error("回答进行中，请先停止再修改历史");
            }
            const hostedKey = [...PiSessionHostModule.sessions].find(
              ([, item]) => item === hosted
            )?.[0];
            if (hostedKey === undefined) throw new Error("会话已释放，无法应用修改");
            await PiSessionHostModule.subagentRuntime?.stop(hostedKey);
            applySessionEdit(session.sessionManager, edit);
            notifyMemorySessionEdit(file, location);
            session.refreshContext();
            hosted.lastActive = Date.now();
            return chatTranscriptOf(session.sessionManager);
          } finally {
            release();
          }
        })
    );
    // 同步只枚举会话文件，字节由宿主分块读写。
    ipcMain.handle(
      "pi-session:sync-files",
      async (_event, { databaseName }: { databaseName: string }) =>
        PiSessionHostModule.guard(async () => {
          const dir = chatSessionDirOf(databaseName);
          return {
            files: listSessionFiles(dir).map(name => {
              const path = join(dir, name);
              const { size, mtimeMs } = statSync(path);
              return { name, path, size, mtimeMs };
            }),
          };
        })
    );
    ipcMain.handle("pi-session:find-by-scope", async (event, { scope }: { scope: string }) => {
      // 渲染层重载后本地会话表丢失：按 scope 找主进程仍持有的会话（取最近创建的一个）
      let found: string | undefined;
      for (const [sessionId, hosted] of PiSessionHostModule.sessions) {
        if (hosted.scope === scope && hosted.sender === event.sender) found = sessionId;
      }
      const hosted = found ? PiSessionHostModule.sessions.get(found) : undefined;
      const lastAssistant = hosted?.session.state.messages.findLast(
        message => message.role === "assistant"
      );
      return {
        ok: true,
        sessionId: found,
        modelRef: hosted?.modelRef,
        thinkingLevel: hosted?.thinkingLevel,
        cwd: hosted?.requestedCwd,
        toolSpecs: hosted?.toolSpecs,
        toolScope: hosted?.toolScope,
        busy: found ? PiSessionHostModule.states().find(state => state.id === found)?.busy : false,
        ...(hosted ? chatTranscriptOf(hosted.session.sessionManager) : {}),
        manualCompaction: hosted?.manualCompaction,
        runStartedAt: hosted?.runStartedAt,
        lastAssistantOutcome:
          lastAssistant?.role === "assistant"
            ? { finishReason: lastAssistant.stopReason, errorMessage: lastAssistant.errorMessage }
            : undefined,
        streamingMessage: hosted?.session.state.streamingMessage,
      };
    });
    ipcMain.handle(
      "pi-session:set-active-tools",
      (
        _event,
        { sessionId, activeToolNames }: { sessionId: string; activeToolNames: string[] }
      ) => {
        const hosted = PiSessionHostModule.sessions.get(sessionId);
        if (!hosted) return { ok: false, error: "会话不存在" };
        applyActiveTools(hosted.session, hosted.bridgedToolNames, activeToolNames);
        return { ok: true };
      }
    );
    ipcMain.handle(
      "pi-session:set-system-prompt",
      async (_event, { sessionId, systemPrompt }: { sessionId: string; systemPrompt: string }) => {
        const hosted = PiSessionHostModule.sessions.get(sessionId);
        if (!hosted) return { ok: false, error: "会话不存在" };
        hosted.systemPromptRef.current = systemPrompt;
        return { ok: true };
      }
    );
    ipcMain.handle(
      "pi-session:tool-result",
      async (
        _event,
        {
          sessionId,
          toolCallId,
          result,
          executionId,
        }: {
          sessionId: string;
          toolCallId: string;
          result: unknown;
          executionId?: string;
        }
      ) => {
        if (!executionId) return { ok: false, error: "缺少工具执行身份" };
        // IPC 入参只在类型上收窄：载荷形状由渲染端工具桥契约保证
        PiSessionHostModule.sessions
          .get(sessionId)
          ?.bridge.handleResult(toolCallId, result as PiHostToolCallResult, executionId);
        return { ok: true };
      }
    );
    ipcMain.handle(
      "pi-session:tool-error",
      async (
        _event,
        {
          sessionId,
          toolCallId,
          error,
          executionId,
        }: {
          sessionId: string;
          toolCallId: string;
          error: string;
          executionId?: string;
        }
      ) => {
        if (!executionId) return { ok: false, error: "缺少工具执行身份" };
        PiSessionHostModule.sessions
          .get(sessionId)
          ?.bridge.handleError(toolCallId, error, executionId);
        return { ok: true };
      }
    );
    ipcMain.handle(
      "pi-session:tool-update",
      async (
        _event,
        {
          sessionId,
          toolCallId,
          partial,
          executionId,
        }: {
          sessionId: string;
          toolCallId: string;
          partial: Record<string, unknown>;
          executionId?: string;
        }
      ) => {
        if (!executionId) return { ok: false, error: "缺少工具执行身份" };
        PiSessionHostModule.sessions
          .get(sessionId)
          ?.bridge.handleUpdate(toolCallId, partial, executionId);
        return { ok: true };
      }
    );
  }

  /** 桌面和 CLI 共享会话静默边界；CLI 已持有跨进程文件锁。 */
  public static async acquireLibrary(
    databaseName: string,
    externalLock = false
  ): Promise<() => void> {
    const dir = chatSessionDirOf(databaseName);
    const databasePath = libraryRegistry.databasePath(databaseName);
    const release = PiSessionHostModule.access.acquire([dir]);
    let releaseFile: (() => void) | undefined;
    try {
      if (externalLock) {
        if (!isDatabaseSyncLocked(databasePath)) throw new Error("CLI 尚未锁定数据库");
      } else releaseFile = acquireDatabaseSyncLock(databasePath);
      const sessions = PiSessionHostModule.states().filter(
        item => item.file && dirname(item.file) === dir
      );
      if (sessions.some(item => item.busy || item.retained))
        throw new Error("此库仍有对话在运行，请停止回答后再同步");
      PiSessionHostModule.blockedDirectories.add(dir);
      await Promise.all(sessions.map(item => PiSessionHostModule.disposeSession(item.id)));
      let released = false;
      const unlock = () => {
        if (released) return;
        released = true;
        try {
          releaseFile?.();
        } finally {
          release();
          PiSessionHostModule.blockedDirectories.delete(dir);
          PiSessionHostModule.libraryLeases.delete(dir);
        }
      };
      PiSessionHostModule.libraryLeases.set(dir, unlock);
      return unlock;
    } catch (error) {
      try {
        releaseFile?.();
      } finally {
        release();
        PiSessionHostModule.blockedDirectories.delete(dir);
      }
      throw error;
    }
  }

  private static async createSession(
    sender: PiSessionClient,
    request: PiSessionCreateRequest,
    child?: SubagentSessionOptions
  ) {
    if (
      PiSessionHostModule.sessions.has(request.sessionId) ||
      PiSessionHostModule.creating.has(request.sessionId)
    ) {
      return { ok: false, error: "会话已存在" };
    }
    let interactions: PiSessionInteractions | undefined;
    let bridge: PiToolCallBridge | undefined;
    let release: (() => void) | undefined;
    PiSessionHostModule.creating.add(request.sessionId);
    try {
      const setting = await userSettingModule.getSettingSnapshot();
      PiSessionHostModule.permissionMode = normalizePermissionMode(setting.agentPermission?.mode);
      const authPath = join(PathUtil.getAppDir(), "pi", "auth.json");
      const modelRuntime = await createHostModelRuntime(
        authPath,
        PiSessionHostModule.latestProviders
      );
      // 会话目录：浏览器扩展对话跟页面走（与库无关），其余跟当前库
      const sessionDir =
        child?.directory ??
        (request.persist === false
          ? undefined
          : request.browserPageUrl
            ? browserSessionDirOf(request.browserPageUrl)
            : request.databaseName
              ? chatSessionDirOf(request.databaseName)
              : await PiSessionHostModule.currentSessionDir());
      const libraryName =
        child?.agent.databaseName ??
        request.databaseName ??
        request.source?.library ??
        (!request.browserPageUrl && sessionDir ? basename(sessionDir) : undefined);
      const resourceContext = libraryName
        ? resourceContextForLocation(libraryRegistry.location(libraryName))
        : undefined;
      if (sessionDir && !request.browserPageUrl)
        assertDatabaseNotSyncing(libraryRegistry.databasePath(libraryName ?? basename(sessionDir)));
      if (sessionDir && PiSessionHostModule.blockedDirectories.has(sessionDir))
        throw new Error("对话记录正在同步，请稍后重试");
      release = PiSessionHostModule.access.acquire([
        ...(sessionDir
          ? [
              join(sessionDir, `@${request.piSessionId ?? request.sessionId}`),
              ...(request.sessionFile ? [resolveSessionFile(sessionDir, request.sessionFile)] : []),
              ...(request.browserPageUrl && request.piSessionId
                ? [findSessionFileById(sessionDir, request.piSessionId)].filter(
                    (file): file is string => Boolean(file)
                  )
                : []),
            ]
          : []),
        `host:${request.sessionId}`,
      ]);
      bridge = new PiToolCallBridge(sender, request.sessionId);
      const agentTools = request.hostToolsOnly
        ? []
        : PiSessionHostModule.subagents().tools(request.sessionId, child?.agent);
      const toolSpecs = (request.customTools ?? []).filter(
        tool => !(SUBAGENT_TOOL_NAMES as readonly string[]).includes(tool.name)
      );
      interactions = new PiSessionInteractions({
        sessionId: request.sessionId,
        interactive: request.interactive === true,
        tools: [
          ...toolSpecs,
          ...agentTools.map(tool => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters as Record<string, unknown>,
            risk: "read" as const,
            source: "subagents",
          })),
        ],
        permissionScope: child?.permissionScope,
        getMode: () => PiSessionHostModule.permissionMode,
        send: snapshot => {
          PiSessionHostModule.touch(request.sessionId);
          if (sender.isDestroyed()) throw new Error("会话窗口已关闭");
          sender.send("pi-session-interactions", snapshot);
        },
      });
      const bridgedToolNames = new Set(toolSpecs.map(tool => tool.name));
      const customTools = [
        ...bridge.toToolDefinitions(toolSpecs),
        ...interactions.hostTools(),
        ...agentTools,
      ];
      const memoryDatabase =
        sessionDir && !request.browserPageUrl && request.chatScope === "main-chat"
          ? (request.databaseName ?? basename(sessionDir))
          : undefined;
      const systemPromptRef: HostSystemPrompt = {
        current: request.systemPrompt ?? "",
        memory: memoryDatabase ? null : "",
        memoryDatabase,
      };
      const initialSystemPrompt = systemPromptRef.current;
      // 文件可能还不存在：pi 等第一条 assistant 消息出现才落盘（首轮预检失败就没有文件），
      // 不存在时 assembleHostSession 按 piSessionId 新建（见其注释）
      if (request.piSessionId) assertSafeSessionId(request.piSessionId);
      const openedFile =
        sessionDir && request.piSessionId
          ? [...PiSessionHostModule.sessions.values()].find(
              hosted =>
                hosted.session.sessionId === request.piSessionId &&
                hosted.session.sessionFile &&
                dirname(hosted.session.sessionFile) === sessionDir
            )?.session.sessionFile
          : undefined;
      const sessionFile =
        openedFile ??
        (!sessionDir
          ? undefined
          : request.browserPageUrl
            ? request.piSessionId
              ? findSessionFileById(sessionDir, request.piSessionId)
              : undefined
            : request.sessionFile
              ? resolveSessionFile(sessionDir, request.sessionFile)
              : undefined);
      // 同一文件只能有一个宿主（两个 SessionManager 并发写会互相覆盖）：空闲的顶替、忙的拒绝
      const conflict = resolveFileConflict(PiSessionHostModule.states(), sessionFile);
      if ("reject" in conflict) {
        interactions.dispose();
        bridge.dispose();
        return { ok: false, error: conflict.reject };
      }
      await Promise.all(conflict.dispose.map(id => PiSessionHostModule.disposeSession(id)));
      // resume 时历史已在 JSONL 里，灌入会重复
      const initialMessages =
        !sessionFile && request.initialMessages?.length
          ? await desktopMessagesToPi(
              request.initialMessages,
              request.modelRef.providerId,
              request.modelRef.modelId
            )
          : [];
      const workspace = resolveSessionCwd(
        request,
        resourceContext?.directory ?? PathUtil.getAppDir()
      );
      if (workspace.missing) {
        console.warn(`[PiSessionHost] 对话工作目录不存在，改用应用数据目录：${request.cwd}`);
      }
      const providerName = resolveV2Providers(setting).find(
        provider => provider.id === request.modelRef.providerId
      )?.name;
      const session = await assembleHostSession({
        cwd: workspace.cwd,
        agentDir: join(PathUtil.getAppDir(), "pi"),
        modelRuntime,
        modelRef: request.modelRef,
        ...(providerName ? { providerName } : {}),
        sessionDir,
        ...(sessionFile ? { sessionFile } : {}),
        ...(request.piSessionId ? { sessionId: request.piSessionId } : {}),
        systemPrompt: request.systemPrompt,
        shellPath: request.shellPath || PiSessionHostModule.resolveShellPath(setting),
        ...(customTools.length > 0 ? { customTools } : {}),
        ...(request.thinkingLevel ? { thinkingLevel: request.thinkingLevel } : {}),
        ...(initialMessages.length > 0 ? { initialMessages } : {}),
        ...(request.retryMaxRetries !== undefined
          ? { retry: { maxRetries: request.retryMaxRetries } }
          : { retry: { maxRetries: 5 } }),
        ...(PiSessionHostModule.requestDumpDir
          ? { dumpRequestDir: PiSessionHostModule.requestDumpDir }
          : {}),
        // 动态 systemPrompt：渲染端经 set-system-prompt 更新，每轮 agent start 前替换；
        // 个人背景在本宿主第一轮计算后冻结（见 renderHostSystemPrompt）。
        ...(initialSystemPrompt !== undefined
          ? {
              resourceLoader: await createHostResourceLoader({
                cwd: workspace.cwd,
                agentDir: join(PathUtil.getAppDir(), "pi"),
                systemPrompt: initialSystemPrompt,
                extensionFactories: [createDynamicSystemPromptExtension(systemPromptRef)],
                ...(PiSessionHostModule.requestDumpDir
                  ? { dumpRequestDir: PiSessionHostModule.requestDumpDir }
                  : {}),
              }),
            }
          : {}),
      });
      if (request.hostToolsOnly && ownsPPTDraft(sender, workspace.cwd))
        interactions.permissions.allowWorkspaceWrites();
      interactions.install(session);
      // 全集已注册，收敛到本轮活跃子集（缺省全部活跃，保持旧行为）
      if (request.activeToolNames) {
        applyActiveTools(session, bridgedToolNames, request.activeToolNames);
      }
      if (request.hostToolsOnly) {
        restrictToHostTools(session, new Set(customTools.map(tool => tool.name)));
      }
      if (sender.isDestroyed()) {
        interactions.dispose();
        session.dispose();
        bridge.dispose();
        return { ok: false, error: "会话窗口已关闭" };
      }
      const displayWriter = createDisplayEntryWriter(session);
      const onSenderClosed = () => PiSessionHostModule.disposeSession(request.sessionId);
      sender.once("destroyed", onSenderClosed);
      sender.once("render-process-gone", onSenderClosed);
      const parsedScope = parseSessionScope(request.scope);
      const trackUsage = createSessionUsageTracker(
        () => ({
          providerId: request.modelRef.providerId,
          modelId: request.modelRef.modelId,
          feature: request.source?.feature || featureOfScope(parsedScope.scope),
          scope: parsedScope.scope,
          sessionId: session.sessionId,
          entityId: request.source?.entityId ?? null,
          library: request.source?.library ?? parsedScope.library ?? request.databaseName ?? null,
          customCost: PiAiRuntimeModule.isCustomPriced(
            request.modelRef.providerId,
            request.modelRef.modelId
          ),
        }),
        input => modelUsageModule.record(input)
      );
      const unsubscribe = session.subscribe(sessionEvent => {
        const hosted = PiSessionHostModule.sessions.get(request.sessionId);
        if (hosted) {
          if (sessionEvent.type === "agent_start") hosted.runStartedAt ??= Date.now();
          else if (sessionEvent.type === "agent_settled") hosted.runStartedAt = undefined;
        }
        if (sessionEvent.type === "agent_start") setMemoryForeground(request.sessionId, true);
        if (sessionEvent.type === "agent_end") {
          if (memoryDatabase && session.sessionFile)
            emitMemorySourceChanged(memoryDatabase, {
              kind: "chat",
              id: session.sessionId,
            });
          setMemoryForeground(request.sessionId, false);
          emitAgentRunEnded(request.scope);
        }
        trackUsage(sessionEvent);
        PiSessionHostModule.touch(request.sessionId);
        PiSessionHostModule.subagentRuntime?.onEvent(request.sessionId, sessionEvent);
        if (sender.isDestroyed()) return;
        try {
          sender.send("pi-session-event", {
            sessionId: request.sessionId,
            event: sessionEvent,
            ...(sessionEvent.type === "compaction_end" ? { modelRef: request.modelRef } : {}),
          });
        } catch (error) {
          console.error("[PiSessionHost] 事件序列化失败:", error);
        }
      });
      PiSessionHostModule.sessions.set(request.sessionId, {
        resourceContext,
        chatScope: request.chatScope,
        databaseName:
          request.databaseName ??
          request.source?.library ??
          (sessionDir ? basename(sessionDir) : "data"),
        interactive: request.interactive === true,
        hostToolsOnly: request.hostToolsOnly === true,
        childAgent: child?.agent,
        toolSpecs: structuredClone(toolSpecs),
        toolScope: request.toolScope,
        operations: new Map(),
        session,
        unsubscribe,
        sender,
        bridge,
        interactions,
        detachSender: () => {
          sender.removeListener("destroyed", onSenderClosed);
          sender.removeListener("render-process-gone", onSenderClosed);
        },
        systemPromptRef,
        memoryDatabase,
        bridgedToolNames,
        scope: request.scope,
        modelRef: request.modelRef,
        thinkingLevel: request.thinkingLevel,
        requestedCwd: request.cwd,
        displayWriter,
        lastActive: Date.now(),
      });
      if (!child && !request.hostToolsOnly)
        PiSessionHostModule.subagents().attach(request.sessionId);
      // 回传会话文件（相对会话目录）与 pi 会话 id：目录表据此登记，下次打开走 resume
      return {
        ok: true,
        piSessionId: session.sessionId,
        ...(session.sessionFile ? { sessionFile: basename(session.sessionFile) } : {}),
      };
    } catch (error) {
      interactions?.dispose();
      bridge?.dispose();
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      release?.();
      PiSessionHostModule.creating.delete(request.sessionId);
    }
  }

  /**
   * 实际使用的 shell：用户在设置里填的优先（路径不存在则忽略，避免 pi 拿着坏路径
   * 起不来 bash 又不说明原因），否则用启动时的自动检测；两者皆空由 pi 走 powershell 兜底。
   */
  private static resolveShellPath(setting: { agentShell?: { path?: string } }): string | undefined {
    const { path, ignoredConfigured } = resolveAgentShellPath({
      ...(setting.agentShell?.path ? { configured: setting.agentShell.path } : {}),
      ...(PiSessionHostModule.shellPath ? { detected: PiSessionHostModule.shellPath } : {}),
    });
    if (ignoredConfigured) {
      console.warn(`[PiSessionHost] 设置里的 shell 路径不存在，改用自动检测：${ignoredConfigured}`);
    }
    return path;
  }

  // ── 主进程客户端（浏览器扩展桥不经渲染端直接驱动会话）───────────────────────

  /** 以主进程客户端建会话（sender 由调用方实现 PiSessionClient） */
  public static create(client: PiSessionClient, request: PiSessionCreateRequest) {
    return PiSessionHostModule.createSession(client, request);
  }

  /**
   * 提交一轮（渲染端 IPC 与主进程客户端共用）。会话空闲时 pi 的 prompt 要等整轮跑完才返回，
   * 调用方需要「立即返回」时不要 await 它（坑 7）。
   */
  public static async prompt(
    sessionId: string,
    text: string,
    images?: Array<{ path?: string; dataUrl?: string }>,
    display?: PiPromptDisplay,
    retry?: PiPromptRetry
  ): Promise<{ ok: boolean; error?: string }> {
    return PiSessionHostModule.runExclusiveSession(sessionId, async signal => {
      const hosted = PiSessionHostModule.sessions.get(sessionId);
      if (!hosted) return { ok: false, error: "会话已关闭" };
      if (hosted.operations.size > 1) return { ok: false, error: "Agent is already processing" };
      // 展示 entry 的模型文本取实际送给 pi 的 text（逐字相同，投影才认领得上）
      const displayData = toDisplayData(text, display);
      try {
        if (hosted.chatScope) {
          const setting = await userSettingModule.getSettingSnapshot();
          signal.throwIfAborted();
          applyChatCompactionThreshold(hosted.session, setting.chatCompactionPercent);
        }
        if (
          retry &&
          (await retryHostSession(
            hosted.session,
            retry,
            renderHostSystemPrompt(hosted.systemPromptRef),
            signal
          ))
        ) {
          hosted.lastActive = Date.now();
          return { ok: true };
        }
        // 渲染端只传定位信息（path/dataUrl），主进程读文件转 pi 的 base64 ImageContent
        const piImages = await Promise.all(
          (images ?? []).map(image => readPromptImage(image, signal, hosted.resourceContext))
        );
        signal.throwIfAborted();
        if (displayData) hosted.displayWriter.expect(displayData);
        hosted.lastActive = Date.now();
        await hosted.session.prompt(text, {
          // 与插话同理：关掉模板/技能展开，落盘的用户消息与送出文本逐字一致，展示 entry 才认领得上
          expandPromptTemplates: false,
          preflightResult: () => {
            if (signal.aborted) void hosted.session.abort();
          },
          ...(piImages.length > 0 ? { images: piImages } : {}),
        });
        return { ok: true };
      } catch (error) {
        if (displayData) hosted.displayWriter.discard(displayData);
        // 用户停止属预期路径
        if (!signal.aborted)
          console.error(`[PiSessionHost] 提交对话失败: sessionId=${sessionId}`, error);
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  /** 启动新一轮前同步占位；插话继续使用允许并行准备的普通操作入口。 */
  private static runExclusiveSession<T extends { ok: boolean }>(
    sessionId: string,
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T | { ok: false; error: string }> {
    const hosted = PiSessionHostModule.sessions.get(sessionId);
    if (!hosted || hosted.closing) return Promise.resolve({ ok: false, error: "会话已关闭" });
    if (hosted.operations.size || hosted.session.isStreaming || hosted.session.isCompacting) {
      return Promise.resolve({
        ok: false,
        error: "Agent is already processing",
      });
    }
    return PiSessionHostModule.runWithSession(sessionId, run);
  }

  private static async runWithSession<T extends { ok: boolean }>(
    sessionId: string,
    run: (signal: AbortSignal) => Promise<T>
  ): Promise<T | { ok: false; error: string }> {
    const hosted = PiSessionHostModule.sessions.get(sessionId);
    if (!hosted || hosted.closing) return { ok: false, error: "会话已关闭" };
    if (hosted.resourceContext) {
      try {
        libraryRegistry.location(hosted.databaseName, hosted.resourceContext.locationId);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (hosted.childAgent) {
      try {
        assertDatabaseNotSyncing(libraryRegistry.databasePath(hosted.databaseName));
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    const file = hosted.session.sessionFile;
    if (
      file &&
      hosted.databaseName &&
      dirname(dirname(file)) === chatSessionRoot(hosted.databaseName)
    ) {
      try {
        assertDatabaseNotSyncing(libraryRegistry.databasePath(hosted.databaseName));
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    const controller = new AbortController();
    const task = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return run(controller.signal);
    });
    hosted.operations.set(controller, task);
    try {
      return await task;
    } catch (error) {
      // 用户停止属预期路径
      if (!controller.signal.aborted)
        console.error(`[PiSessionHost] 会话操作失败: sessionId=${sessionId}`, error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      hosted.operations.delete(controller);
      PiSessionHostModule.subagentRuntime?.idle(sessionId);
    }
  }

  public static async abort(sessionId: string): Promise<void> {
    const hosted = PiSessionHostModule.sessions.get(sessionId);
    if (!hosted) return;
    for (const controller of hosted.operations.keys()) controller.abort();
    await hosted.session.abort();
    await Promise.allSettled([...hosted.operations.values()]);
    hosted.session.clearQueue();
  }

  public static dispose(sessionId: string): Promise<void> {
    return PiSessionHostModule.disposeSession(sessionId);
  }

  public static interactionsOf(sessionId: string) {
    return PiSessionHostModule.sessions.get(sessionId)?.interactions;
  }

  /** 宿主会话当前路径的投影（读内存里的 SessionManager，不开文件） */
  public static transcriptOf(sessionId: string): ChatSessionMessage[] {
    const hosted = PiSessionHostModule.sessions.get(sessionId);
    return hosted ? piEntriesToDesktopMessages(transcriptOf(hosted.session.sessionManager)) : [];
  }

  /** 工具桥回传（主进程客户端执行完工具后调用；渲染端走 pi-session:tool-* IPC） */
  public static bridgeOf(sessionId: string): PiToolCallBridge | undefined {
    return PiSessionHostModule.sessions.get(sessionId)?.bridge;
  }

  private static touch(sessionId: string): void {
    const hosted = PiSessionHostModule.sessions.get(sessionId);
    if (hosted) hosted.lastActive = Date.now();
  }

  /** 生命周期判定用的会话状态（忙 = 在跑或有待用户处理的交互） */
  private static states(): HostedSessionState[] {
    return [...PiSessionHostModule.sessions.entries()].map(([id, hosted]) => {
      const snapshot = hosted.interactions.snapshot();
      return {
        id,
        file: hosted.session.sessionFile,
        retained: Boolean(PiSessionHostModule.subagentRuntime?.pinned(hosted)),
        busy:
          Boolean(hosted.closing) ||
          hosted.operations.size > 0 ||
          hosted.session.isStreaming ||
          hosted.session.isCompacting ||
          snapshot.approvals.length > 0 ||
          snapshot.questions.length > 0,
        lastActive: hosted.lastActive,
      };
    });
  }

  /** 空闲回收：空闲超过 IDLE_DISPOSE_MS 的宿主释放，下次发送从会话文件恢复 */
  private static sweepIdleSessions(): void {
    for (const id of idleSessionsToDispose(PiSessionHostModule.states(), Date.now())) {
      console.log(`[PiSessionHost] 空闲回收会话: ${id}`);
      PiSessionHostModule.disposeSession(id);
    }
  }

  /** 切库：释放其他库目录里的空闲宿主（它们不会再被用到） */
  private static releaseOtherLibraries(databaseName: string): void {
    const ids = idleSessionsOfOtherLibraries(
      PiSessionHostModule.states(),
      chatSessionRoot(databaseName),
      chatSessionDirOf(databaseName)
    );
    ids.forEach(id => PiSessionHostModule.disposeSession(id));
  }

  private static disposeSession(sessionId: string): Promise<void> {
    const hosted = PiSessionHostModule.sessions.get(sessionId);
    if (!hosted) return Promise.resolve();
    if (hosted.closing) return hosted.closing;
    hosted.closing = (async () => {
      hosted.detachSender();
      await PiSessionHostModule.subagentRuntime?.release(sessionId);
      await PiSessionHostModule.abort(sessionId);
      emitAgentRunEnded(hosted.scope);
      hosted.displayWriter.dispose();
      hosted.interactions.dispose();
      hosted.unsubscribe();
      setMemoryForeground(sessionId, false);
      hosted.session.dispose();
      hosted.bridge.dispose();
      if (hosted.childAgent && !hosted.sender.isDestroyed())
        hosted.sender.send("pi-subagents:release-tools", { sessionId });
      PiSessionHostModule.sessions.delete(sessionId);
    })();
    return hosted.closing;
  }

  /** 当前库的会话目录：与开库迁移同一取法（chatSessionDirOf），两处不一致迁移写出的文件就找不到 */
  private static async currentSessionDir(): Promise<string> {
    try {
      const setting = await userSettingModule.getSettingSnapshot();
      const name = setting?.database?.active;
      return chatSessionDirOf(typeof name === "string" && name ? name : "data");
    } catch {
      return chatSessionDirOf("data");
    }
  }

  /** 会话位置 → 绝对路径（浏览器对话还没落盘时 file 为空） */
  private static async locate(
    location: PiSessionLocation
  ): Promise<{ file: string | undefined; sessionDir: string }> {
    if ("pageUrl" in location) {
      return {
        file: browserSessionFile(location.pageUrl, location.sessionId),
        sessionDir: browserSessionDirOf(location.pageUrl),
      };
    }
    const sessionDir = location.databaseName
      ? chatSessionDirOf(location.databaseName)
      : await PiSessionHostModule.currentSessionDir();
    assertDatabaseNotSyncing(libraryRegistry.databasePath(basename(sessionDir)));
    return {
      file: resolveSessionFile(sessionDir, location.sessionFile),
      sessionDir,
    };
  }

  private static findByFile(file: string): HostedSession | undefined {
    for (const hosted of PiSessionHostModule.sessions.values()) {
      if (hosted.session.sessionFile === file) return hosted;
    }
    return undefined;
  }

  private static async guard<T extends object>(
    run: () => Promise<T>
  ): Promise<({ ok: true } & T) | { ok: false; error: string }> {
    try {
      return { ok: true, ...(await run()) };
    } catch (error) {
      // 错误只以 ok:false 返回给界面，不留痕时日志里看不到失败原因
      console.warn("[PiSessionHost] 会话操作返回失败:", error);
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

/** 渲染端传来的展示形态 + 实际送给 pi 的文本 → 展示 entry 载荷 */
const toDisplayData = (
  text: string,
  display: PiPromptDisplay | undefined
): DesktopDisplayData | undefined =>
  display && Array.isArray(display.content) && display.content.length > 0
    ? {
        modelText: text,
        content: display.content,
        ...(display.clientId ? { clientId: display.clientId } : {}),
      }
    : undefined;

/**
 * 宿主会话的系统提示：current 由渲染端 set-system-prompt 更新；memory 是个人背景，
 * 在本宿主第一轮按该轮输入计算后冻结，后台归纳不改动它，保证同一宿主内系统提示逐字稳定。
 */
export interface HostSystemPrompt {
  current: string;
  memory: string | null;
  memoryDatabase: string | undefined;
}

function renderHostSystemPrompt(prompt: HostSystemPrompt, query?: string): string {
  if (prompt.memory === null && prompt.memoryDatabase) {
    try {
      prompt.memory = assistantMemory.context(prompt.memoryDatabase, query?.slice(0, 300));
    } catch {
      prompt.memory = "";
    }
  }
  return [prompt.current, prompt.memory ?? ""].filter(Boolean).join("\n\n");
}

function notifyMemorySessionEdit(file: string, location: PiSessionLocation) {
  if (!("sessionFile" in location)) return;
  const name = location.databaseName ?? databaseModule.getCurrentDatabaseName();
  const db = databaseModule.getCurrentDatabase();
  if (
    !db?.open ||
    databaseModule.formatDatabaseName(name) !==
      databaseModule.formatDatabaseName(databaseModule.getCurrentDatabaseName())
  )
    return;
  const row = db
    .prepare("SELECT id FROM chat_session WHERE session_file=? AND scope='main-chat'")
    .get(basename(file)) as { id: string } | undefined;
  if (row) emitMemorySourceChanged(name, { kind: "chat", id: row.id }, true);
}

/** 动态 systemPrompt 扩展：每轮 agent start 前替换为渲染端当前值 + 冻结的个人背景 */
const createDynamicSystemPromptExtension = (
  systemPromptRef: HostSystemPrompt
): InlineExtension => ({
  name: "dynamic-system-prompt",
  hidden: true,
  factory: (pi: ExtensionAPI) => {
    pi.on("before_agent_start", event => {
      if (event.messageType !== "user") return;
      const current = renderHostSystemPrompt(systemPromptRef, event.prompt);
      return current ? { systemPrompt: current } : undefined;
    });
  },
});

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

async function readPromptImage(
  image: { path?: string; dataUrl?: string },
  signal: AbortSignal,
  context?: LibraryResourceContext
): Promise<ImageContent> {
  if (image.dataUrl) {
    const match = image.dataUrl.match(/^data:([^;]+);base64,(.+)$/s);
    if (!match) throw new Error("图片数据无效，请重新添加图片");
    return { type: "image", data: match[2], mimeType: match[1] };
  }
  if (!image.path) throw new Error("缺少图片路径，请重新添加图片");
  if (!context && image.path.startsWith("~/.editor/"))
    throw new Error("本库图片缺少所属资料库上下文");
  const resolved = context ? resolveLibraryResourcePath(image.path, context) : image.path;
  if (/^https?:\/\//i.test(resolved)) {
    const response = await fetch(resolved, { signal });
    if (!response.ok) throw new Error(`无法读取图片（HTTP ${response.status}）`);
    return {
      type: "image",
      data: Buffer.from(await response.arrayBuffer()).toString("base64"),
      mimeType: response.headers.get("content-type")?.split(";", 1)[0] || "image/png",
    };
  }

  const path = resolved.startsWith("~/")
    ? join(PathUtil.getHomeDir(), resolved.slice(2))
    : resolved;
  try {
    const buffer = await readFile(path, { signal });
    return {
      type: "image",
      data: buffer.toString("base64"),
      mimeType: MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "image/png",
    };
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`无法读取图片「${basename(path)}」，请确认原文件仍可访问`, { cause: error });
  }
}

export default PiSessionHostModule;
