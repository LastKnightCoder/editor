import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, dirname, resolve } from "node:path";
import {
  ModelRuntime,
  SessionManager,
  SettingsManager,
  createAgentSessionServices,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  type AgentSession,
  type ExtensionAPI,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import type { AgentSessionContext, AgentSubmissionUpdate } from "@tau/plugins/agent";
import type {
  AgentProtocolPeer,
  AgentMethodContext,
  AgentReplayPolicy,
  AgentMethodHandler,
} from "@tau/plugins/agent-peer";
import {
  parseAgentSubmissionInput,
  createAgentSessionControlService,
} from "@tau/plugins/agent-submissions";
import {
  AgentProtocolError,
  agentJson,
  parseAgentSessionContext,
  sameAgentSessionContext,
} from "@tau/plugins/agent-protocol";
import type { JsonValue } from "@tau/plugins";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  createHostModelRuntime,
  detectBashShellPath,
  createDisplayEntryWriter,
  applyActiveTools,
  restrictToHostTools,
  createRequestDumpExtension,
} from "../pi-session-host-core";
import { retryHostSession } from "../pi-session-retry";
import { agentFailureFields } from "./log-fields";
import { NativePiRuntime, AgentRuntimeTerminal } from "./native";
import {
  parseAgentRuntimeInitialization,
  parseAgentRuntimeSessionConfiguration,
  type AgentRuntimeSessionConfiguration,
} from "./configuration";
import { runtimeRecord, runtimeString } from "./validation";
import type { AgentRuntimeBootstrap } from "./process";
import { bindRuntimeHostTools, authorizeRuntimeTool } from "./tool-bindings";
import type { AgentHostToolBinding } from "./host-tools";
import { nativeRuntimeJson } from "./json";
import { createNativeProviderResources, type NativeProviderResources } from "./provider-resources";
import { PiSessionProjector, piSessionRevision, type AgentRuntimePhase } from "./projection";
import { closeDanglingToolCalls } from "../pi-session-files";
import { registerDesktopOperations } from "./desktop-operations";
import { runtimeDisplay, runtimeRetry } from "./desktop-input";
import { AgentModuleScope } from "./module-scope";
import { AgentInputSubmissions } from "./submissions";

interface RuntimeCall extends AgentMethodContext {
  effective: AgentSessionContext;
  expectedRevision?: string;
  sessionBound: boolean;
  promptOverride?: string;
  promptFailure?: Error;
}

const version = { major: 1, minor: 0 };
const preludeName = "tau-runtime-prelude";
const barrierName = "tau-runtime-barrier";

export class AgentRuntimeController {
  private readonly calls = new AsyncLocalStorage<RuntimeCall>();
  private readonly lifetime = new AbortController();
  private readonly uiPrompts = new Set<symbol>();
  private readonly uiPromptRequests: { owner: symbol; requestId?: string }[] = [];
  private readonly submissionListeners = new Set<(update: AgentSubmissionUpdate) => void>();
  private readonly submissions = new AgentInputSubmissions(
    update => {
      for (const listener of this.submissionListeners) {
        try {
          listener(update);
        } catch (error) {
          this.report(error);
        }
      }
      void this.peer
        .forSession(update.context)
        .emit(
          {
            domain: "session",
            method: "submission-update",
            payloadVersion: version,
            payload: nativeRuntimeJson(update),
          },
          { binding: "runtime" }
        )
        .catch(error => this.report(error));
    },
    execution => {
      if (this.uiPromptRequests.at(-1)?.requestId === execution.requestId)
        this.terminal?.acceptInput("\x1b");
    }
  );
  private host: NativePiRuntime | undefined;
  private models: ModelRuntime | undefined;
  private providerResources: NativeProviderResources | undefined;
  private terminal: AgentRuntimeTerminal | undefined;
  private opening: Promise<NativePiRuntime> | undefined;
  private closing: Promise<void> | undefined;
  private phase: AgentRuntimePhase = "new";
  private readonly projector = new PiSessionProjector();
  private binding: "bound" | "invalid" = "bound";
  private lastReady: AgentSessionContext | undefined;
  private promptOverride: string | undefined;
  private promptFromHost = false;
  private readonly displays = new WeakMap<
    AgentSession,
    ReturnType<typeof createDisplayEntryWriter>
  >();
  private readonly undelivered = new WeakMap<
    AgentSession,
    ReturnType<AgentSession["clearQueue"]>
  >();
  private moduleScope: AgentModuleScope | undefined;

