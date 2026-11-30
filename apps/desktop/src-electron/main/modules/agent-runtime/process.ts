import type { AgentRuntimeIdentity, AgentSessionContext } from "@tau/plugins/agent";
import { AgentProtocolPeer, type AgentMessageTransport } from "@tau/plugins/agent-peer";
import {
  AGENT_PROTOCOL_VERSION,
  AgentProtocolError,
  agentProtocolError,
  agentJson,
  parseAgentRuntimeIdentity,
  parseAgentSessionContext,
  type AgentProtocolMessage,
} from "@tau/plugins/agent-protocol";
import type { Disposable, JsonValue } from "@tau/plugins";
import { resolve } from "node:path";
import { agentFailureFields } from "./log-fields";

export interface AgentProcessExit {
  code: number | null;
  signal?: string | null;
  error?: Error;
}

export interface AgentRuntimeProcess {
  readonly pid: number | undefined;
  send(message: JsonValue): Promise<void>;
  subscribe(listener: (message: unknown) => void): Disposable;
  onExit(listener: (exit: AgentProcessExit) => void): Disposable;
  onError(listener: (error: Error) => void): Disposable;
  terminate(): Promise<void>;
}

export interface AgentRuntimeBootstrap {
  type: "agent-runtime-bootstrap";
  identity: AgentRuntimeIdentity;
  session: AgentSessionContext;
  cwd: string;
  agentDir: string;
}

export function parseAgentRuntimeBootstrap(value: unknown): AgentRuntimeBootstrap {
  if (
    !value ||
    typeof value !== "object" ||
    !("type" in value) ||
    value.type !== "agent-runtime-bootstrap"
  )
    throw new AgentProtocolError("INVALID_BOOTSTRAP", "Agent 容器启动消息无效");
  if (
    !("identity" in value) ||
    !("session" in value) ||
    !("cwd" in value) ||
    !("agentDir" in value)
  )
    throw new AgentProtocolError("INVALID_BOOTSTRAP", "Agent 容器启动信息不完整");
  if (
    typeof value.cwd !== "string" ||
    !value.cwd.trim() ||
    typeof value.agentDir !== "string" ||
    !value.agentDir.trim()
  )
    throw new AgentProtocolError("INVALID_BOOTSTRAP", "Agent 容器目录无效");
  return {
    type: "agent-runtime-bootstrap",
    identity: parseAgentRuntimeIdentity(value.identity),
    session: parseAgentSessionContext(value.session),
    cwd: resolve(value.cwd),
    agentDir: resolve(value.agentDir),
  };
}

export function agentProcessTransport(process: AgentRuntimeProcess): AgentMessageTransport {
  return {
    postMessage: message => process.send(agentJson(message)),
    subscribe: listener => process.subscribe(listener),
  };
}

export interface AgentProcessClientOptions {
  process: AgentRuntimeProcess;
  bootstrap: AgentRuntimeBootstrap;
  signal?: AbortSignal;
  onEvent?(message: AgentProtocolMessage): void | Promise<void>;
  onError?(error: Error): void;
  onExit?(exit: AgentProcessExit): void;
}

/** 仅负责容器连接；正常会话释放先完成 runtime.close，再释放该连接。 */
export class AgentProcessClient implements Disposable {
  private readonly subscriptions: Disposable[] = [];
  private readonly ready = Promise.withResolvers<void>();
  private readonly bootstrapped = Promise.withResolvers<void>();
  private connection: AgentProtocolPeer | undefined;
  private closed = false;
  private connected = false;
  private closing: Promise<void> | undefined;
  private failure: Error | undefined;
  private processId: number | undefined;
  private exitObserved = false;
  private detaching: Promise<void> | undefined;

  private constructor(private readonly options: AgentProcessClientOptions) {
    // 任一步都可能先失败；调用者仍通过 start 返回的 Promise 收到原始错误。
    void this.ready.promise.catch(() => {});
    void this.bootstrapped.promise.catch(() => {});
  }

