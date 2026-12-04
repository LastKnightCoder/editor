import { randomUUID } from "node:crypto";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { Disposable, JsonValue } from "@tau/plugins";
import type { AgentProtocolMessage } from "@tau/plugins/agent-protocol";
import {
  AgentProtocolError,
  sameAgentSessionContext,
  parseAgentExecutionStamp,
  parseAgentOperation,
} from "@tau/plugins/agent-protocol";
import type {
  AgentControlContext,
  AgentSessionControl,
  AgentExecutionStamp,
  AgentSubmission,
  AgentSubmissionInput,
  AgentSubmissionUpdate,
  AgentCancellation,
} from "@tau/plugins/agent";
import {
  parseAgentSubmission,
  parseAgentSubmissionInput,
  parseAgentSubmissionUpdate,
  parseAgentCancellation,
} from "@tau/plugins/agent-submissions";
import type { AgentMethodContext } from "@tau/plugins/agent-peer";
import type { PiSessionControl, PiSessionView, PiSessionPromptOptions } from "../pi-session-port";
import type { PiHostToolDefinition } from "../pi-host-tool";
import type { PiToolAuthorizationInput } from "../pi-tool-permissions";
import type { PiSessionAccess } from "../pi-session-access";
import type { SessionEdit } from "../pi-session-files";
import {
  parseAgentRuntimeSessionConfiguration,
  type AgentRuntimeInitialization,
  type AgentRuntimeSessionConfiguration,
} from "./configuration";
import type { AgentRuntimePhase } from "./projection";
import { AgentProcessClient, type AgentRuntimeProcess, type AgentProcessExit } from "./process";
import { AgentRuntimeBindings, type AgentSessionTarget } from "./bindings";
import { AgentHostTools } from "./host-tools";
import { PiSessionReadView } from "./read-view";
import { nativeRuntimeJson } from "./json";
import { runtimeRecord, runtimeString } from "./validation";
import { bindAgentHostServices } from "./host-services";
import { agentFailureFields } from "./log-fields";
import type { AgentHostServiceRegistry } from "@tau/plugins/agent-host";

export interface RemotePiSessionOptions {
  id: string;
  workspaceId: string;
  cwd: string;
  agentDir: string;
  process(): AgentRuntimeProcess;
  initialization: Omit<AgentRuntimeInitialization, "hostTools" | "resources" | "terminal"> &
    Partial<Pick<AgentRuntimeInitialization, "resources" | "terminal">>;
  tools: readonly PiHostToolDefinition[];
  assemble?(
    target: AgentSessionTarget,
    context: AgentMethodContext
  ): Promise<{
    tools: readonly PiHostToolDefinition[];
    configuration: Omit<AgentRuntimeSessionConfiguration, "hostTools">;
    resource?: Disposable;
  }>;
  hostServices?: AgentHostServiceRegistry;
  access: PiSessionAccess;
  authorize(
    input: PiToolAuthorizationInput,
    signal: AbortSignal,
    execution: AgentExecutionStamp
  ): Promise<{ block?: boolean; reason?: string; terminate?: boolean } | undefined>;
  systemPrompt(query: string | undefined, context: AgentMethodContext): string | Promise<string>;
  resolveWorkspace(
    target: AgentSessionTarget,
    previousWorkspaceId: string
  ): string | Promise<string>;
  onEvent?(
    event: AgentSessionEvent,
    session: PiSessionView,
    source: { sessionId: string; sessionFile?: string; workspaceId: string; current: boolean }
  ): void;
  onCheckpoint?(
    session: PiSessionView,
    context: AgentControlContext,
    phase: AgentRuntimePhase
  ): void;
  onTerminal?(payload: JsonValue): void;
  onUiPrompt?(phase: "prompt-start" | "prompt-end", payload: JsonValue): void;
  onSubmission?(update: AgentSubmissionUpdate): void;
  onPromptAccepted?(inputId: string): void;
  onError?(error: Error): void;
  onExit?(exit: AgentProcessExit): void;
  signal?: AbortSignal;
  shutdownGraceMs?: number;
  onAllocated?(session: RemotePiSession): void;
}