  constructor(
    private readonly peer: AgentProtocolPeer,
    private readonly bootstrap: AgentRuntimeBootstrap
  ) {
    registerDesktopOperations((domain, method, handler) => this.register(domain, method, handler), {
      session: () => this.require().session,
      mutate: run => this.require().mutate(run),
      checkpoint: () => this.emitCheckpoint(),
      withPrompt: (prompt, run) => this.withPrompt(prompt, run),
    });
    this.register(
      "runtime",
      "initialize",
      (value, context) => this.initialize(value, context),
      "runtime"
    );
    this.register("runtime", "snapshot", () => this.snapshot(), "runtime");
    this.register(
      "runtime",
      "diagnostics",
      () => ({ pid: process.pid, memory: process.memoryUsage(), usage: process.resourceUsage() }),
      "runtime"
    );
    this.register("runtime", "close", () => this.close(), "runtime");
    this.register("session", "prompt", (value, context) => this.prompt(value, context));
    this.register("session", "submit", (value, context) => {
      const input = parseAgentSubmissionInput(value);
      const session = this.require().session;
      return this.submissions.submit(session, input, context.execution, options => {
        const call: RuntimeCall = {
          ...context,
          effective: parseAgentSessionContext(context.execution),
          signal: AbortSignal.any([
            this.lifetime.signal,
            ...(options.signal ? [options.signal] : []),
          ]),
        };
        return this.calls.run(call, async () => {
          call.signal.throwIfAborted();
          await session.prompt(input.text, { ...options, signal: call.signal });
          if (call.promptFailure)
            throw new AgentProtocolError(
              "HOST_CONTEXT_FAILED",
              call.promptFailure.message,
              "unknown",
              true
            );
        });
      });
    });
    this.register(
      "session",
      "submission-status",
      (value, context) =>
        this.submissions.status(
          runtimeString(runtimeRecord(value, "提交查询").targetRequestId, "targetRequestId"),
          context.execution
        ),
      "session",
      "repeatable"
    );
    this.register(
      "session",
      "submission-wait",
      (value, context) =>
        this.submissions.wait(
          runtimeString(runtimeRecord(value, "提交等待").targetRequestId, "targetRequestId"),
          context.execution,
          context.signal
        ),
      "session",
      "repeatable"
    );
    this.register("session", "cancel", (value, context) =>
      this.submissions.cancel(
        runtimeString(runtimeRecord(value, "提交取消").targetRequestId, "targetRequestId"),
        context.execution,
        context.signal
      )
    );
    this.register("session", "wait", async () => {
      await this.require().session.waitForIdle();
      return this.snapshot();
    });
    this.register("session", "abort", async () => {
      await this.abort(this.require().session);
      return this.snapshot();
    });
    this.register("session", "queue", () => this.require().session.getQueuedInputs());
    this.register("session", "clear-queue", () => {
      const session = this.require().session;
      const queued = session.clearQueue();
      const stopped = this.undelivered.get(session);
      this.undelivered.delete(session);
      return stopped ? this.mergeQueues(stopped, queued) : queued;
    });
    this.register("session", "new", async () => {
      await this.require().runtime.newSession();
      return this.snapshot();
    });
    this.register("session", "switch", async value => {
      const input = runtimeRecord(value, "切换会话");
      await this.require().runtime.switchSession(runtimeString(input.path, "会话文件"), {
        cwdOverride: input.cwd === undefined ? undefined : runtimeString(input.cwd, "cwd"),
      });
      return this.snapshot();
    });
    this.register("session", "import", async value => {
      const input = runtimeRecord(value, "导入会话");
      await this.require().runtime.importFromJsonl(
        runtimeString(input.path, "会话文件"),
        input.cwd === undefined ? undefined : runtimeString(input.cwd, "cwd")
      );
      return this.snapshot();
    });
    this.register("history", "entries", () => {
      const manager = this.require().session.sessionManager;
      return {
        header: manager.getHeader(),
        entries: manager.getEntries(),
        leafId: manager.getLeafId(),
        revision: this.revision(),
      };
    });
    this.register("history", "tree", () => this.require().session.sessionManager.getTree());
    this.register("history", "fork", async value => {
      const input = runtimeRecord(value, "分叉会话");
      const position = input.position === undefined ? "before" : input.position;
      if (position !== "at" && position !== "before")
        throw new AgentProtocolError("INVALID_ARGUMENT", "分叉位置无效");
      await this.require().runtime.fork(runtimeString(input.entryId, "entryId"), { position });
      return this.snapshot();
    });
    this.register("history", "navigate", async value => {
      const input = runtimeRecord(value, "切换分支");
      await this.require().session.navigateTree(runtimeString(input.entryId, "entryId"));
      return this.snapshot();
    });
    this.register("history", "compact", value => {
      const input = runtimeRecord(value, "压缩会话");
      return this.require().session.compact(
        input.instructions === undefined ? undefined : runtimeString(input.instructions, "压缩要求")
      );
    });
    this.register("resources", "reload", async () => {
      await this.require().session.reload();
      return this.snapshot();
    });
    this.register("tools", "list", () => ({
      all: this.require().session.getAllTools(),
      active: this.require().session.getActiveToolNames(),
    }));
    this.register("tools", "set-active", async value => {
      const input = runtimeRecord(value, "工具选择");
      if (!Array.isArray(input.names))
        throw new AgentProtocolError("INVALID_ARGUMENT", "工具名称必须是数组");
      this.require().session.setActiveToolsByName(
        input.names.map(name => runtimeString(name, "工具名称"))
      );
      await this.emitCheckpoint();
      return this.snapshot();
    });
    this.register("models", "list", () => this.require().runtime.services.modelRuntime.getModels());
    this.register("models", "set", async value => {
      const input = runtimeRecord(value, "切换模型");
      const model = this.require().runtime.services.modelRuntime.getModel(
        runtimeString(input.providerId, "providerId"),
        runtimeString(input.modelId, "modelId")
      );
      if (!model) throw new AgentProtocolError("MODEL_NOT_FOUND", "模型未注册");
      await this.require().session.setModel(model);
      return this.snapshot();
    });
    this.register("context", "set-prompt", value => {
      const input = runtimeRecord(value, "系统提示");
      if (typeof input.text !== "string")
        throw new AgentProtocolError("INVALID_ARGUMENT", "系统提示必须是文本");
      this.promptOverride = input.text;
      return null;
    });
    this.register("terminal", "input", value => {
      const input = runtimeRecord(value, "终端输入");
      if (typeof input.data !== "string")
        throw new AgentProtocolError("INVALID_ARGUMENT", "终端输入必须是文本");
      return this.requireTerminal().acceptInput(input.data);
    });
    this.register("terminal", "resize", value => {
      const input = runtimeRecord(value, "终端尺寸");
      if (typeof input.columns !== "number" || typeof input.rows !== "number")
        throw new AgentProtocolError("INVALID_ARGUMENT", "终端尺寸无效");
      this.requireTerminal().resize(input.columns, input.rows);
      if (input.redraw === true) this.requireTerminal().redraw();
      return null;
    });
  }

