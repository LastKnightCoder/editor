import type {
  AgentExecutionStamp,
  AgentOperation,
  AgentProtocolVersion,
  AgentRuntimeIdentity,
  AgentSessionContext,
} from "./agent";
import {
  AGENT_PROTOCOL_VERSION,
  AgentProtocolError,
  agentJson,
  agentProtocolError,
  isAgentRuntimeMessage,
  negotiateAgentProtocol,
  parseAgentExecutionStamp,
  parseAgentRuntimeIdentity,
  parseAgentSessionContext,
  sameAgentSessionContext,
  parseAgentProtocolError,
  parseAgentProtocolMessage,
  type AgentExecutionState,
  type AgentProtocolMessage,
} from "./agent-protocol";
import type { Disposable } from "./contract";
import type { JsonValue } from "./json";

export interface AgentMessageTransport {
  postMessage(message: AgentProtocolMessage): void | Promise<void>;
  subscribe(listener: (message: unknown) => void): Disposable;
}

export interface AgentRequestOptions {
  requestId?: string;
  runId?: string;
  parentCallId?: string;
  inputId?: string;
  signal?: AbortSignal;
  session?: AgentSessionContext;
  binding?: "runtime" | "session";
  onProgress?(message: AgentProtocolMessage): void;
}

export interface AgentBoundPeer {
  request(
    operation: AgentOperation,
    options?: Omit<AgentRequestOptions, "session">
  ): Promise<JsonValue>;
  emit(operation: AgentOperation, options?: Omit<AgentRequestOptions, "session">): Promise<void>;
}

export interface AgentMethodRegistration extends Pick<
  AgentOperation,
  "domain" | "method" | "payloadVersion"
> {
  readonly binding?: "runtime" | "session";
  /** 仅用于可重复读取，或由自身操作键保证幂等的处理器。默认保留原结果。 */
  readonly replay?: AgentReplayPolicy | ((payload: JsonValue) => AgentReplayPolicy);
}

export type AgentReplayPolicy = "retain" | "repeatable";

export interface AgentMethodContext {
  readonly execution: AgentExecutionStamp;
  readonly payloadVersion: AgentProtocolVersion;
  readonly signal: AbortSignal;
  report(operation: AgentOperation): Promise<void>;
}

export type AgentMethodHandler = (
  payload: JsonValue,
  context: AgentMethodContext
) => JsonValue | Promise<JsonValue>;

interface PendingCall {
  nextSequence: number;
  onProgress?: AgentRequestOptions["onProgress"];
  binding: "runtime" | "session";
  operation: AgentOperation;
  execution: AgentExecutionStamp;
  resolve(value: JsonValue): void;
  reject(error: Error): void;
  cleanup(): void;
}

interface IncomingCall {
  replay: AgentReplayPolicy;
  binding: "runtime" | "session";
  request: AgentProtocolMessage;
  fingerprint: string;
  controller: AbortController;
  response?: AgentProtocolMessage;
}

interface RegisteredMethod {
  operation: AgentMethodRegistration;
  handler: AgentMethodHandler;
}

function canonical(value: JsonValue): string {
  const parts: string[] = [];
  const stack: ({ value: JsonValue } | { text: string })[] = [{ value }];
  while (stack.length) {
    const item = stack.pop();
    if (!item) break;
    if ("text" in item) {
      parts.push(item.text);
      continue;
    }
    const current = item.value;
    if (Array.isArray(current)) {
      parts.push("[");
      stack.push({ text: "]" });
      for (let index = current.length - 1; index >= 0; index--) {
        stack.push({ value: current[index] });
        if (index) stack.push({ text: "," });
      }
    } else if (current && typeof current === "object") {
      parts.push("{");
      stack.push({ text: "}" });
      const keys = Object.keys(current).sort();
      for (let index = keys.length - 1; index >= 0; index--) {
        const key = keys[index];
        stack.push({ value: current[key] });
        stack.push({ text: `${index ? "," : ""}${JSON.stringify(key)}:` });
      }
    } else parts.push(JSON.stringify(current));
  }
  return parts.join("");
}