function isNativeEvent(value: unknown): value is AgentSessionEvent {
  if (!value || typeof value !== "object" || !("type" in value) || typeof value.type !== "string")
    return false;
  if (
    value.type === "message_start" ||
    value.type === "message_end" ||
    value.type === "message_update"
  )
    return (
      "message" in value &&
      !!value.message &&
      typeof value.message === "object" &&
      "role" in value.message &&
      typeof value.message.role === "string"
    );
  return true;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value))
    throw new AgentProtocolError("INVALID_NATIVE_RESULT", "原生队列结果无效", "unknown");
  return value.map(value => (typeof value === "string" ? value : runtimeString(value, "排队输入")));
}

/** Application control and read model for one process; native extensions use the real Pi objects. */
export class RemotePiSession implements PiSessionView, PiSessionControl, AgentSessionControl {
  private readonly view = new PiSessionReadView();
  readonly sessionManager = this.view.sessionManager;
  private client: AgentProcessClient | undefined;
  private bindings: AgentRuntimeBindings | undefined;
  private tools: AgentHostTools | undefined;
  private toolBindings: ReturnType<AgentHostTools["registerTool"]>[] = [];
  private readonly registrations: Disposable[] = [];
  private readonly listeners = new Set<(event: AgentSessionEvent) => void>();
  private closing: Promise<void> | undefined;
  private closed = false;
  private initialized = false;
  private hasProjection = false;
  private processHandle: AgentRuntimeProcess | undefined;
  private exited = false;
  private releasing: Promise<void> | undefined;
  private readonly pendingSubmissions = new Map<string, AgentSubmissionUpdate>();
  private readonly interruptedSubmissions = new Map<string, AgentSubmissionUpdate>();

  private constructor(private readonly options: RemotePiSessionOptions) {}

