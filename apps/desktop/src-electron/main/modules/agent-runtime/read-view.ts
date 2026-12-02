import {
  SessionManager,
  parseSessionEntries,
  type AgentSession,
  type AgentSessionEvent,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  AgentProtocolError,
  parseAgentSessionContext,
  sameAgentSessionContext,
} from "@tau/plugins/agent-protocol";
import type { AgentSessionContext } from "@tau/plugins/agent";
import { isThinkingLevel } from "@tau/shared/chat-core";
import type { PiSessionCheckpoint } from "./projection";
import { runtimeRecord, runtimeString } from "./validation";

export type ReadonlyPiSessionManager = Pick<
  SessionManager,
  | "getEntries"
  | "getBranch"
  | "getHeader"
  | "getSessionId"
  | "getSessionFile"
  | "getCwd"
  | "getLeafId"
>;

export function parsePiSessionCheckpoint(value: unknown): PiSessionCheckpoint {
  const input = runtimeRecord(value, "会话投影");
  const history = runtimeRecord(input.history, "会话历史投影");
  const header = runtimeRecord(history.header, "会话 header");
  if (header.type !== "session" || typeof header.version !== "number")
    throw new AgentProtocolError("INVALID_PROJECTION", "会话 header 无效");
  const sessionId = runtimeString(input.sessionId, "sessionId");
  if (header.id !== sessionId)
    throw new AgentProtocolError("INVALID_PROJECTION", "会话 header 身份不一致");
  runtimeString(header.timestamp, "会话 timestamp");
  runtimeString(header.cwd, "会话 cwd");
  if (
    !Array.isArray(history.entries) ||
    typeof history.reset !== "boolean" ||
    typeof history.baseSize !== "number" ||
    !Number.isSafeInteger(history.baseSize) ||
    history.baseSize < 0 ||
    (history.baseId !== null && typeof history.baseId !== "string") ||
    (history.leafId !== null && typeof history.leafId !== "string")
  )
    throw new AgentProtocolError("INVALID_PROJECTION", "会话历史投影无效");
  if (
    typeof input.sequence !== "number" ||
    !Number.isSafeInteger(input.sequence) ||
    input.sequence < 0 ||
    typeof input.isIdle !== "boolean" ||
    typeof input.isStreaming !== "boolean" ||
    typeof input.isCompacting !== "boolean" ||
    !Array.isArray(input.activeTools) ||
    !isThinkingLevel(input.thinkingLevel)
  )
    throw new AgentProtocolError("INVALID_PROJECTION", "会话运行投影无效");
  const phase = input.phase;
  if (
    phase !== "new" &&
    phase !== "opening" &&
    phase !== "transitioning" &&
    phase !== "ready" &&
    phase !== "failed" &&
    phase !== "closed"
  )
    throw new AgentProtocolError("INVALID_PROJECTION", "会话运行阶段无效");
  if (
    input.activePromptRunId !== undefined &&
    (typeof input.activePromptRunId !== "number" ||
      !Number.isSafeInteger(input.activePromptRunId) ||
      input.activePromptRunId < 1)
  )
    throw new AgentProtocolError("INVALID_PROJECTION", "会话运行身份无效");
  const model = input.model === undefined ? undefined : runtimeRecord(input.model, "会话模型");
  const parsed = parseSessionEntries(
    [header, ...history.entries].map(entry => JSON.stringify(entry)).join("\n")
  );
  const parsedHeader = parsed[0];
  if (
    !parsedHeader ||
    parsedHeader.type !== "session" ||
    parsed.length !== history.entries.length + 1
  )
    throw new AgentProtocolError("INVALID_PROJECTION", "会话投影包含无效原生 entry");
  const entries = parsed
    .slice(1)
    .filter((entry): entry is SessionEntry => entry.type !== "session");
  if (entries.length !== history.entries.length)
    throw new AgentProtocolError("INVALID_PROJECTION", "会话投影包含重复 header");
  return {
    sequence: input.sequence,
    context: parseAgentSessionContext(input.context),
    phase,
    sessionId,
    ...(input.sessionFile === undefined
      ? {}
      : { sessionFile: runtimeString(input.sessionFile, "sessionFile") }),
    cwd: runtimeString(input.cwd, "cwd"),
    isIdle: input.isIdle,
    isStreaming: input.isStreaming,
    isCompacting: input.isCompacting,
    ...(typeof input.activePromptRunId === "number"
      ? { activePromptRunId: input.activePromptRunId }
      : {}),
    thinkingLevel: input.thinkingLevel,
    activeTools: input.activeTools.map(name => runtimeString(name, "工具名称")),
    ...(model
      ? {
          model: {
            providerId: runtimeString(model.providerId, "providerId"),
            modelId: runtimeString(model.modelId, "modelId"),
          },
        }
      : {}),
    revision: runtimeString(input.revision, "revision"),
    history: {
      reset: history.reset,
      header: parsedHeader,
      baseSize: history.baseSize,
      baseId: history.baseId,
      entries,
      leafId: history.leafId,
    },
  };
}