function methodKey(operation: Pick<AgentOperation, "domain" | "method">): string {
  return JSON.stringify([operation.domain, operation.method]);
}

function routeKey(operation: Pick<AgentOperation, "domain" | "method" | "payloadVersion">): string {
  return JSON.stringify([operation.domain, operation.method, operation.payloadVersion.major]);
}

function abortError(
  signal: AbortSignal | undefined,
  state: AgentExecutionState
): AgentProtocolError {
  const reason: unknown = signal?.reason;
  const name = reason && typeof reason === "object" && "name" in reason ? reason.name : undefined;
  if (name === "TimeoutError") return new AgentProtocolError("TIMEOUT", "Agent 请求超时", state);
  if (reason !== undefined && name !== "AbortError") return agentProtocolError(reason, state);
  return new AgentProtocolError("ABORTED", "Agent 请求已取消", state);
}

/** 两端均可在处理请求时反向请求；调度和业务互斥由对应会话层管理。 */
export class AgentProtocolPeer implements Disposable {
  private readonly pending = new Map<string, PendingCall>();
  private readonly incoming = new Map<string, IncomingCall>();
  private readonly methods = new Map<string, RegisteredMethod>();
  private readonly contextListeners = new Set<(context: AgentSessionContext) => void>();
  private readonly subscription: Disposable;
  private readonly identity: AgentRuntimeIdentity;
  private context: AgentSessionContext;
  private readonly version: AgentProtocolVersion;
  private closed = false;

  constructor(
    private readonly options: {
      identity: AgentRuntimeIdentity;
      session: AgentSessionContext;
      transport: AgentMessageTransport;
      version?: AgentProtocolVersion;
      onEvent?(message: AgentProtocolMessage): void | Promise<void>;
      onError?(error: AgentProtocolError): void;
    }
  ) {
    this.identity = parseAgentRuntimeIdentity(options.identity);
    this.context = parseAgentSessionContext(options.session);
    this.version = negotiateAgentProtocol(
      options.version ?? AGENT_PROTOCOL_VERSION,
      options.version ?? AGENT_PROTOCOL_VERSION
    );
    this.subscription = options.transport.subscribe(value => this.receive(value));
  }

  register(operation: AgentMethodRegistration, handler: AgentMethodHandler): Disposable {
    this.assertOpen();
    const version = negotiateAgentProtocol(operation.payloadVersion, operation.payloadVersion);
    const key = routeKey(operation);
    if (this.methods.has(key)) throw new AgentProtocolError("METHOD_CONFLICT", "Agent 方法已注册");
    const registered: RegisteredMethod = {
      operation: {
        domain: operation.domain,
        method: operation.method,
        payloadVersion: version,
        binding: operation.binding,
        replay: operation.replay,
      },
      handler,
    };
    this.methods.set(key, registered);
    return {
      dispose: () => {
        if (this.methods.get(key) === registered) this.methods.delete(key);
      },
    };
  }

  get sessionContext(): AgentSessionContext {
    return Object.freeze({ ...this.context });
  }

  get runtimeIdentity(): AgentRuntimeIdentity {
    return Object.freeze({ ...this.identity });
  }

  onSessionChanged(listener: (context: AgentSessionContext) => void): Disposable {
    this.assertOpen();
    this.contextListeners.add(listener);
    return {
      dispose: () => {
        this.contextListeners.delete(listener);
      },
    };
  }

  forSession(session: AgentSessionContext = this.context): AgentBoundPeer {
    const captured = parseAgentSessionContext(session);
    return {
      request: (operation, options) => this.request(operation, { ...options, session: captured }),
      emit: (operation, options) => this.emit(operation, { ...options, session: captured }),
    };
  }

