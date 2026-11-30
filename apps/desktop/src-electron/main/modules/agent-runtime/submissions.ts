import type {
  AgentSession,
  AgentSessionEvent,
  PromptOptions,
} from "@earendil-works/pi-coding-agent";
import type { Disposable } from "@tau/plugins";
import type {
  AgentCancellation,
  AgentExecutionStamp,
  AgentReturnedInput,
  AgentSessionContext,
  AgentSubmission,
  AgentSubmissionInput,
  AgentSubmissionUpdate,
} from "@tau/plugins/agent";
import {
  AgentProtocolError,
  agentProtocolError,
  parseAgentExecutionStamp,
  parseAgentSessionContext,
  sameAgentSessionContext,
} from "@tau/plugins/agent-protocol";
import {
  parseAgentSubmissionInput,
  parseAgentSubmissionUpdate,
} from "@tau/plugins/agent-submissions";

interface Submission {
  startedAt: number;
  update: AgentSubmissionUpdate;
  controller: AbortController;
  session?: AgentSession;
  ownsRun: boolean;
  dispatched: boolean;
  adopted: boolean;
  listeners: Set<() => void>;
}

interface SessionInputs {
  runId?: string;
  failure?: AgentProtocolError;
  unsubscribe(): void;
}

/** Tracks delivery by native input identity; a receipt never waits for model completion. */
export class AgentInputSubmissions implements Disposable {
  private readonly submissions = new Map<string, Submission>();
  private readonly inputs = new Map<string, string>();
  private readonly sessions = new Map<AgentSession, SessionInputs>();
  private closed = false;

  constructor(
    private readonly onUpdate: (update: AgentSubmissionUpdate) => void,
    private readonly onCancel?: (execution: AgentExecutionStamp) => void
  ) {}

  attach(session: AgentSession): Disposable {
    if (this.sessions.has(session)) throw new Error("原生输入监听已安装");
    const state: SessionInputs = {
      unsubscribe: session.subscribe(event => this.observe(session, event)),
    };
    this.sessions.set(session, state);
    return {
      dispose: () => {
        state.unsubscribe();
        this.sessions.delete(session);
        for (const entry of this.submissions.values()) {
          if (entry.session !== session) continue;
          if (!entry.adopted && !entry.update.terminal)
            this.interrupt(entry, "SESSION_REPLACED", "原生会话已替换");
          entry.session = undefined;
        }
      },
    };
  }