/** A non-persisting read model; no append, branch or file-writing methods escape this object. */
export class PiSessionReadView {
  private checkpoint: PiSessionCheckpoint | undefined;
  private entries: SessionEntry[] = [];
  private manager: SessionManager | undefined;
  private streamingMessage: AgentSession["state"]["streamingMessage"];

  readonly sessionManager: ReadonlyPiSessionManager = {
    getEntries: () => structuredClone(this.entries),
    getBranch: fromId =>
      structuredClone(
        this.manager
          ? this.checkpoint?.history.leafId === null && fromId === undefined
            ? []
            : this.manager.getBranch(fromId ?? this.checkpoint?.history.leafId ?? undefined)
          : []
      ),
    getHeader: () => (this.checkpoint ? structuredClone(this.checkpoint.history.header) : null),
    getSessionId: () => this.requireCheckpoint().sessionId,
    getSessionFile: () => this.requireCheckpoint().sessionFile,
    getCwd: () => this.requireCheckpoint().cwd,
    getLeafId: () => this.requireCheckpoint().history.leafId,
  };

  private requireCheckpoint(): PiSessionCheckpoint {
    if (!this.checkpoint) throw new AgentProtocolError("SESSION_STARTING", "会话投影尚未就绪");
    return this.checkpoint;
  }

  get current(): PiSessionCheckpoint {
    return structuredClone(this.requireCheckpoint());
  }

  get status(): Omit<PiSessionCheckpoint, "history"> {
    const { history: _history, ...status } = this.requireCheckpoint();
    return structuredClone(status);
  }

  get state(): Pick<AgentSession["state"], "messages" | "streamingMessage"> {
    return {
      messages: structuredClone(this.manager?.buildSessionContext().messages ?? []),
      streamingMessage: structuredClone(this.streamingMessage),
    };
  }

  accept(value: unknown, context: AgentSessionContext): boolean {
    const next = parsePiSessionCheckpoint(value);
    if (!sameAgentSessionContext(next.context, context)) return false;
    const previous = this.checkpoint;
    const same = previous && sameAgentSessionContext(previous.context, next.context);
    if (same && next.sequence <= previous.sequence) return false;
    if (!same && !next.history.reset)
      throw new AgentProtocolError("PROJECTION_CONFLICT", "新会话投影缺少初始历史");
    if (
      !next.history.reset &&
      (next.history.baseSize > this.entries.length ||
        (next.history.baseSize ? (this.entries[next.history.baseSize - 1]?.id ?? null) : null) !==
          next.history.baseId)
    )
      throw new AgentProtocolError("PROJECTION_CONFLICT", "会话投影基线不一致");
    const historyChanged =
      next.history.reset ||
      next.history.baseSize !== this.entries.length ||
      next.history.entries.length > 0;
    // 边界解析已复制新增记录；流式状态更新复用已接纳的历史。
    const entries = !historyChanged
      ? this.entries
      : next.history.reset
        ? next.history.entries
        : [...this.entries.slice(0, next.history.baseSize), ...next.history.entries];
    if (
      next.history.leafId !== null &&
      !(historyChanged
        ? entries.some(entry => entry.id === next.history.leafId)
        : this.manager?.getEntry(next.history.leafId))
    )
      throw new AgentProtocolError("PROJECTION_CONFLICT", "会话投影缺少叶子记录");
    const manager = historyChanged
      ? SessionManager.inMemory(next.cwd, { id: next.sessionId }, [next.history.header, ...entries])
      : this.manager;
    if (next.history.leafId === null) manager?.resetLeaf();
    else manager?.branch(next.history.leafId);
    this.entries = entries;
    this.manager = manager;
    if (!same) this.streamingMessage = undefined;
    this.checkpoint = next;
    return true;
  }

  acceptEvent(event: AgentSessionEvent, context: AgentSessionContext): void {
    if (!this.checkpoint || !sameAgentSessionContext(this.checkpoint.context, context)) return;
    if (
      (event.type === "message_start" || event.type === "message_update") &&
      event.message.role === "assistant"
    )
      this.streamingMessage = structuredClone(event.message);
    else if (
      (event.type === "message_end" && event.message.role === "assistant") ||
      event.type === "agent_settled"
    )
      this.streamingMessage = undefined;
  }
}