  dispose(): Promise<void> {
    return this.close();
  }

  private register(
    domain: string,
    method: string,
    handler: (value: JsonValue, context: RuntimeCall) => unknown | Promise<unknown>,
    binding: "runtime" | "session" = "session",
    replay: AgentReplayPolicy = "retain"
  ): void {
    const invoke: AgentMethodHandler = (value, context) => {
      const record =
        value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
      const call: RuntimeCall = {
        ...context,
        effective: parseAgentSessionContext(context.execution),
        sessionBound: binding === "session",
        expectedRevision:
          record?.expectedRevision === undefined
            ? undefined
            : runtimeString(record.expectedRevision, "expectedRevision"),
      };
      return this.calls.run(call, async () => {
        if (
          this.isClosed &&
          domain !== "terminal" &&
          !(domain === "runtime" && (method === "close" || method === "snapshot"))
        )
          throw new AgentProtocolError("SESSION_CLOSED", "会话容器已关闭");
        try {
          if (call.expectedRevision !== undefined && call.expectedRevision !== this.revision())
            throw new AgentProtocolError("HISTORY_CONFLICT", "会话历史已变化");
          const result = await handler(value, call);
          await this.host?.flush();
          return nativeRuntimeJson(result);
        } catch (error) {
          if (domain === "runtime" && method === "initialize" && !this.isClosed)
            this.phase = "failed";
          if (error instanceof AgentProtocolError)
            throw new AgentProtocolError(
              error.code,
              error.message,
              error.executionState,
              error.retryable,
              { operation: { domain, method }, cause: error.details ?? null }
            );
          throw error;
        }
      });
    };
    this.peer.register({ domain, method, payloadVersion: version, binding, replay }, invoke);
  }

  private localControl(signal: AbortSignal) {
    return createAgentSessionControlService({
      context: () => {
        signal.throwIfAborted();
        return {
          ...this.bootstrap.identity,
          ...this.peer.sessionContext,
          revision: this.revision(),
        };
      },
      request: (operation, execution, observed) => {
        const active = AbortSignal.any([signal, ...(observed ? [observed] : [])]);
        active.throwIfAborted();
        if (
          execution.runtimeId !== this.bootstrap.identity.runtimeId ||
          execution.generation !== this.bootstrap.identity.generation
        )
          throw new AgentProtocolError("RUNTIME_REPLACED", "原物理会话容器已替换");
        return this.peer.forSession(execution).request(
          {
            domain: "host.session",
            method: "operate",
            payloadVersion: version,
            payload: nativeRuntimeJson(operation),
          },
          { ...execution, signal: active }
        );
      },
      subscribe: listener => {
        signal.throwIfAborted();
        const remove = () => {
          this.submissionListeners.delete(listener);
          signal.removeEventListener("abort", remove);
        };
        this.submissionListeners.add(listener);
        signal.addEventListener("abort", remove, { once: true });
        return { dispose: remove };
      },
    });
  }