  submit(
    session: AgentSession,
    value: AgentSubmissionInput,
    attribution: AgentExecutionStamp,
    dispatch: (options: PromptOptions) => Promise<void>
  ): AgentSubmission {
    if (this.closed || !this.sessions.has(session))
      throw new AgentProtocolError("SESSION_CLOSED", "原生提交入口已关闭");
    const input = parseAgentSubmissionInput(value);
    const execution = parseAgentExecutionStamp(attribution);
    if (execution.inputId !== undefined && execution.inputId !== input.inputId)
      throw new AgentProtocolError("INPUT_ID_CONFLICT", "输入身份与执行上下文不一致");
    if (this.submissions.has(execution.requestId))
      throw new AgentProtocolError("REQUEST_ID_CONFLICT", "提交请求身份已经使用");
    const key = this.inputKey(execution, input.inputId);
    if (this.inputs.has(key))
      throw new AgentProtocolError("INPUT_ID_CONFLICT", "该会话代次中的输入身份已经使用");
    const target = input.targetRunId === undefined ? undefined : Number(input.targetRunId);
    if (
      target !== undefined &&
      (!Number.isSafeInteger(target) || target < 1 || String(target) !== input.targetRunId)
    )
      throw new AgentProtocolError("INVALID_ARGUMENT", "目标运行身份无效");
    const images = input.attachments.map(value => {
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        value.type !== "image" ||
        typeof value.data !== "string" ||
        typeof value.mimeType !== "string" ||
        !value.mimeType.trim()
      )
        throw new AgentProtocolError("INVALID_ARGUMENT", "Pi 输入附件需要原生 image 内容");
      return { type: "image" as const, data: value.data, mimeType: value.mimeType };
    });
    const receipt: AgentSubmission = Object.freeze({
      requestId: execution.requestId,
      inputId: input.inputId,
      disposition: "accepted",
    });
    const entry: Submission = {
      startedAt: Date.now(),
      update: parseAgentSubmissionUpdate({
        execution,
        context: parseAgentSessionContext(execution),
        receipt,
        state: "accepted",
        terminal: false,
        delivered: false,
        sequence: 0,
      }),
      controller: new AbortController(),
      session,
      ownsRun: false,
      dispatched: false,
      adopted: false,
      listeners: new Set(),
    };
    this.submissions.set(execution.requestId, entry);
    this.inputs.set(key, execution.requestId);
    console.info("[agent-runtime] input.accepted", {
      ...execution,
      inputId: input.inputId,
      delivery: input.delivery,
      targetRunId: input.targetRunId ?? null,
      attachmentCount: images.length,
    });
    this.onUpdate(entry.update);
    const generation = session.inputGeneration;
    // Admission survives the receipt RPC. Only explicit cancellation or session lifetime ends it.
    queueMicrotask(() => {
      if (entry.update.terminal) return;
      if (this.closed || generation !== session.inputGeneration) {
        this.interrupt(entry, "INPUT_GENERATION_CHANGED", "接收后原输入代次已结束");
        return;
      }
      entry.dispatched = true;
      this.change(entry, { state: "preflight" });
      void Promise.resolve()
        .then(() =>
          dispatch({
            source: "rpc",
            expandPromptTemplates: true,
            inputId: input.inputId,
            signal: entry.controller.signal,
            ...(images.length ? { images } : {}),
            streamingBehavior: input.delivery === "steer" ? "steer" : "followUp",
            ...(target === undefined ? {} : { queueForRun: target }),
            onCommandDispatch: () => this.change(entry, { state: "command" }),
            onRunDispatch: runId => {
              entry.ownsRun = true;
              const state = this.sessions.get(session);
              if (state) {
                state.runId = String(runId);
                state.failure = undefined;
              }
              this.change(entry, {
                state: "preparing",
                receipt: { ...entry.update.receipt, runId: String(runId) },
              });
            },
            preflightResult: result => {
              if (result === "not-streaming") {
                this.fail(entry, new AgentProtocolError("RUN_ENDED", "目标运行已经结束"));
              } else if (result === "handled") {
                this.change(entry, {
                  state: "handled",
                  terminal: true,
                  receipt: { ...entry.update.receipt, disposition: "handled" },
                });
              } else {
                const runId = session.activePromptRunId;
                this.change(entry, {
                  state: result === "queued" && !entry.update.delivered ? "queued" : "running",
                  receipt: {
                    ...entry.update.receipt,
                    disposition: result === "queued" ? "queued" : "accepted",
                    ...(runId === undefined ? {} : { runId: String(runId) }),
                  },
                });
              }
            },
            onDispatchError: error => this.fail(entry, error),
          })
        )
        .catch(error => this.fail(entry, error));
    });
    return receipt;
  }

  status(requestId: string, context: AgentSessionContext): AgentSubmissionUpdate {
    return this.find(requestId, context).update;
  }

  wait(
    requestId: string,
    context: AgentSessionContext,
    signal?: AbortSignal
  ): Promise<AgentSubmissionUpdate> {
    const entry = this.find(requestId, context);
    signal?.throwIfAborted();
    if (entry.update.terminal) return Promise.resolve(entry.update);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        entry.listeners.delete(changed);
        signal?.removeEventListener("abort", aborted);
      };
      const changed = () => {
        if (entry.update.terminal) {
          cleanup();
          resolve(entry.update);
        }
      };
      const aborted = () => {
        cleanup();
        reject(signal?.reason);
      };
      entry.listeners.add(changed);
      signal?.addEventListener("abort", aborted, { once: true });
    });
  }

  async cancel(
    requestId: string,
    context: AgentSessionContext,
    signal?: AbortSignal
  ): Promise<AgentCancellation> {
    const entry = this.find(requestId, context);
    signal?.throwIfAborted();
    console.info("[agent-runtime] input.cancel.requested", {
      ...entry.update.execution,
      targetRequestId: requestId,
      state: entry.update.state,
      terminal: entry.update.terminal,
    });
    if (entry.update.terminal) return { disposition: "already-settled", target: entry.update };
    const session = entry.session;
    if (!entry.controller.signal.aborted) {
      if (entry.update.state === "queued") {
        if (!session?.removeQueuedInput(entry.update.receipt.inputId))
          throw new AgentProtocolError(
            "CANCEL_TOO_LATE",
            "输入已开始出队，无法单独撤回",
            "unknown"
          );
      } else if (entry.update.delivered && !entry.ownsRun) {
        throw new AgentProtocolError(
          "CANCEL_TOO_LATE",
          "该输入已经进入共享运行，无法单独撤回",
          "unknown"
        );
      }
      if (entry.ownsRun && session?.activePromptRunId !== Number(entry.update.receipt.runId))
        throw new AgentProtocolError(
          "CANCEL_TOO_LATE",
          "原运行已结束，不能取消后续运行",
          "unknown"
        );
      const returnedInputs: AgentReturnedInput[] = [];
      if (entry.ownsRun && session) {
        for (const queued of this.submissions.values()) {
          if (
            queued === entry ||
            queued.update.terminal ||
            queued.session !== session ||
            queued.update.state !== "queued"
          )
            continue;
          if (session.removeQueuedInput(queued.update.receipt.inputId)) {
            returnedInputs.push({
              requestId: queued.update.receipt.requestId,
              inputId: queued.update.receipt.inputId,
            });
            queued.controller.abort(
              new AgentProtocolError(
                "INPUT_RETURNED",
                "所属运行取消，未送达输入已退回",
                "not-started"
              )
            );
            this.change(queued, { state: "returned", terminal: true });
          }
        }
      }
      if (returnedInputs.length) this.change(entry, { returnedInputs });
      this.onCancel?.(entry.update.execution);
      entry.controller.abort(
        new AgentProtocolError(
          "ABORTED",
          "原输入已取消",
          entry.dispatched ? "unknown" : "not-started"
        )
      );
      if (!entry.dispatched || entry.update.state === "queued")
        this.fail(entry, entry.controller.signal.reason);
    }
    const result = await this.wait(requestId, context, signal);
    console.info("[agent-runtime] input.cancel.complete", {
      ...entry.update.execution,
      targetRequestId: requestId,
      state: result.state,
    });
    return { disposition: "canceled", target: result };
  }

  adopt(context: AgentSessionContext, requestId?: string): void {
    const next = parseAgentSessionContext(context);
    for (const [id, entry] of this.submissions) {
      if (id === requestId && !entry.update.terminal) {
        entry.adopted = true;
        this.change(entry, { context: next });
      } else if (!sameAgentSessionContext(entry.update.context, next)) {
        if (!entry.update.terminal)
          this.interrupt(entry, "SESSION_REPLACED", "原提交的会话代次已替换");
        this.submissions.delete(id);
      }
    }
    for (const [key, id] of this.inputs) if (!this.submissions.has(id)) this.inputs.delete(key);
  }

  dispose(): void {
    this.closed = true;
    for (const entry of this.submissions.values())
      if (!entry.update.terminal) this.interrupt(entry, "RUNTIME_CLOSED", "原生运行容器已关闭");
    for (const state of this.sessions.values()) state.unsubscribe();
    this.sessions.clear();
  }

  private observe(session: AgentSession, event: AgentSessionEvent): void {
    const state = this.sessions.get(session);
    if (!state) return;
    if (event.type === "queue_cleared") {
      const removed = new Set(
        [...event.inputs.steering, ...event.inputs.followUp]
          .map(input => input.inputId)
          .filter(id => id !== undefined)
      );
      for (const entry of this.submissions.values()) {
        if (
          entry.session === session &&
          !entry.update.terminal &&
          removed.has(entry.update.receipt.inputId)
        )
          this.change(entry, { state: "returned", terminal: true });
      }
    } else if (event.type === "agent_start") {
      state.runId =
        session.activePromptRunId === undefined ? undefined : String(session.activePromptRunId);
      state.failure = undefined;
    } else if (event.type === "message_start" && event.message.role === "user") {
      const inputId = "inputId" in event.message ? event.message.inputId : undefined;
      for (const entry of this.submissions.values()) {
        if (
          entry.session !== session ||
          entry.update.terminal ||
          entry.update.receipt.inputId !== inputId
        )
          continue;
        this.change(entry, {
          delivered: true,
          state: "running",
          receipt: {
            ...entry.update.receipt,
            ...(state.runId === undefined ? {} : { runId: state.runId }),
          },
        });
      }
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      state.failure =
        event.message.stopReason === "error"
          ? new AgentProtocolError(
              "MODEL_FAILED",
              event.message.errorMessage ?? "原生模型执行失败",
              "unknown",
              true
            )
          : undefined;
    } else if (event.type === "agent_settled") {
      const runId = state.runId;
      state.runId = undefined;
      for (const entry of this.submissions.values()) {
        if (
          entry.session !== session ||
          entry.update.terminal ||
          entry.update.receipt.runId !== runId ||
          runId === undefined
        )
          continue;
        if (entry.controller.signal.aborted) this.fail(entry, entry.controller.signal.reason);
        else if (event.aborted || !entry.update.delivered)
          this.interrupt(entry, "RUN_INTERRUPTED", "原生运行已中断或输入未送达");
        else if (state.failure) this.fail(entry, state.failure);
        else this.change(entry, { state: "completed", terminal: true });
      }
    }
  }

  private find(requestId: string, context: AgentSessionContext): Submission {
    const entry = this.submissions.get(requestId);
    if (!entry) throw new AgentProtocolError("SUBMISSION_NOT_FOUND", "找不到原提交请求");
    if (!sameAgentSessionContext(entry.update.context, context))
      throw new AgentProtocolError("SESSION_REPLACED", "提交请求不属于该会话代次");
    return entry;
  }

  private interrupt(entry: Submission, code: string, message: string): void {
    entry.session?.removeQueuedInput(entry.update.receipt.inputId);
    const failure = new AgentProtocolError(
      code,
      message,
      entry.dispatched ? "unknown" : "not-started"
    );
    entry.controller.abort(failure);
    this.change(entry, { state: "interrupted", terminal: true, failure: failure.toJSON() });
  }

  private fail(entry: Submission, value: unknown): void {
    if (!entry.update.terminal && !entry.update.delivered)
      entry.session?.removeQueuedInput(entry.update.receipt.inputId);
    const failure =
      value instanceof AgentProtocolError ? value : agentProtocolError(value, "unknown");
    this.change(entry, {
      state: entry.controller.signal.aborted ? "canceled" : "failed",
      terminal: true,
      failure: failure.toJSON(),
    });
  }

  private change(entry: Submission, change: Partial<AgentSubmissionUpdate>): void {
    if (entry.update.terminal) return;
    entry.update = parseAgentSubmissionUpdate({
      ...entry.update,
      ...change,
      sequence: entry.update.sequence + 1,
    });
    if (entry.update.terminal) {
      entry.session = undefined;
      const log = entry.update.failure ? console.warn : console.info;
      log("[agent-runtime] input.settled", {
        ...entry.update.execution,
        runId: entry.update.receipt.runId ?? null,
        inputId: entry.update.receipt.inputId,
        state: entry.update.state,
        delivered: entry.update.delivered,
        returnedInputCount: entry.update.returnedInputs?.length ?? 0,
        code: entry.update.failure?.code ?? null,
        elapsedMs: Date.now() - entry.startedAt,
      });
    }
    this.onUpdate(entry.update);
    for (const changed of entry.listeners) changed();
  }

  private inputKey(context: AgentSessionContext, inputId: string): string {
    return JSON.stringify([context.workspaceId, context.sessionId, context.epoch, inputId]);
  }
}