  static async create(options: RemotePiSessionOptions): Promise<RemotePiSession> {
    if (
      options.shutdownGraceMs !== undefined &&
      (!Number.isSafeInteger(options.shutdownGraceMs) || options.shutdownGraceMs < 1)
    )
      throw new AgentProtocolError("INVALID_ARGUMENT", "容器清理等待时间无效");
    const session = new RemotePiSession(options);
    const startedAt = Date.now();
    const fields = { runtimeId: options.id, workspaceId: options.workspaceId };
    console.info("[agent-runtime] session.initialize.start", {
      ...fields,
      moduleCount: options.initialization.modules?.length ?? 0,
      hostToolCount: options.tools.length,
      resume: !!options.initialization.sessionFile,
      assembly: !!options.assemble,
    });
    try {
      options.onAllocated?.(session);
      await session.initialize();
      if (session.closed)
        throw new AgentProtocolError("SESSION_CLOSED", "会话启动期间已关闭", "unknown");
      console.info("[agent-runtime] session.initialize.ready", {
        ...fields,
        sessionId: session.sessionId,
        pid: session.client?.pid,
        elapsedMs: Date.now() - startedAt,
      });
      return session;
    } catch (error) {
      console.warn("[agent-runtime] session.initialize.failed", {
        ...fields,
        pid: session.client?.pid,
        canceled: options.signal?.aborted ?? false,
        elapsedMs: Date.now() - startedAt,
        ...agentFailureFields(error),
      });
      try {
        await session.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "会话连接失败且清理未完成");
      }
      throw error;
    }
  }

  get sessionId() {
    return this.hasProjection
      ? this.view.status.sessionId
      : (this.options.initialization.piSessionId ?? this.options.id);
  }
  get hasExited(): boolean {
    return !this.processHandle || this.exited || this.client?.hasExited === true;
  }
  get sessionFile() {
    return this.hasProjection
      ? this.view.status.sessionFile
      : this.options.initialization.sessionFile;
  }
  get isIdle() {
    return (
      !this.closed &&
      this.pendingSubmissions.size === 0 &&
      this.hasProjection &&
      this.view.status.phase === "ready" &&
      this.view.status.isIdle
    );
  }
  get isStreaming() {
    return this.hasProjection && this.view.status.isStreaming;
  }
  get isCompacting() {
    return this.hasProjection && this.view.status.isCompacting;
  }
  get activePromptRunId() {
    return this.hasProjection ? this.view.status.activePromptRunId : undefined;
  }
  get modelRef() {
    return this.hasProjection ? this.view.status.model : this.options.initialization.modelRef;
  }
  get operationContext(): AgentControlContext {
    if (!this.client || this.closed || !this.initialized || !this.hasProjection)
      throw new AgentProtocolError("SESSION_NOT_READY", "原生会话控制尚未就绪");
    return Object.freeze({
      ...this.client.peer.runtimeIdentity,
      ...this.client.peer.sessionContext,
      revision: this.view.status.revision,
    });
  }

  async operate(
    input: Parameters<AgentSessionControl["operate"]>[0],
    context: AgentExecutionStamp,
    signal?: AbortSignal
  ): Promise<JsonValue> {
    const current = this.operationContext;
    const execution = parseAgentExecutionStamp(context);
    if (execution.runtimeId !== current.runtimeId || execution.generation !== current.generation)
      throw new AgentProtocolError("RUNTIME_REPLACED", "原物理会话容器已替换");
    const operation = parseAgentOperation(input);
    let payload = operation.payload;
    if (input.expectedRevision !== undefined) {
      const expectedRevision = runtimeString(input.expectedRevision, "expectedRevision");
      if (payload !== null && (typeof payload !== "object" || Array.isArray(payload)))
        throw new AgentProtocolError("INVALID_ARGUMENT", "带历史版本的操作需要对象或空载荷");
      if (
        payload &&
        payload.expectedRevision !== undefined &&
        payload.expectedRevision !== expectedRevision
      )
        throw new AgentProtocolError("REVISION_CONFLICT", "操作的两处历史版本不一致");
      payload = { ...payload, expectedRevision };
    }
    if (!this.client) throw new AgentProtocolError("SESSION_CLOSED", "会话控制已关闭");
    return this.client.peer
      .forSession(execution)
      .request({ ...operation, payload }, { ...execution, signal });
  }

  async submit(
    value: AgentSubmissionInput,
    context: AgentExecutionStamp
  ): Promise<AgentSubmission> {
    const input = parseAgentSubmissionInput(value);
    const execution = parseAgentExecutionStamp(context);
    return parseAgentSubmission(
      await this.operate(
        {
          domain: "session",
          method: "submit",
          payloadVersion: { major: 1, minor: 0 },
          payload: nativeRuntimeJson(input),
        },
        execution
      )
    );
  }

  async status(
    targetRequestId: string,
    context: AgentExecutionStamp
  ): Promise<AgentSubmissionUpdate> {
    const interrupted = this.interruptedSubmissions.get(targetRequestId);
    if (
      interrupted &&
      sameAgentSessionContext(interrupted.context, context) &&
      interrupted.execution.runtimeId === context.runtimeId &&
      interrupted.execution.generation === context.generation
    )
      return interrupted;
    return parseAgentSubmissionUpdate(
      await this.operate(
        {
          domain: "session",
          method: "submission-status",
          payloadVersion: { major: 1, minor: 0 },
          payload: { targetRequestId },
        },
        context
      )
    );
  }

  async wait(
    targetRequestId: string,
    context: AgentExecutionStamp,
    options?: { readonly signal?: AbortSignal }
  ): Promise<AgentSubmissionUpdate> {
    options?.signal?.throwIfAborted();
    if (this.interruptedSubmissions.has(targetRequestId))
      return this.status(targetRequestId, context);
    return parseAgentSubmissionUpdate(
      await this.operate(
        {
          domain: "session",
          method: "submission-wait",
          payloadVersion: { major: 1, minor: 0 },
          payload: { targetRequestId },
        },
        context,
        options?.signal
      )
    );
  }

  async cancel(targetRequestId: string, context: AgentExecutionStamp): Promise<AgentCancellation> {
    return parseAgentCancellation(
      await this.operate(
        {
          domain: "session",
          method: "cancel",
          payloadVersion: { major: 1, minor: 0 },
          payload: { targetRequestId },
        },
        context
      )
    );
  }
  get state() {
    return this.view.state;
  }
  getActiveToolNames(): string[] {
    return this.hasProjection ? this.view.status.activeTools : [];
  }
  subscribe(listener: (event: AgentSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async prompt(text: string, options: PiSessionPromptOptions): Promise<void> {
    await this.request(
      "session",
      "prompt",
      { text, ...options, signal: undefined },
      options.signal,
      options.inputId
    );
  }

  async steer(text: string, options: PiSessionPromptOptions & { runId: number }) {
    try {
      await this.request(
        "session",
        "prompt",
        {
          text,
          ...options,
          signal: undefined,
          delivery: "steer",
          targetRunId: String(options.runId),
          expandPromptTemplates: false,
        },
        options.signal,
        options.inputId
      );
      return { ok: true };
    } catch (error) {
      if (error instanceof AgentProtocolError && error.code === "RUN_ENDED")
        return { ok: false, reason: "not-streaming" as const };
      return {
        ok: false,
        reason: "error" as const,
        error: error instanceof Error ? error.message : "插话失败",
      };
    }
  }

  async abort(): Promise<void> {
    await this.request("session", "abort");
  }
  async abortCompaction(): Promise<void> {
    await this.request("session", "abort-compaction");
  }
  async clearQueue() {
    const result = runtimeRecord(await this.request("session", "clear-queue"), "排队输入");
    const inputs = runtimeRecord(result.inputs, "排队输入身份");
    const parse = (value: unknown) => {
      if (!Array.isArray(value))
        throw new AgentProtocolError("INVALID_NATIVE_RESULT", "排队输入身份无效", "unknown");
      return value.map(value => {
        const input = runtimeRecord(value, "排队输入");
        return {
          text: typeof input.text === "string" ? input.text : runtimeString(input.text, "输入文本"),
          ...(input.inputId === undefined
            ? {}
            : { inputId: runtimeString(input.inputId, "inputId") }),
        };
      });
    };
    return {
      steering: strings(result.steering),
      followUp: strings(result.followUp),
      inputs: { steering: parse(inputs.steering), followUp: parse(inputs.followUp) },
    };
  }
  async compact() {
    const result = runtimeRecord(await this.request("history", "compact", {}), "压缩结果");
    if (
      result.estimatedTokensAfter !== undefined &&
      typeof result.estimatedTokensAfter !== "number"
    )
      throw new AgentProtocolError("INVALID_NATIVE_RESULT", "压缩估算无效", "unknown");
    return {
      ...(typeof result.estimatedTokensAfter === "number"
        ? { estimatedTokensAfter: result.estimatedTokensAfter }
        : {}),
    };
  }
  async edit(edit: SessionEdit, signal?: AbortSignal): Promise<void> {
    await this.request(
      "history",
      "edit",
      { edit, expectedRevision: this.view.status.revision },
      signal
    );
  }
  async recover(): Promise<void> {
    await this.request("history", "recover");
  }
  async terminalInput(data: string): Promise<void> {
    await this.request("terminal", "input", { data });
  }
  async resizeTerminal(columns: number, rows: number, redraw = false): Promise<void> {
    await this.request("terminal", "resize", { columns, rows, redraw });
  }
  async configure(compactionPercent: unknown): Promise<void> {
    await this.request("context", "settings", { compactionPercent });
  }
  async setActiveTools(names: string[]): Promise<void> {
    await this.request("tools", "set-active", { names });
  }
  async setActiveBridgedTools(bridgedNames: string[], names: string[]): Promise<void> {
    await this.request("tools", "set-active-bridged", { bridgedNames, names });
  }
  async sendCustomMessage(
    input: Parameters<PiSessionControl["sendCustomMessage"]>[0],
    signal: AbortSignal
  ): Promise<void> {
    await this.request("session", "custom-message", input, signal);
  }
  dispose(): Promise<void> {
    if (!this.closing) {
      const done = Promise.withResolvers<void>();
      this.closing = done.promise;
      void this.cleanup().then(done.resolve, error => {
        if (!this.hasExited && this.closing === done.promise) this.closing = undefined;
        done.reject(error);
      });
    }
    return this.closing;
  }

  private async request(
    domain: string,
    method: string,
    payload: unknown = null,
    signal?: AbortSignal,
    inputId?: string
  ): Promise<JsonValue> {
    if ((this.closed && domain !== "terminal") || !this.client)
      throw new AgentProtocolError("SESSION_CLOSED", "会话已关闭", "not-started");
    return this.client.peer.request(
      {
        domain,
        method,
        payloadVersion: { major: 1, minor: 0 },
        payload: nativeRuntimeJson(payload),
      },
      { signal, inputId }
    );
  }

  private async initialize(): Promise<void> {
    const options = this.options;
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "会话已关闭");
    options.signal?.throwIfAborted();
    this.processHandle = options.process();
    this.client = await AgentProcessClient.start({
      process: this.processHandle,
      signal: options.signal,
      bootstrap: {
        type: "agent-runtime-bootstrap",
        identity: { runtimeId: options.id, generation: randomUUID() },
        session: {
          workspaceId: options.workspaceId,
          sessionId: options.initialization.piSessionId ?? options.id,
          epoch: randomUUID(),
        },
        cwd: options.cwd,
        agentDir: options.agentDir,
      },
      onEvent: message => this.receive(message),
      onError: error => options.onError?.(error),
      onExit: exit => {
        console.info("[agent-runtime] session.process.exited", {
          runtimeId: options.id,
          sessionId: this.sessionId,
          pendingSubmissionCount: this.pendingSubmissions.size,
          code: exit.code,
          signal: exit.signal ?? null,
        });
        this.exited = true;
        this.closed = true;
        for (const [id, pending] of this.pendingSubmissions) {
          const update = parseAgentSubmissionUpdate({
            ...pending,
            state: "interrupted",
            terminal: true,
            sequence: pending.sequence + 1,
            failure: new AgentProtocolError(
              "PROCESS_EXITED",
              "原生容器退出，原提交结果无法确认",
              "unknown",
              true
            ).toJSON(),
          });
          this.interruptedSubmissions.set(id, update);
          options.onSubmission?.(update);
        }
        this.pendingSubmissions.clear();
        void this.releaseResources().catch(error => options.onError?.(error));
        options.onExit?.(exit);
      },
    });
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "会话连接期间已关闭");
    const peer = this.client.peer;
    this.registrations.push(
      peer.register(
        { domain: "host.session", method: "operate", payloadVersion: { major: 1, minor: 0 } },
        (value, context) => {
          const input = runtimeRecord(value, "会话控制操作");
          return this.operate(
            {
              ...parseAgentOperation(input),
              ...(input.expectedRevision === undefined
                ? {}
                : { expectedRevision: runtimeString(input.expectedRevision, "expectedRevision") }),
            },
            context.execution,
            context.signal
          );
        }
      )
    );
    this.registrations.push(bindAgentHostServices(peer, options.hostServices));
    this.bindings = new AgentRuntimeBindings(peer, {
      access: options.access,
      onContext: () => {
        this.hasProjection = false;
      },
      resolveWorkspace: (target, previous) =>
        options.resolveWorkspace(target, previous.workspaceId),
    });
    this.tools = new AgentHostTools(peer, {
      authorize: async (input, context) =>
        nativeRuntimeJson(await options.authorize(input, context.signal, context.execution)),
    });
    const tools = this.tools;
    const bindings = options.tools.map(tool => tools.registerTool(tool));
    this.toolBindings = bindings;
    const assemble = options.assemble;
    if (assemble)
      this.registrations.push(
        peer.register(
          { domain: "host.context", method: "assemble", payloadVersion: { major: 1, minor: 0 } },
          async (_value, context) => {
            const startedAt = Date.now();
            console.info("[agent-runtime] session.assemble.start", context.execution);
            try {
              const target = this.bindings?.sessionTarget;
              if (!target || target.sessionId !== context.execution.sessionId)
                throw new AgentProtocolError("SESSION_REPLACED", "目标会话尚未取得装配绑定");
              const prepared = await assemble(target, context);
              const registered: ReturnType<AgentHostTools["registerTool"]>[] = [];
              let committed = false;
              try {
                context.signal.throwIfAborted();
                if (!sameAgentSessionContext(context.execution, peer.sessionContext))
                  throw new AgentProtocolError("SESSION_REPLACED", "目标装配的会话代次已变化");
                for (const tool of prepared.tools) registered.push(tools.registerTool(tool));
                const configuration = parseAgentRuntimeSessionConfiguration({
                  ...prepared.configuration,
                  hostTools: {
                    bindings: registered.map(({ id, definition }) => ({ id, definition })),
                    authorize: true,
                  },
                });
                const previous = this.toolBindings;
                this.toolBindings = registered;
                if (prepared.resource) this.registrations.push(prepared.resource);
                committed = true;
                for (const binding of previous) binding.dispose();
                console.info("[agent-runtime] session.assemble.complete", {
                  ...context.execution,
                  hostToolCount: registered.length,
                  moduleCount: configuration.modules?.length ?? 0,
                  elapsedMs: Date.now() - startedAt,
                });
                return nativeRuntimeJson(configuration);
              } finally {
                if (!committed) {
                  for (const binding of registered) binding.dispose();
                  await prepared.resource?.dispose();
                }
              }
            } catch (error) {
              console.warn("[agent-runtime] session.assemble.failed", {
                ...context.execution,
                canceled: context.signal.aborted,
                elapsedMs: Date.now() - startedAt,
                ...agentFailureFields(error),
              });
              throw error;
            }
          }
        )
      );
    this.registrations.push(
      peer.register(
        { domain: "host.context", method: "system-prompt", payloadVersion: { major: 1, minor: 0 } },
        async (value, context) => {
          const input = runtimeRecord(value, "宿主提示请求");
          return options.systemPrompt(
            input.query === undefined
              ? undefined
              : typeof input.query === "string"
                ? input.query
                : runtimeString(input.query, "查询文本"),
            context
          );
        }
      )
    );
    await peer.request(
      {
        domain: "runtime",
        method: "initialize",
        payloadVersion: { major: 1, minor: 0 },
        payload: nativeRuntimeJson({
          ...options.initialization,
          sessionAssembly: !!options.assemble,
          hostTools: {
            bindings: bindings
              .filter((binding): binding is NonNullable<typeof binding> => !!binding)
              .map(({ id, definition }) => ({ id, definition })),
            authorize: true,
          },
        }),
      },
      { binding: "runtime", signal: options.signal }
    );
    this.initialized = true;
  }

  private receive(message: AgentProtocolMessage): void {
    const payload =
      message.payload && typeof message.payload === "object" && !Array.isArray(message.payload)
        ? message.payload
        : undefined;
    const context = this.client?.peer.sessionContext;
    const current = !!context && sameAgentSessionContext(message.execution, context);
    if (payload?.projection && context) {
      const accepted = this.view.accept(payload.projection, context);
      if (current && accepted && this.client) {
        this.hasProjection = true;
        const status = this.view.status;
        this.options.onCheckpoint?.(
          this,
          { ...this.client.peer.runtimeIdentity, ...context, revision: status.revision },
          status.phase
        );
      }
    }
    if (
      message.type === "stream" &&
      message.domain === "session" &&
      message.method === "preflight"
    ) {
      if (
        current &&
        typeof payload?.inputId === "string" &&
        payload.inputId === message.execution.inputId &&
        (payload.disposition === "accepted" ||
          payload.disposition === "queued" ||
          payload.disposition === "handled")
      )
        this.options.onPromptAccepted?.(payload.inputId);
    } else if (message.domain === "session" && message.method === "submission-update") {
      const update = parseAgentSubmissionUpdate(message.payload);
      const previous = this.pendingSubmissions.get(update.receipt.requestId);
      if (!previous || previous.sequence <= update.sequence) {
        if (update.terminal) this.pendingSubmissions.delete(update.receipt.requestId);
        else this.pendingSubmissions.set(update.receipt.requestId, update);
        this.options.onSubmission?.(update);
      }
    } else if (
      message.domain === "session" &&
      message.method === "event" &&
      payload &&
      isNativeEvent(payload.event)
    ) {
      this.view.acceptEvent(payload.event, message.execution);
      this.options.onEvent?.(payload.event, this, {
        sessionId: runtimeString(payload.sessionId, "原生会话身份"),
        ...(typeof payload.sessionFile === "string" ? { sessionFile: payload.sessionFile } : {}),
        workspaceId: message.execution.workspaceId,
        current,
      });
      if (current) for (const listener of this.listeners) listener(payload.event);
    } else if (message.domain === "terminal" && message.method === "frame")
      this.options.onTerminal?.(message.payload);
    else if (
      message.domain === "ui" &&
      (message.method === "prompt-start" || message.method === "prompt-end")
    )
      this.options.onUiPrompt?.(message.method, message.payload);
    else if (
      message.domain === "runtime" &&
      (message.method === "error" || message.method === "failed")
    )
      this.options.onError?.(
        new AgentProtocolError(
          "RUNTIME_FAILED",
          payload && typeof payload.message === "string" ? payload.message : "原生会话执行失败",
          "unknown"
        )
      );
  }

  private async cleanup(): Promise<void> {
    const startedAt = Date.now();
    const fields = { runtimeId: this.options.id, sessionId: this.sessionId, pid: this.client?.pid };
    console.info("[agent-runtime] session.close.start", {
      ...fields,
      initialized: this.initialized,
      pendingSubmissionCount: this.pendingSubmissions.size,
    });
    const wasClosed = this.closed;
    this.closed = true;
    this.bindings?.retainUntilExit();
    try {
      if (this.client && !wasClosed && this.initialized) {
        const deadline = AbortSignal.timeout(this.options.shutdownGraceMs ?? 10000);
        try {
          await this.client.peer.request(
            {
              domain: "runtime",
              method: "close",
              payloadVersion: { major: 1, minor: 0 },
              payload: null,
            },
            { binding: "runtime", signal: deadline }
          );
        } catch (error) {
          console.warn("[agent-runtime] session.close.failed", {
            ...fields,
            deadlineExceeded: deadline.aborted,
            elapsedMs: Date.now() - startedAt,
            ...agentFailureFields(error),
          });
          if (deadline.aborted)
            throw new AgentProtocolError(
              "SHUTDOWN_FORCED",
              "原生会话未结束清理，容器已强制终止；在途执行结果不确定",
              "unknown",
              true
            );
          throw error;
        }
      }
    } finally {
      try {
        if (this.client) await this.client.dispose();
        else if (this.processHandle) {
          await this.processHandle.terminate();
          this.exited = true;
        }
      } finally {
        if (this.hasExited) await this.releaseResources();
        console.info("[agent-runtime] session.close.finished", {
          ...fields,
          exitConfirmed: this.hasExited,
          elapsedMs: Date.now() - startedAt,
        });
      }
    }
  }

  private releaseResources(): Promise<void> {
    if (!this.hasExited)
      return Promise.reject(
        new AgentProtocolError("PROCESS_STOP_UNCONFIRMED", "容器未退出，不能释放写租约", "unknown")
      );
    this.releasing ??= Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      try {
        this.bindings?.dispose();
      } catch (error) {
        errors.push(error);
      }
      try {
        this.tools?.dispose();
      } catch (error) {
        errors.push(error);
      }
      for (const registration of this.registrations.splice(0)) {
        try {
          await registration.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      this.listeners.clear();
      console.info("[agent-runtime] session.resources.released", {
        runtimeId: this.options.id,
        sessionId: this.sessionId,
        errorCount: errors.length,
      });
      if (errors.length) throw new AggregateError(errors, "容器退出后的会话清理失败");
    });
    return this.releasing;
  }
}