  replaceSession(
    session: AgentSessionContext,
    options: { retainRequestIds?: readonly string[] } = {}
  ): void {
    this.assertOpen();
    const next = parseAgentSessionContext(session);
    if (sameAgentSessionContext(next, this.context)) return;
    const previous = this.context;
    this.context = next;
    const retained = new Set(options.retainRequestIds);
    const failure = new AgentProtocolError("SESSION_REPLACED", "原会话上下文已失效", "unknown");
    for (const [requestId, entry] of this.pending) {
      if (
        entry.binding === "runtime" ||
        retained.has(requestId) ||
        !sameAgentSessionContext(entry.execution, previous)
      )
        continue;
      const pending = this.takePending(requestId);
      if (!pending) continue;
      pending.reject(failure);
      void this.post(
        this.message("cancel", { ...pending.operation, payload: null }, pending.execution)
      ).catch(error => this.reportError(error));
    }
    for (const [requestId, entry] of this.incoming) {
      if (
        !entry.response &&
        entry.binding === "session" &&
        !retained.has(requestId) &&
        sameAgentSessionContext(entry.request.execution, previous)
      )
        entry.controller.abort(failure);
    }
    for (const listener of this.contextListeners) {
      try {
        listener(this.sessionContext);
      } catch (error) {
        this.reportError(error);
      }
    }
  }

  request(operation: AgentOperation, options: AgentRequestOptions = {}): Promise<JsonValue> {
    if (this.closed) return Promise.reject(this.closedError());
    if (options.signal?.aborted) return Promise.reject(abortError(options.signal, "not-started"));
    const session = parseAgentSessionContext(options.session ?? this.context);
    if (options.binding !== "runtime" && !sameAgentSessionContext(session, this.context))
      return Promise.reject(new AgentProtocolError("SESSION_REPLACED", "原会话上下文已失效"));
    const execution = parseAgentExecutionStamp({
      ...this.identity,
      ...session,
      requestId: options.requestId ?? crypto.randomUUID(),
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      ...(options.parentCallId === undefined ? {} : { parentCallId: options.parentCallId }),
      ...(options.inputId === undefined ? {} : { inputId: options.inputId }),
    });
    const message = this.message("request", operation, execution);
    if (this.pending.has(execution.requestId))
      return Promise.reject(new AgentProtocolError("REQUEST_CONFLICT", "Agent 请求正在等待结果"));
    return new Promise((resolve, reject) => {
      const cancel = () => {
        const pending = this.takePending(execution.requestId);
        if (!pending) return;
        pending.reject(abortError(options.signal, "unknown"));
        void this.post(this.message("cancel", { ...operation, payload: null }, execution)).catch(
          error => this.reportError(error)
        );
      };
      this.pending.set(execution.requestId, {
        nextSequence: 0,
        onProgress: options.onProgress,
        binding: options.binding ?? "session",
        operation: message,
        execution,
        resolve,
        reject,
        cleanup: () => options.signal?.removeEventListener("abort", cancel),
      });
      options.signal?.addEventListener("abort", cancel, { once: true });
      if (options.signal?.aborted) {
        cancel();
        return;
      }
      void this.post(message).catch(error => {
        this.takePending(execution.requestId)?.reject(agentProtocolError(error));
      });
    });
  }

  emit(operation: AgentOperation, options: AgentRequestOptions = {}): Promise<void> {
    this.assertOpen();
    options.signal?.throwIfAborted();
    const execution = parseAgentExecutionStamp({
      ...this.identity,
      ...parseAgentSessionContext(options.session ?? this.context),
      requestId: options.requestId ?? crypto.randomUUID(),
      ...(options.runId === undefined ? {} : { runId: options.runId }),
      ...(options.parentCallId === undefined ? {} : { parentCallId: options.parentCallId }),
      ...(options.inputId === undefined ? {} : { inputId: options.inputId }),
    });
    return this.post(this.message("event", operation, execution));
  }