  static async start(options: AgentProcessClientOptions): Promise<AgentProcessClient> {
    const client = new AgentProcessClient(options);
    try {
      await client.connect();
      return client;
    } catch (error) {
      try {
        await client.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], "容器连接失败且未完成清理");
      }
      throw error;
    }
  }

  get peer(): AgentProtocolPeer {
    if (this.closed)
      throw this.failure ?? new AgentProtocolError("SESSION_CLOSED", "Agent 容器已关闭", "unknown");
    if (!this.connection) throw new AgentProtocolError("SESSION_STARTING", "Agent 容器尚未连接");
    return this.connection;
  }

  get pid(): number | undefined {
    return this.processId ?? this.options.process.pid;
  }

  get hasExited(): boolean {
    return this.exitObserved;
  }

  dispose(): Promise<void> {
    if (!this.closing) {
      const done = Promise.withResolvers<void>();
      this.closing = done.promise;
      void this.cleanup().then(done.resolve, error => {
        if (!this.exitObserved && this.closing === done.promise) this.closing = undefined;
        done.reject(error);
      });
    }
    return this.closing;
  }

  private async connect(): Promise<void> {
    const startedAt = Date.now();
    const fields = { ...this.options.bootstrap.identity, ...this.options.bootstrap.session };
    console.info("[agent-runtime] process.connect.start", { ...fields, pid: this.pid });
    const exit = this.options.process.onExit(details => {
      this.exitObserved = true;
      const log = this.closing || details.code === 0 ? console.info : console.warn;
      log("[agent-runtime] process.exit", {
        ...fields,
        pid: this.pid,
        code: details.code,
        signal: details.signal ?? null,
        connected: this.connected,
        closing: !!this.closing,
        elapsedMs: Date.now() - startedAt,
      });
      const failure =
        details.error ??
        new AgentProtocolError("PROCESS_EXITED", "Agent 容器已退出", "unknown", false, {
          code: details.code,
          signal: details.signal ?? null,
        });
      this.fail(failure);
      try {
        this.options.onExit?.(details);
      } finally {
        void this.detach().catch(error => this.options.onError?.(error));
      }
    });
    this.subscriptions.push(exit);
    this.subscriptions.push(
      this.options.process.onError(error => {
        console.warn("[agent-runtime] process.error", {
          ...fields,
          pid: this.pid,
          ...agentFailureFields(error),
        });
        this.fail(error);
        try {
          this.options.onError?.(error);
        } finally {
          void this.dispose().catch(failure => this.options.onError?.(failure));
        }
      })
    );
    const waiting = this.options.process.subscribe(message => {
      if (
        message &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "agent-runtime-ready"
      )
        this.ready.resolve();
    });
    this.subscriptions.push(waiting);
    const abort = () => {
      console.info("[agent-runtime] process.connect.canceled", { ...fields, pid: this.pid });
      this.fail(new AgentProtocolError("ABORTED", "Agent 容器启动已取消", "unknown"));
      void this.dispose().catch(failure => this.options.onError?.(failure));
    };
    this.options.signal?.addEventListener("abort", abort, { once: true });
    this.subscriptions.push({
      dispose: () => this.options.signal?.removeEventListener("abort", abort),
    });
    if (this.options.signal?.aborted) abort();
    await this.ready.promise;
    console.info("[agent-runtime] process.ready", {
      ...fields,
      pid: this.pid,
      elapsedMs: Date.now() - startedAt,
    });
    if (this.closed) throw this.failure;
    await waiting.dispose();
    const bootstrap = parseAgentRuntimeBootstrap(this.options.bootstrap);
    this.connection = new AgentProtocolPeer({
      identity: bootstrap.identity,
      session: bootstrap.session,
      transport: agentProcessTransport(this.options.process),
      version: AGENT_PROTOCOL_VERSION,
      onEvent: message => {
        if (message.domain === "runtime" && message.method === "bootstrapped") {
          this.connected = true;
          this.bootstrapped.resolve();
        }
        return this.options.onEvent?.(message);
      },
      onError: error => {
        if (!this.connected) this.fail(error);
        this.options.onError?.(error);
      },
    });
    await this.options.process.send(agentJson(bootstrap));
    await this.bootstrapped.promise;
    this.processId = this.options.process.pid;
    console.info("[agent-runtime] process.connected", {
      ...fields,
      pid: this.pid,
      elapsedMs: Date.now() - startedAt,
    });
    this.options.signal?.removeEventListener("abort", abort);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    if (
      !(error instanceof AgentProtocolError && error.code === "SESSION_CLOSED") &&
      !this.exitObserved
    )
      console.warn("[agent-runtime] process.connection.failed", {
        ...this.options.bootstrap.identity,
        ...this.options.bootstrap.session,
        pid: this.pid,
        connected: this.connected,
        ...agentFailureFields(error),
      });
    this.failure = error;
    this.closed = true;
    this.ready.reject(error);
    this.bootstrapped.reject(error);
    void this.connection
      ?.dispose(agentProtocolError(error))
      .catch(failure => this.options.onError?.(failure));
  }

  private async cleanup(): Promise<void> {
    const startedAt = Date.now();
    const fields = {
      ...this.options.bootstrap.identity,
      ...this.options.bootstrap.session,
      pid: this.pid,
    };
    console.info("[agent-runtime] process.terminate.start", fields);
    this.fail(new AgentProtocolError("SESSION_CLOSED", "Agent 容器连接已关闭", "unknown"));
    const errors: unknown[] = [];
    try {
      await this.connection?.dispose();
    } catch (error) {
      errors.push(error);
    }
    try {
      await this.options.process.terminate();
      this.exitObserved = true;
    } catch (error) {
      errors.push(error);
    }
    if (!this.exitObserved) {
      console.warn("[agent-runtime] process.terminate.unconfirmed", {
        ...fields,
        errorCount: errors.length,
        elapsedMs: Date.now() - startedAt,
      });
      throw new AgentProtocolError(
        "PROCESS_STOP_UNCONFIRMED",
        "容器未确认退出，仍保留退出观察和写租约",
        "unknown",
        true,
        { causes: errors.map(error => (error instanceof Error ? error.message : String(error))) }
      );
    }
    try {
      await this.detach();
    } catch (error) {
      errors.push(error);
    }
    console.info("[agent-runtime] process.terminate.complete", {
      ...fields,
      errorCount: errors.length,
      elapsedMs: Date.now() - startedAt,
    });
    if (errors.length) throw new AggregateError(errors, "容器退出后的连接清理失败");
  }

  private detach(): Promise<void> {
    this.detaching ??= Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      for (const subscription of this.subscriptions.splice(0).reverse()) {
        try {
          await subscription.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "容器观察者清理失败");
    });
    return this.detaching;
  }
}