  private async initialize(value: JsonValue, call: RuntimeCall): Promise<unknown> {
    if (this.phase !== "new")
      throw new AgentProtocolError("ALREADY_INITIALIZED", "会话容器已经初始化");
    this.phase = "opening";
    const input = parseAgentRuntimeInitialization(value);
    this.promptOverride = input.systemPrompt;
    this.promptFromHost = input.desktop?.dynamicPrompt === true;
    const authPath = input.authPath ?? join(this.bootstrap.agentDir, "auth.json");
    const signal = AbortSignal.any([call.signal, this.lifetime.signal]);
    const models = input.providers
      ? await createHostModelRuntime(authPath, input.providers, {
          signal,
          modelsPath: input.modelsPath,
        })
      : await ModelRuntime.create({
          authPath,
          modelsPath: input.modelsPath,
          signal,
          allowModelNetwork: false,
        });
    this.models = models;
    this.providerResources = createNativeProviderResources(
      this.bootstrap.agentDir,
      this.bootstrap.identity,
      input.providers ?? [],
      models
    );
    signal.throwIfAborted();
    const model = input.modelRef
      ? models.getModel(input.modelRef.providerId, input.modelRef.modelId)
      : undefined;
    if (input.modelRef && !model) throw new AgentProtocolError("MODEL_NOT_FOUND", "初始模型未注册");
    const requestedSessionFile = input.sessionFile
      ? resolve(this.bootstrap.cwd, input.sessionFile)
      : undefined;
    const manager =
      requestedSessionFile && existsSync(requestedSessionFile)
        ? SessionManager.open(requestedSessionFile, input.sessionDir, this.bootstrap.cwd)
        : input.sessionDir
          ? SessionManager.create(this.bootstrap.cwd, input.sessionDir, {
              id: input.piSessionId ?? this.bootstrap.session.sessionId,
            })
          : SessionManager.inMemory(this.bootstrap.cwd, {
              id: input.piSessionId ?? this.bootstrap.session.sessionId,
            });
    const configurations = new WeakMap<SessionManager, AgentRuntimeSessionConfiguration>();
    this.terminal = new AgentRuntimeTerminal({
      ...input.terminal,
      send: frame =>
        this.peer.emit({
          domain: "terminal",
          method: "frame",
          payloadVersion: version,
          payload: nativeRuntimeJson(frame),
        }),
      onError: error => this.report(error),
    });
    this.opening = NativePiRuntime.create({
      cwd: this.bootstrap.cwd,
      agentDir: this.bootstrap.agentDir,
      sessionManager: manager,
      modelRuntime: models,
      model,
      thinkingLevel: input.thinkingLevel,
      terminal: this.terminal,
      configureSession: async session => {
        const writer = createDisplayEntryWriter(session);
        const inputs = this.submissions.attach(session);
        this.displays.set(session, writer);
        await this.peer.emit({
          domain: "session",
          method: "checkpoint",
          payloadVersion: version,
          payload: nativeRuntimeJson({
            projection: this.projector.capture(session, this.peer.sessionContext, this.phase, true),
          }),
        });
        return {
          dispose: () => {
            inputs.dispose();
            writer.dispose();
            this.displays.delete(session);
          },
        };
      },
      prepareSession: async target => {
        await this.disposeModules();
        process.chdir(target.cwd);
        const file =
          target.sessionManager === manager
            ? (requestedSessionFile ?? manager.getSessionFile())
            : target.sessionManager.getSessionFile();
        const lease = await this.bindContext(
          target.sessionManager,
          target.cwd,
          true,
          file,
          target.sessionStartEvent?.reason ?? "startup"
        );
        const release = () =>
          this.peer
            .request(
              {
                domain: "host.context",
                method: "release",
                payloadVersion: version,
                payload: { leaseId: lease },
              },
              { binding: "runtime" }
            )
            .then(() => {});
        try {
          if (
            target.sessionManager === manager &&
            requestedSessionFile &&
            !existsSync(requestedSessionFile)
          ) {
            const header = manager.getHeader();
            if (!header) throw new Error("待恢复的会话缺少 header");
            mkdirSync(dirname(requestedSessionFile), { recursive: true });
            writeFileSync(requestedSessionFile, JSON.stringify(header) + "\n", { flag: "wx" });
            manager.setSessionFile(requestedSessionFile);
          }
          closeDanglingToolCalls(target.sessionManager);
          if (target.sessionManager === manager && !requestedSessionFile)
            for (const message of input.initialMessages) manager.appendMessage(message);
        } catch (error) {
          try {
            await release();
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], "会话恢复失败且租约未释放");
          }
          throw error;
        }
        return { dispose: release };
      },
      createServices: async target => {
        const configuration = input.sessionAssembly
          ? parseAgentRuntimeSessionConfiguration(
              await this.peer.forSession().request(
                {
                  domain: "host.context",
                  method: "assemble",
                  payloadVersion: version,
                  payload: null,
                },
                { signal, parentCallId: this.calls.getStore()?.execution.requestId }
              )
            )
          : input;
        signal.throwIfAborted();
        configurations.set(target.sessionManager, configuration);
        this.promptOverride = configuration.systemPrompt;
        this.promptFromHost = configuration.desktop?.dynamicPrompt === true;
        const sessionContext = () => ({ ...this.peer.sessionContext, cwd: target.cwd });
        const scope = new AgentModuleScope(
          {
            runtime: this.bootstrap.identity,
            get session() {
              return sessionContext();
            },
          },
          this.peer,
          signal,
          signal => this.localControl(signal),
          error => this.report(error)
        );
        this.moduleScope = scope;
        try {
          await scope.modules.activate(configuration.modules ?? []);
          signal.throwIfAborted();
          const settings = SettingsManager.create(target.cwd, target.agentDir);
          const shellPath = configuration.shellPath ?? detectBashShellPath();
          settings.applyOverrides({
            quietStartup: true,
            cacheWarming: "streaming",
            ...(configuration.desktop
              ? {
                  retry: {
                    enabled: configuration.desktop.retryMaxRetries > 0,
                    maxRetries: configuration.desktop.retryMaxRetries,
                  },
                }
              : {}),
            ...(shellPath
              ? { shellPath }
              : process.platform === "win32"
                ? { defaultTools: ["read", "powershell", "edit", "write"] }
                : {}),
          });
          return await createAgentSessionServices({
            cwd: target.cwd,
            agentDir: target.agentDir,
            modelRuntime: models,
            settingsManager: settings,
            resourceLoaderOptions: scope.pi.resources({
              cwd: target.cwd,
              agentDir: target.agentDir,
              systemPrompt: configuration.systemPrompt,
              additionalExtensionPaths: [
                ...(this.providerResources ? [this.providerResources.extensionPath] : []),
                ...configuration.resources.extensions,
              ],
              additionalSkillPaths: configuration.resources.skills,
              additionalPromptTemplatePaths: configuration.resources.prompts,
              additionalThemePaths: configuration.resources.themes,
              extensionFactories: [
                this.prelude(configuration.hostTools.bindings),
                ...(configuration.desktop?.dumpRequestDir
                  ? [createRequestDumpExtension(configuration.desktop.dumpRequestDir)]
                  : []),
                createCodemodeExtension({ mode: "on" }),
                createToolSearchExtension(),
                createMcpExtension(),
                this.barrier(configuration.hostTools.authorize),
              ],
              extensionsOverride: base => ({
                ...base,
                extensions: [
                  ...base.extensions.filter(
                    extension => extension.path === `<inline:${preludeName}>`
                  ),
                  ...base.extensions.filter(
                    extension =>
                      extension.path !== `<inline:${preludeName}>` &&
                      extension.path !== `<inline:${barrierName}>`
                  ),
                  ...base.extensions.filter(
                    extension => extension.path === `<inline:${barrierName}>`
                  ),
                ],
              }),
            }),
          });
        } catch (error) {
          try {
            await this.disposeModules();
          } catch (cleanup) {
            throw new AggregateError([error, cleanup], "运行模块装配失败且清理未完成");
          }
          throw error;
        }
      },
      beforeTransition: () => {
        if (this.phase === "failed")
          throw new AgentProtocolError("RUNTIME_FAILED", "会话需要重新建立");
        const current = this.calls.getStore();
        current?.signal.throwIfAborted();
        if (
          current?.sessionBound &&
          !sameAgentSessionContext(current.effective, this.peer.sessionContext)
        )
          throw new AgentProtocolError("SESSION_REPLACED", "原会话操作已失效");
        if (current?.expectedRevision && current.expectedRevision !== this.revision())
          throw new AgentProtocolError("HISTORY_CONFLICT", "会话历史已变化");
      },
      getSessionContext: () => this.peer.sessionContext,
      onEvent: (message, session) =>
        this.peer.forSession(message.context ?? this.peer.sessionContext).emit({
          domain: "session",
          method: "event",
          payloadVersion: version,
          payload: nativeRuntimeJson({
            ...message,
            projection: this.projector.capture(
              session,
              message.context ?? this.peer.sessionContext,
              this.phase
            ),
          }),
        }),
      onSessionReady: async runtime => {
        if (this.isClosed) throw new AgentProtocolError("SESSION_CLOSED", "会话容器已关闭");
        await this.ensureBinding(runtime.session, runtime.cwd);
        const configuration = configurations.get(runtime.session.sessionManager);
        if (!configuration)
          throw new AgentProtocolError("SESSION_ASSEMBLY_MISSING", "原生会话缺少目标装配");
        if (configuration.desktop?.activeBridgeNames)
          applyActiveTools(
            runtime.session,
            new Set(configuration.desktop.bridgedNames),
            configuration.desktop.activeBridgeNames
          );
        if (configuration.desktop?.hostToolsOnly)
          restrictToHostTools(
            runtime.session,
            new Set(
              configuration.hostTools.bindings.map(binding =>
                runtimeString(runtimeRecord(binding.definition, "宿主工具").name, "工具名称")
              )
            )
          );
        await this.moduleScope?.pi.sessionReady(runtime);
        console.info("[agent-runtime] native.session.ready", {
          ...this.peer.runtimeIdentity,
          ...this.peer.sessionContext,
          hostToolCount: configuration.hostTools.bindings.length,
          moduleCount: configuration.modules?.length ?? 0,
        });
        if (this.host) {
          this.lastReady = this.peer.sessionContext;
          this.phase = "ready";
          await this.emitReady();
        }
      },
      onTransitionError: async error => {
        if (this.isClosed) return;
        console.warn("[agent-runtime] native.session.transition.failed", {
          ...this.peer.runtimeIdentity,
          ...this.peer.sessionContext,
          ...agentFailureFields(error),
        });
        if (!this.lastReady || !sameAgentSessionContext(this.lastReady, this.peer.sessionContext)) {
          this.phase = "failed";
          await this.peer.emit({
            domain: "runtime",
            method: "failed",
            payloadVersion: version,
            payload: {
              message: error instanceof Error ? error.message : "会话转换失败",
              context: agentJson(this.peer.sessionContext),
              recovery: "recreate",
            },
          });
        }
      },
      onError: error => this.report(error),
    });
    try {
      this.host = await this.opening;
      if (this.isClosed) {
        await this.host.dispose();
        throw new AgentProtocolError("SESSION_CLOSED", "会话容器已关闭");
      }
      this.phase = "ready";
      this.lastReady = this.peer.sessionContext;
      await this.emitReady();
      return this.snapshot();
    } catch (error) {
      if (!this.isClosed) this.phase = "failed";
      throw error;
    }
  }

  private prelude(tools: readonly AgentHostToolBinding[]): InlineExtension {
    return {
      name: preludeName,
      hidden: true,
      factory: (pi: ExtensionAPI) => {
        let owner = this.peer.forSession();
        for (const tool of bindRuntimeHostTools(tools, () => owner)) pi.registerTool(tool);
        const promptOwner = Symbol();
        let promptDepth = 0;
        pi.on("session_start", async (_event, context) => {
          if (this.binding === "invalid")
            await this.bindContext(context.sessionManager, context.cwd, false);
          owner = this.peer.forSession();
        });
        pi.on("session_tree", async (_event, context) => {
          await this.bindContext(context.sessionManager, context.cwd, false);
          owner = this.peer.forSession();
        });
        pi.on("before_agent_start", async (event, context) => {
          const call = this.calls.getStore();
          if (call?.promptOverride !== undefined) return { systemPrompt: call.promptOverride };
          if (this.promptFromHost) {
            if (event.messageType !== "user") return;
            try {
              const response = await owner.request(
                {
                  domain: "host.context",
                  method: "system-prompt",
                  payloadVersion: version,
                  payload: { query: event.prompt },
                },
                {
                  signal: AbortSignal.any([
                    this.lifetime.signal,
                    ...(call ? [call.signal] : []),
                    ...(context.signal ? [context.signal] : []),
                  ]),
                }
              );
              if (typeof response !== "string")
                throw new AgentProtocolError("INVALID_HOST_RESULT", "宿主系统提示无效");
              return response ? { systemPrompt: response } : undefined;
            } catch (error) {
              context.abort();
              if (call)
                call.promptFailure =
                  error instanceof Error ? error : new Error("宿主上下文准备失败");
              if (!this.lifetime.signal.aborted && !call?.signal.aborted) this.report(error);
              throw error;
            }
          }
          return this.promptOverride === undefined
            ? undefined
            : { systemPrompt: this.promptOverride };
        });
        pi.on("ui_prompt_start", event => {
          promptDepth++;
          this.uiPrompts.add(promptOwner);
          this.uiPromptRequests.push({
            owner: promptOwner,
            requestId: this.calls.getStore()?.execution.requestId,
          });
          const owner = this.peer.forSession();
          setImmediate(() => {
            void owner
              .emit({
                domain: "ui",
                method: "prompt-start",
                payloadVersion: version,
                payload: nativeRuntimeJson(event),
              })
              .catch(error => this.report(error));
          });
        });
        pi.on("ui_prompt_end", event => {
          promptDepth = Math.max(0, promptDepth - 1);
          if (!promptDepth) this.uiPrompts.delete(promptOwner);
          const requestId = this.calls.getStore()?.execution.requestId;
          const index = this.uiPromptRequests.findLastIndex(
            prompt => prompt.owner === promptOwner && prompt.requestId === requestId
          );
          if (index >= 0) this.uiPromptRequests.splice(index, 1);
          void this.peer
            .emit({
              domain: "ui",
              method: "prompt-end",
              payloadVersion: version,
              payload: nativeRuntimeJson(event),
            })
            .catch(error => this.report(error));
        });
        pi.on("session_shutdown", () => {
          this.uiPrompts.delete(promptOwner);
          for (let index = this.uiPromptRequests.length - 1; index >= 0; index--)
            if (this.uiPromptRequests[index]?.owner === promptOwner)
              this.uiPromptRequests.splice(index, 1);
        });
      },
    };
  }

  private barrier(authorize: boolean): InlineExtension {
    return {
      name: barrierName,
      hidden: true,
      factory: (pi: ExtensionAPI) => {
        let owner = this.peer.forSession();
        pi.on("session_start", () => {
          owner = this.peer.forSession();
        });
        pi.on("session_tree", () => {
          owner = this.peer.forSession();
        });
        if (authorize)
          pi.on("tool_call", (event, context) =>
            authorizeRuntimeTool(owner, event, context.signal)
          );
        pi.on("session_shutdown", () => this.invalidate());
        pi.on("session_before_tree", () => this.invalidate());
      },
    };
  }

  private async invalidate(): Promise<void> {
    if (this.binding === "invalid") return;
    const scope = this.peer.sessionContext;
    const call = this.calls.getStore();
    const result = await this.peer
      .forSession(scope)
      .request(
        { domain: "host.context", method: "invalidate", payloadVersion: version, payload: null },
        { binding: "runtime", parentCallId: call?.execution.requestId }
      );
    this.adoptContext(parseAgentSessionContext(result));
    this.binding = "invalid";
    if (!this.isClosed) this.phase = "transitioning";
  }

  private async bindContext(
    manager: Pick<SessionManager, "getSessionId" | "getSessionFile" | "getHeader">,
    cwd: string,
    acquire: boolean,
    sessionFile = manager.getSessionFile(),
    reason?: string
  ): Promise<string> {
    const call = this.calls.getStore();
    const response = await this.peer.request(
      {
        domain: "host.context",
        method: "bind",
        payloadVersion: version,
        payload: nativeRuntimeJson({
          sessionId: manager.getSessionId(),
          sessionFile,
          cwd,
          acquire,
          parentSession: manager.getHeader()?.parentSession,
          reason,
        }),
      },
      { binding: "runtime", parentCallId: call?.execution.requestId, signal: this.lifetime.signal }
    );
    const result = runtimeRecord(response, "宿主绑定结果");
    this.adoptContext(parseAgentSessionContext(result.context));
    this.binding = "bound";
    return runtimeString(result.leaseId, "leaseId");
  }

  private async ensureBinding(session: AgentSession, cwd: string): Promise<void> {
    if (this.binding === "invalid" || this.peer.sessionContext.sessionId !== session.sessionId)
      await this.bindContext(session.sessionManager, cwd, false);
    if (this.peer.sessionContext.sessionId !== session.sessionId)
      throw new AgentProtocolError(
        "SESSION_BINDING_CONFLICT",
        "原生会话与宿主绑定身份不一致",
        "unknown"
      );
  }

  private adoptContext(context: AgentSessionContext): void {
    const call = this.calls.getStore();
    this.peer.replaceSession(context, { retainRequestIds: call ? [call.execution.requestId] : [] });
    this.submissions.adopt(context, call?.execution.requestId);
    if (call) {
      call.effective = context;
      call.expectedRevision = undefined;
    }
  }

  private async prompt(value: JsonValue, context: RuntimeCall): Promise<unknown> {
    const input = runtimeRecord(value, "会话输入");
    if (typeof input.text !== "string")
      throw new AgentProtocolError("INVALID_ARGUMENT", "输入必须是文本");
    const session = this.require().session;
    const display = runtimeDisplay(input.display, input.text);
    const retry = runtimeRetry(input.retry);
    const retryContext = input.text;
    const inputId =
      input.inputId === undefined
        ? (context.execution.inputId ?? randomUUID())
        : runtimeString(input.inputId, "inputId");
    if (context.execution.inputId !== undefined && context.execution.inputId !== inputId)
      throw new AgentProtocolError("INPUT_ID_CONFLICT", "输入身份与执行上下文不一致");
    const images: ImageContent[] =
      input.images === undefined
        ? []
        : (() => {
            if (!Array.isArray(input.images))
              throw new AgentProtocolError("INVALID_ARGUMENT", "图片必须是数组");
            return input.images.map(value => {
              const image = runtimeRecord(value, "图片");
              return {
                type: "image",
                data: runtimeString(image.data, "图片内容"),
                mimeType: runtimeString(image.mimeType, "图片类型"),
              };
            });
          })();
    const abort = () => {
      void this.abort(session).catch(error => this.report(error));
    };
    context.signal.addEventListener("abort", abort, { once: true });
    try {
      context.signal.throwIfAborted();
      if (
        retry &&
        (await this.withPrompt(
          typeof input.retrySystemPrompt === "string"
            ? input.retrySystemPrompt
            : (this.promptOverride ?? ""),
          () => retryHostSession(session, retry, "", context.signal, retryContext)
        ))
      )
        return { inputId, disposition: "handled", snapshot: this.snapshot() };
      if (
        input.expandPromptTemplates !== undefined &&
        typeof input.expandPromptTemplates !== "boolean"
      )
        throw new AgentProtocolError("INVALID_ARGUMENT", "输入展开选项无效");
      const delivery = input.delivery ?? "normal";
      if (delivery !== "normal" && delivery !== "steer" && delivery !== "followUp")
        throw new AgentProtocolError("INVALID_ARGUMENT", "输入队列模式无效");
      const target =
        input.targetRunId === undefined
          ? undefined
          : Number(runtimeString(input.targetRunId, "targetRunId"));
      if (target !== undefined && (!Number.isSafeInteger(target) || target < 1))
        throw new AgentProtocolError("INVALID_ARGUMENT", "目标运行无效");
      let disposition: string | undefined;
      if (display) this.displays.get(session)?.expect(inputId, display);
      await session.prompt(input.text, {
        source: "rpc",
        expandPromptTemplates: input.expandPromptTemplates ?? true,
        inputId,
        ...(images.length ? { images } : {}),
        streamingBehavior: delivery === "steer" ? "steer" : "followUp",
        ...(target === undefined ? {} : { queueForRun: target }),
        preflightResult: result => {
          disposition = result;
          void context
            .report({
              domain: "session",
              method: "preflight",
              payloadVersion: version,
              payload: {
                inputId,
                disposition: result,
                ...(session.activePromptRunId === undefined
                  ? {}
                  : { runId: String(session.activePromptRunId) }),
              },
            })
            .catch(error => {
              if (!context.signal.aborted) this.report(error);
            });
        },
      });
      if (context.promptFailure)
        throw new AgentProtocolError(
          "HOST_CONTEXT_FAILED",
          context.promptFailure.message,
          "unknown",
          true
        );
      if (disposition === "not-streaming")
        throw new AgentProtocolError("RUN_ENDED", "目标运行已结束");
      return { inputId, disposition: disposition ?? "handled", snapshot: this.snapshot() };
    } catch (error) {
      if (display) this.displays.get(session)?.discard(inputId);
      throw error;
    } finally {
      context.signal.removeEventListener("abort", abort);
    }
  }

  private async abort(session: AgentSession): Promise<void> {
    const queued = session.clearQueue();
    const stopped = this.undelivered.get(session);
    this.undelivered.set(session, stopped ? this.mergeQueues(stopped, queued) : queued);
    if (this.host?.session === session && this.uiPrompts.size) this.terminal?.acceptInput("\x1b");
    await session.abort();
  }

  private mergeQueues(
    first: ReturnType<AgentSession["clearQueue"]>,
    second: ReturnType<AgentSession["clearQueue"]>
  ): ReturnType<AgentSession["clearQueue"]> {
    return {
      steering: [...first.steering, ...second.steering],
      followUp: [...first.followUp, ...second.followUp],
      inputs: {
        steering: [...first.inputs.steering, ...second.inputs.steering],
        followUp: [...first.inputs.followUp, ...second.inputs.followUp],
      },
    };
  }

  private async withPrompt<T>(prompt: string, run: () => Promise<T>): Promise<T> {
    const call = this.calls.getStore();
    if (!call || !prompt) return run();
    const previous = call.promptOverride;
    call.promptOverride = prompt;
    try {
      return await run();
    } finally {
      call.promptOverride = previous;
    }
  }

  private revision(session: AgentSession = this.require().session): string {
    return piSessionRevision(session);
  }

  private snapshot() {
    if (!this.host) return { phase: this.phase, context: this.peer.sessionContext };
    const session = this.host.session;
    return {
      phase: this.phase,
      context: this.peer.sessionContext,
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
      cwd: this.host.runtime.cwd,
      isIdle: session.isIdle && !session.isPreparingInput,
      isStreaming: session.isStreaming,
      activeTools: session.getActiveToolNames(),
      model: session.model
        ? { providerId: session.model.provider, modelId: session.model.id }
        : undefined,
      revision: this.revision(session),
    };
  }

  private async emitReady(): Promise<void> {
    await this.host?.flush();
    await this.peer.emit({
      domain: "session",
      method: "ready",
      payloadVersion: version,
      payload: nativeRuntimeJson({
        ...this.snapshot(),
        ...(this.host
          ? {
              projection: this.projector.capture(
                this.host.session,
                this.peer.sessionContext,
                this.phase,
                true
              ),
            }
          : {}),
      }),
    });
  }

  private async emitCheckpoint(): Promise<void> {
    const host = this.require();
    await host.flush();
    await this.peer.emit({
      domain: "session",
      method: "checkpoint",
      payloadVersion: version,
      payload: nativeRuntimeJson({
        projection: this.projector.capture(
          host.session,
          this.peer.sessionContext,
          this.phase,
          true
        ),
      }),
    });
  }

  private require(): NativePiRuntime {
    if (this.phase === "closed") throw new AgentProtocolError("SESSION_CLOSED", "会话容器已关闭");
    if (this.phase === "failed") throw new AgentProtocolError("RUNTIME_FAILED", "会话需要重新建立");
    if (this.phase === "transitioning" || this.binding === "invalid")
      throw new AgentProtocolError(
        "SESSION_TRANSITIONING",
        "会话正在切换，请等待就绪",
        "not-started",
        true
      );
    if (!this.host) throw new AgentProtocolError("SESSION_STARTING", "会话容器尚未就绪");
    return this.host;
  }

  private requireTerminal(): AgentRuntimeTerminal {
    if (!this.terminal) throw new AgentProtocolError("SESSION_STARTING", "终端尚未就绪");
    return this.terminal;
  }

  private close(): Promise<void> {
    this.closing ??= this.cleanup();
    return this.closing;
  }

  private get isClosed(): boolean {
    return this.phase === "closed";
  }

  private async cleanup(): Promise<void> {
    this.phase = "closed";
    this.lifetime.abort();
    this.submissions.dispose();
    if (this.uiPrompts.size) this.terminal?.acceptInput("\x1b");
    await this.opening?.catch(() => undefined);
    const errors: unknown[] = [];
    try {
      await this.host?.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.disposeModules();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.models?.settleCredentialWrites();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.providerResources?.dispose();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length) throw new AggregateError(errors, "原生运行时清理失败");
  }

  private async disposeModules(): Promise<void> {
    const scope = this.moduleScope;
    this.moduleScope = undefined;
    await scope?.dispose();
  }

  private report(error: unknown): void {
    console.warn("[agent-runtime] native.error", {
      ...this.peer.runtimeIdentity,
      ...this.peer.sessionContext,
      ...agentFailureFields(error),
    });
    const message = error instanceof Error ? error.message : "原生会话运行失败";
    void this.peer
      .emit({ domain: "runtime", method: "error", payloadVersion: version, payload: { message } })
      .catch(() => {});
  }
}
