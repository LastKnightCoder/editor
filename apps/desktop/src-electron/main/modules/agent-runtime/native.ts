import {
  AgentSessionRuntime,
  InteractiveMode,
  createAgentSessionFromServices,
  createAgentSessionServices,
  type AgentSession,
  type AgentSessionEvent,
  type AgentSessionServices,
  type CreateAgentSessionFromServicesOptions,
  type CreateAgentSessionRuntimeFactory,
  type CreateAgentSessionRuntimeResult,
  type CreateAgentSessionServicesOptions,
  type InteractiveModeOptions,
  type SessionManager,
  type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import type { Disposable } from "@tau/plugins";
import type { AgentSessionContext } from "@tau/plugins/agent";
import { AgentProtocolError, parseAgentSessionContext } from "@tau/plugins/agent-protocol";
import { AgentRuntimeTerminal } from "./terminal";
import { AgentSessionTransitions } from "./transitions";
import { resolve } from "node:path";

export { AgentRuntimeTerminal } from "./terminal";

export interface NativePiSessionEvent {
  epoch: number;
  sessionId: string;
  sessionFile?: string;
  event: AgentSessionEvent;
  context?: AgentSessionContext;
}

export interface NativePiRuntimeOptions {
  cwd: string;
  agentDir: string;
  sessionManager: SessionManager;
  modelRuntime?: CreateAgentSessionServicesOptions["modelRuntime"];
  settingsManager?: CreateAgentSessionServicesOptions["settingsManager"];
  resourceLoaderOptions?: CreateAgentSessionServicesOptions["resourceLoaderOptions"];
  model?: CreateAgentSessionFromServicesOptions["model"];
  thinkingLevel?: CreateAgentSessionFromServicesOptions["thinkingLevel"];
  customTools?: CreateAgentSessionFromServicesOptions["customTools"];
  configureSession?(session: AgentSession): Disposable | void | Promise<Disposable | void>;
  terminal: AgentRuntimeTerminal;
  presentation?: Omit<InteractiveModeOptions, "terminal">;
  prepareSession?(target: {
    cwd: string;
    agentDir: string;
    sessionManager: SessionManager;
    sessionStartEvent?: SessionStartEvent;
  }): Promise<Disposable | void>;
  onSessionReady?(runtime: AgentSessionRuntime): void | Promise<void>;
  onSessionInvalidating?(session: AgentSession): void;
  onEvent?(message: NativePiSessionEvent, session: AgentSession): void | Promise<void>;
  onError?(error: Error): void;
  getSessionContext?(session: AgentSession): AgentSessionContext;
  createServices?(
    target: Parameters<CreateAgentSessionRuntimeFactory>[0]
  ): Promise<AgentSessionServices>;
  beforeTransition?(session: AgentSession): void | Promise<void>;
  onTransitionError?(error: unknown): void | Promise<void>;
}

class ObservedPiRuntime extends AgentSessionRuntime {
  private disposing: Promise<void> | undefined;
  constructor(
    initial: CreateAgentSessionRuntimeResult,
    factory: CreateAgentSessionRuntimeFactory,
    private readonly transitions: AgentSessionTransitions,
    private readonly observers: {
      ready(runtime: AgentSessionRuntime): Promise<void>;
      invalidating(session: AgentSession): void;
    }
  ) {
    super(
      initial.session,
      initial.services,
      factory,
      initial.diagnostics,
      initial.modelFallbackMessage
    );
  }

  override setRebindSession(handler?: (session: AgentSession) => Promise<void>): void {
    super.setRebindSession(async session => {
      await handler?.(session);
      this.transitions.applied();
      await this.observers.ready(this);
    });
  }

  override newSession(...args: Parameters<AgentSessionRuntime["newSession"]>) {
    return this.transitions.run(() => super.newSession(...args));
  }

  override switchSession(...args: Parameters<AgentSessionRuntime["switchSession"]>) {
    return this.transitions.run(() => super.switchSession(...args));
  }

  override fork(...args: Parameters<AgentSessionRuntime["fork"]>) {
    return this.transitions.run(() => super.fork(...args));
  }

  override importFromJsonl(...args: Parameters<AgentSessionRuntime["importFromJsonl"]>) {
    return this.transitions.run(() => super.importFromJsonl(...args));
  }

  override dispose(): Promise<void> {
    this.disposing ??= this.closeNative();
    return this.disposing;
  }

  private async closeNative(): Promise<void> {
    this.transitions.close();
    await this.transitions.drain();
    await super.dispose();
  }

  override setBeforeSessionInvalidate(handler?: () => void): void {
    super.setBeforeSessionInvalidate(() => {
      try {
        this.observers.invalidating(this.session);
      } finally {
        handler?.();
      }
    });
  }
}

/** 一个容器承载完整原生会话和 TUI，不把同步扩展动作拆成 RPC。 */
export class NativePiRuntime implements Disposable {
  private native: ObservedPiRuntime | undefined;
  private mode: InteractiveMode | undefined;
  private unsubscribe: (() => void) | undefined;
  private lease: Disposable | undefined;
  private sessionResource: Disposable | undefined;
  private closing: Promise<void> | undefined;
  private events: Promise<void> = Promise.resolve();
  private epoch = 0;
  private readonly transitions: AgentSessionTransitions;

  private constructor(private readonly options: NativePiRuntimeOptions) {
    this.transitions = new AgentSessionTransitions(
      () => (this.native ? this.options.beforeTransition?.(this.native.session) : undefined),
      error => this.options.onTransitionError?.(error)
    );
  }

  static async create(options: NativePiRuntimeOptions): Promise<NativePiRuntime> {
    const host = new NativePiRuntime(options);
    try {
      await host.transitions.run(() => host.initialize());
      if (host.transitions.isClosed)
        throw new AgentProtocolError("SESSION_CLOSED", "会话启动期间已关闭");
      return host;
    } catch (error) {
      try {
        await host.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "Pi 会话启动失败且清理未完成");
      }
      throw error;
    }
  }

  get runtime(): AgentSessionRuntime {
    if (!this.native) throw new Error("Pi 原生运行时尚未就绪");
    return this.native;
  }

  get session(): AgentSession {
    return this.runtime.session;
  }

  async flush(): Promise<void> {
    await this.events;
    await this.options.terminal.flush();
  }

  mutate<T>(run: (session: AgentSession) => T): Promise<T> {
    return this.transitions.run(async () => {
      const session = this.session;
      if (!session.isIdle || session.isPreparingInput)
        throw new AgentProtocolError(
          "SESSION_BUSY",
          "会话正在执行，请等待空闲",
          "not-started",
          true
        );
      const result = run(session);
      this.transitions.applied();
      return result;
    });
  }

  dispose(): Promise<void> {
    this.closing ??= this.cleanup();
    return this.closing;
  }

  private async initialize(): Promise<void> {
    const factory: CreateAgentSessionRuntimeFactory = async target => {
      if (this.transitions.isClosed)
        throw new AgentProtocolError("SESSION_CLOSED", "会话运行容器已关闭");
      target = { ...target, cwd: resolve(target.cwd), agentDir: resolve(target.agentDir) };
      const replacing = this.native !== undefined;
      const restoring = target.sessionManager.getEntries().length > 0;
      const model = replacing
        ? restoring
          ? undefined
          : this.native?.session.model
        : this.options.model;
      const thinkingLevel = replacing
        ? restoring
          ? undefined
          : this.native?.session.thinkingLevel
        : this.options.thinkingLevel;
      await this.lease?.dispose();
      this.lease = undefined;
      await this.sessionResource?.dispose();
      this.sessionResource = undefined;
      const lease = (await this.options.prepareSession?.(target)) || undefined;
      let services: AgentSessionServices | undefined;
      let candidate: AgentSession | undefined;
      let resource: Disposable | undefined;
      try {
        services = this.options.createServices
          ? await this.options.createServices(target)
          : await createAgentSessionServices({
              cwd: target.cwd,
              agentDir: target.agentDir,
              modelRuntime: this.options.modelRuntime,
              settingsManager: this.options.settingsManager,
              resourceLoaderOptions: this.options.resourceLoaderOptions,
            });
        if (this.transitions.isClosed)
          throw new AgentProtocolError("SESSION_CLOSED", "会话运行容器已关闭");
        const extensions = services.resourceLoader.getExtensions();
        if (extensions.errors.length)
          throw new AggregateError(
            extensions.errors.map(error => new Error(`${error.path}: ${error.error}`)),
            "Pi 扩展加载失败"
          );
        const created = await createAgentSessionFromServices({
          services,
          sessionManager: target.sessionManager,
          sessionStartEvent: target.sessionStartEvent,
          model,
          thinkingLevel,
          customTools: this.options.customTools,
        });
        candidate = created.session;
        resource = (await this.options.configureSession?.(candidate)) || undefined;
        if (this.transitions.isClosed) {
          throw new AgentProtocolError("SESSION_CLOSED", "会话运行容器已关闭");
        }
        const reload = created.session.reload.bind(created.session);
        created.session.reload = (...args) =>
          this.transitions.run(async () => {
            await reload(...args);
            this.transitions.applied();
            if (this.native?.session === created.session)
              await this.options.onSessionReady?.(this.native);
          });
        const navigateTree = created.session.navigateTree.bind(created.session);
        created.session.navigateTree = (...args) =>
          this.transitions.run(async () => {
            const result = await navigateTree(...args);
            this.transitions.applied();
            if (this.native?.session === created.session)
              await this.options.onSessionReady?.(this.native);
            return result;
          });
        this.unsubscribe?.();
        const epoch = ++this.epoch;
        this.unsubscribe = created.session.subscribe(event => {
          const context = this.options.getSessionContext?.(created.session);
          const message: NativePiSessionEvent = {
            epoch,
            sessionId: created.session.sessionId,
            ...(created.session.sessionFile ? { sessionFile: created.session.sessionFile } : {}),
            event: structuredClone(event),
            ...(context ? { context: parseAgentSessionContext(context) } : {}),
          };
          // Pi 的通知早于同步 append；捕获副本后再分派，避免读取更新中的对象。
          this.events = this.events
            .then(() => this.options.onEvent?.(message, created.session))
            .catch(error => {
              this.report(error);
            });
        });
        this.lease = lease;
        this.sessionResource = resource;
        return { ...created, services, diagnostics: services.diagnostics };
      } catch (error) {
        const failures = [error];
        try {
          await candidate?.dispose();
        } catch (failure) {
          failures.push(failure);
        }
        try {
          await resource?.dispose();
        } catch (failure) {
          failures.push(failure);
        }
        try {
          await services?.modelRuntime.settleCredentialWrites();
        } catch (failure) {
          failures.push(failure);
        }
        try {
          await lease?.dispose();
        } catch (failure) {
          failures.push(failure);
        }
        if (failures.length > 1) throw new AggregateError(failures, "Pi 会话装配失败且清理未完成");
        throw error;
      }
    };
    const initial = await factory({
      cwd: this.options.cwd,
      agentDir: this.options.agentDir,
      sessionManager: this.options.sessionManager,
    });
    this.native = new ObservedPiRuntime(initial, factory, this.transitions, {
      ready: async runtime => {
        await this.options.onSessionReady?.(runtime);
      },
      invalidating: session => this.options.onSessionInvalidating?.(session),
    });
    this.mode = new InteractiveMode(this.native, {
      ...this.options.presentation,
      terminal: this.options.terminal,
    });
    this.options.terminal.setRedrawHandler(() => this.mode?.refreshTerminal());
    await this.mode.init();
    this.transitions.applied();
    await this.options.onSessionReady?.(this.native);
  }

  private async cleanup(): Promise<void> {
    this.transitions.close();
    const errors: unknown[] = [];
    try {
      await this.transitions.drain();
      await this.native?.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      this.mode?.stop();
      await this.flush();
      await this.options.terminal.dispose();
    } catch (error) {
      errors.push(error);
    } finally {
      this.unsubscribe?.();
      this.unsubscribe = undefined;
    }
    try {
      await this.lease?.dispose();
    } catch (error) {
      errors.push(error);
    } finally {
      this.lease = undefined;
    }
    try {
      await this.sessionResource?.dispose();
    } catch (error) {
      errors.push(error);
    } finally {
      this.sessionResource = undefined;
    }
    if (errors.length) throw new AggregateError(errors, "Pi 会话清理未完成");
  }

  private report(error: unknown): void {
    const failure = error instanceof Error ? error : new Error("Pi 事件交付失败");
    if (this.options.onError) this.options.onError(failure);
    else console.error("[agent-runtime]", failure);
  }
}