  async dispose(reason?: AgentProtocolError): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(reason ?? this.closedError());
    }
    this.pending.clear();
    for (const entry of this.incoming.values())
      if (!entry.response) entry.controller.abort(reason ?? this.closedError());
    this.incoming.clear();
    this.methods.clear();
    this.contextListeners.clear();
    await this.subscription.dispose();
  }

  private receive(value: unknown): void {
    if (this.closed) return;
    let message: AgentProtocolMessage;
    try {
      message = parseAgentProtocolMessage(value);
      if (!isAgentRuntimeMessage(message, this.identity)) return;
    } catch (error) {
      this.failMalformedReply(value, error);
      this.reportError(error);
      return;
    }
    try {
      negotiateAgentProtocol(this.version, message.version);
    } catch (error) {
      this.takePending(message.execution.requestId)?.reject(agentProtocolError(error));
      if (message.type === "request") void this.replyError(message, agentProtocolError(error));
      this.reportError(error);
      return;
    }
    if (message.type === "request") {
      this.accept(message);
    } else if (message.type === "cancel") {
      const incoming = this.incoming.get(message.execution.requestId);
      if (
        incoming &&
        methodKey(incoming.request) === methodKey(message) &&
        canonical(agentJson(incoming.request.execution)) === canonical(agentJson(message.execution))
      )
        incoming.controller.abort(new AgentProtocolError("ABORTED", "Agent 请求已取消", "unknown"));
    } else if (message.type === "result" || message.type === "error") {
      const pending = this.pending.get(message.execution.requestId);
      if (!pending) return;
      if (
        methodKey(message) !== methodKey(pending.operation) ||
        canonical(agentJson(message.execution)) !== canonical(agentJson(pending.execution))
      ) {
        this.reportError(new AgentProtocolError("RESULT_CONFLICT", "Agent 结果与原请求不匹配"));
        return;
      }
      this.takePending(message.execution.requestId);
      try {
        negotiateAgentProtocol(pending.operation.payloadVersion, message.payloadVersion);
        if (message.type === "result") pending.resolve(message.payload);
        else {
          pending.reject(parseAgentProtocolError(message.payload));
        }
      } catch (error) {
        pending.reject(agentProtocolError(error));
      }
    } else {
      if (message.type === "stream") {
        const pending = this.pending.get(message.execution.requestId);
        if (
          !pending ||
          canonical(agentJson(message.execution)) !== canonical(agentJson(pending.execution))
        )
          return;
        if (message.sequence !== undefined && message.sequence < pending.nextSequence) return;
        if (message.sequence !== pending.nextSequence) {
          const failure = new AgentProtocolError(
            "STREAM_CONFLICT",
            "Agent 请求进度序号不连续",
            "unknown"
          );
          this.takePending(message.execution.requestId)?.reject(failure);
          void this.post(
            this.message("cancel", { ...pending.operation, payload: null }, pending.execution)
          ).catch(error => this.reportError(error));
          return;
        }
        pending.nextSequence++;
        try {
          pending.onProgress?.(message);
        } catch (error) {
          this.reportError(error);
        }
      }
      try {
        void Promise.resolve(this.options.onEvent?.(message)).catch(error =>
          this.reportError(error)
        );
      } catch (error) {
        this.reportError(error);
      }
    }
  }

  private accept(message: AgentProtocolMessage): void {
    const requestId = message.execution.requestId;
    const fingerprint = canonical(
      agentJson({
        domain: message.domain,
        method: message.method,
        payloadVersion: message.payloadVersion,
        execution: message.execution,
        payload: message.payload,
      })
    );
    const existing = this.incoming.get(requestId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        void this.replyError(
          message,
          new AgentProtocolError("REQUEST_CONFLICT", "Agent 请求身份重复", "unknown")
        );
      } else if (existing.response) {
        void this.post(existing.response).catch(error => this.reportError(error));
      }
      return;
    }
    const registered = this.methods.get(routeKey(message));
    let replay: AgentReplayPolicy = "retain";
    try {
      const configured = registered?.operation.replay;
      if (
        (typeof configured === "function" ? configured(message.payload) : configured) ===
        "repeatable"
      )
        replay = "repeatable";
    } catch {
      /* 无效数据由真实处理器返回错误，不能绕过默认去重。 */
    }
    const call: IncomingCall = {
      replay,
      request: message,
      fingerprint,
      binding: registered?.operation.binding ?? "session",
      controller: new AbortController(),
    };
    this.incoming.set(requestId, call);
    void this.execute(message, call, registered).catch(error => this.reportError(error));
  }

  private async execute(
    message: AgentProtocolMessage,
    call: IncomingCall,
    registered: RegisteredMethod | undefined
  ): Promise<void> {
    let response: AgentProtocolMessage;
    let sequence = 0;
    try {
      if (!registered) {
        const known = [...this.methods.values()].some(
          entry => methodKey(entry.operation) === methodKey(message)
        );
        throw new AgentProtocolError(
          known ? "INCOMPATIBLE_PAYLOAD" : "UNKNOWN_METHOD",
          known ? "Agent 方法数据版本不兼容" : "Agent 方法尚未实现"
        );
      }
      if (call.binding === "session" && !sameAgentSessionContext(message.execution, this.context))
        throw new AgentProtocolError("SESSION_REPLACED", "原会话上下文已失效");
      const payloadVersion = negotiateAgentProtocol(
        registered.operation.payloadVersion,
        message.payloadVersion
      );
      const value = await registered.handler(message.payload, {
        execution: message.execution,
        payloadVersion,
        signal: call.controller.signal,
        report: async operation => {
          if (call.response) throw new AgentProtocolError("REQUEST_FINISHED", "Agent 请求已经结束");
          call.controller.signal.throwIfAborted();
          await this.post({
            ...this.message("stream", operation, message.execution),
            sequence: sequence++,
          });
        },
      });
      call.controller.signal.throwIfAborted();
      response = this.message(
        "result",
        { ...message, payloadVersion, payload: value },
        message.execution
      );
    } catch (error) {
      const failure = call.controller.signal.aborted
        ? abortError(call.controller.signal, "unknown")
        : agentProtocolError(error);
      response = this.message(
        "error",
        { ...message, payload: agentJson(failure.toJSON()) },
        message.execution
      );
    }
    call.response = response;
    try {
      if (!this.closed) await this.post(response);
    } finally {
      if (call.replay === "repeatable" && this.incoming.get(message.execution.requestId) === call)
        this.incoming.delete(message.execution.requestId);
    }
  }

  private async replyError(
    message: AgentProtocolMessage,
    error: AgentProtocolError
  ): Promise<void> {
    try {
      await this.post(
        this.message("error", { ...message, payload: agentJson(error.toJSON()) }, message.execution)
      );
    } catch (failure) {
      this.reportError(failure);
    }
  }

  private message(
    type: AgentProtocolMessage["type"],
    operation: AgentOperation,
    execution: AgentExecutionStamp
  ): AgentProtocolMessage {
    return parseAgentProtocolMessage({ ...operation, version: this.version, execution, type });
  }

  private async post(message: AgentProtocolMessage): Promise<void> {
    this.assertOpen();
    await this.options.transport.postMessage(message);
  }

  private takePending(requestId: string): PendingCall | undefined {
    const pending = this.pending.get(requestId);
    if (pending) {
      this.pending.delete(requestId);
      pending.cleanup();
    }
    return pending;
  }

  private reportError(error: unknown): void {
    const failure = agentProtocolError(error);
    if (this.options.onError) this.options.onError(failure);
    else console.error("[agent-protocol]", failure);
  }

  private failMalformedReply(value: unknown, error: unknown): void {
    if (!value || typeof value !== "object") return;
    if (!("type" in value) || (value.type !== "result" && value.type !== "error")) return;
    if (!("execution" in value)) return;
    try {
      const execution = parseAgentExecutionStamp(value.execution);
      const pending = this.pending.get(execution.requestId);
      if (
        execution.runtimeId === this.identity.runtimeId &&
        execution.generation === this.identity.generation &&
        pending &&
        canonical(agentJson(execution)) === canonical(agentJson(pending.execution))
      )
        this.takePending(execution.requestId)?.reject(agentProtocolError(error));
    } catch {
      // 无法关联的消息只通过错误端口报告，不认领其他会话的请求。
    }
  }

  private assertOpen(): void {
    if (this.closed) throw this.closedError();
  }

  private closedError(): AgentProtocolError {
    return new AgentProtocolError("SESSION_CLOSED", "Agent 会话连接已关闭", "unknown");
  }
}
