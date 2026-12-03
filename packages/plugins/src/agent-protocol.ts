import type {
  AgentExecutionStamp,
  AgentOperation,
  AgentProtocolVersion,
  AgentRuntimeIdentity,
  AgentSessionContext,
} from "./agent";
import type { JsonValue } from "./json";

export const AGENT_PROTOCOL_VERSION: AgentProtocolVersion = Object.freeze({ major: 1, minor: 0 });

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null || prototype === Object.prototype) return true;
  return (
    Object.getPrototypeOf(prototype) === null &&
    Object.prototype.hasOwnProperty.call(prototype, "constructor") &&
    typeof prototype.constructor === "function" &&
    Function.prototype.toString.call(prototype.constructor) ===
      Function.prototype.toString.call(Object)
  );
}

export function agentJson(value: unknown): JsonValue {
  let result: JsonValue = null;
  const ancestors = new WeakSet<object>();
  type Frame = { value: unknown; assign(value: JsonValue): void } | { leave: object };
  const frames: Frame[] = [
    {
      value,
      assign: value => {
        result = value;
      },
    },
  ];
  while (frames.length) {
    const frame = frames.pop();
    if (!frame) break;
    if ("leave" in frame) {
      ancestors.delete(frame.leave);
      continue;
    }
    const current = frame.value;
    if (current === null) {
      frame.assign(null);
      continue;
    }
    if (
      typeof current === "string" ||
      typeof current === "boolean" ||
      (typeof current === "number" && Number.isFinite(current))
    ) {
      frame.assign(current);
      continue;
    }
    if (
      !current ||
      typeof current !== "object" ||
      (!Array.isArray(current) && !isPlainObject(current))
    )
      throw new AgentProtocolError("INVALID_JSON", "Agent 数据必须是有限 JSON 值");
    if (ancestors.has(current))
      throw new AgentProtocolError("CYCLIC_JSON", "Agent 数据不能包含循环引用");
    ancestors.add(current);
    frames.push({ leave: current });
    if (Array.isArray(current)) {
      const copy: JsonValue[] = new Array(current.length);
      frame.assign(copy);
      for (let index = current.length - 1; index >= 0; index--)
        frames.push({
          value: current[index],
          assign: value => {
            copy[index] = value;
          },
        });
    } else {
      const copy: Record<string, JsonValue> = {};
      frame.assign(copy);
      const entries = Object.entries(current);
      for (let index = entries.length - 1; index >= 0; index--) {
        const [key, value] = entries[index];
        frames.push({
          value,
          assign: value => {
            Object.defineProperty(copy, key, {
              value,
              enumerable: true,
              writable: true,
              configurable: true,
            });
          },
        });
      }
    }
  }
  return result;
}

export type AgentExecutionState = "not-started" | "running" | "committed" | "unknown";
export type AgentMessageType = "request" | "result" | "error" | "event" | "cancel" | "stream";

export interface AgentProtocolMessage {
  readonly version: AgentProtocolVersion;
  readonly execution: AgentExecutionStamp;
  readonly type: AgentMessageType;
  readonly domain: string;
  readonly method: string;
  readonly payloadVersion: AgentProtocolVersion;
  readonly sequence?: number;
  readonly payload: JsonValue;
}

export interface AgentProtocolErrorData {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly executionState: AgentExecutionState;
  readonly details?: JsonValue;
}

export class AgentProtocolError extends Error implements AgentProtocolErrorData {
  readonly name = "AgentProtocolError";

  constructor(
    readonly code: string,
    message: string,
    readonly executionState: AgentExecutionState = "not-started",
    readonly retryable = false,
    readonly details?: JsonValue
  ) {
    super(message);
  }

  toJSON(): AgentProtocolErrorData {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      executionState: this.executionState,
      ...(this.details === undefined ? {} : { details: agentJson(this.details) }),
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new AgentProtocolError("INVALID_MESSAGE", `${label} 必须是对象`);
  return value;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new AgentProtocolError("INVALID_MESSAGE", `${label} 必须是非空字符串`);
  return value;
}

function optionalText(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : text(value, label);
}

export function parseAgentProtocolVersion(value: unknown): AgentProtocolVersion {
  const input = record(value, "协议版本");
  const { major, minor } = input;
  if (
    typeof major !== "number" ||
    !Number.isSafeInteger(major) ||
    major < 1 ||
    typeof minor !== "number" ||
    !Number.isSafeInteger(minor) ||
    minor < 0
  )
    throw new AgentProtocolError("INVALID_VERSION", "协议版本无效");
  return Object.freeze({ major, minor });
}

export function negotiateAgentProtocol(
  local: AgentProtocolVersion,
  remote: AgentProtocolVersion
): AgentProtocolVersion {
  const left = parseAgentProtocolVersion(local);
  const right = parseAgentProtocolVersion(remote);
  if (left.major !== right.major)
    throw new AgentProtocolError("INCOMPATIBLE_PROTOCOL", "Agent 协议主版本不兼容");
  return Object.freeze({ major: left.major, minor: Math.min(left.minor, right.minor) });
}

export function parseAgentExecutionStamp(value: unknown): AgentExecutionStamp {
  const input = record(value, "执行身份");
  const runId = optionalText(input.runId, "runId");
  const parentCallId = optionalText(input.parentCallId, "parentCallId");
  const inputId = optionalText(input.inputId, "inputId");
  return Object.freeze({
    ...parseAgentRuntimeIdentity(input),
    ...parseAgentSessionContext(input),
    requestId: text(input.requestId, "requestId"),
    ...(runId === undefined ? {} : { runId }),
    ...(parentCallId === undefined ? {} : { parentCallId }),
    ...(inputId === undefined ? {} : { inputId }),
  });
}

export function parseAgentRuntimeIdentity(value: unknown): AgentRuntimeIdentity {
  const input = record(value, "容器身份");
  return Object.freeze({
    runtimeId: text(input.runtimeId, "runtimeId"),
    generation: text(input.generation, "generation"),
  });
}

export function parseAgentSessionContext(value: unknown): AgentSessionContext {
  const input = record(value, "会话上下文");
  return Object.freeze({
    workspaceId: text(input.workspaceId, "workspaceId"),
    sessionId: text(input.sessionId, "sessionId"),
    epoch: text(input.epoch, "epoch"),
  });
}

export function sameAgentSessionContext(
  left: AgentSessionContext,
  right: AgentSessionContext
): boolean {
  return (
    left.workspaceId === right.workspaceId &&
    left.sessionId === right.sessionId &&
    left.epoch === right.epoch
  );
}

export function isAgentRuntimeMessage(
  message: AgentProtocolMessage,
  identity: AgentRuntimeIdentity
): boolean {
  return (
    message.execution.runtimeId === identity.runtimeId &&
    message.execution.generation === identity.generation
  );
}

function messageType(value: unknown): AgentMessageType {
  switch (value) {
    case "request":
    case "result":
    case "error":
    case "event":
    case "cancel":
    case "stream":
      return value;
    default:
      throw new AgentProtocolError("INVALID_MESSAGE", "Agent 消息类型无效");
  }
}

export function parseAgentOperation(value: unknown): AgentOperation {
  const input = record(value, "Agent 操作");
  return {
    domain: text(input.domain, "domain"),
    method: text(input.method, "method"),
    payloadVersion: parseAgentProtocolVersion(input.payloadVersion),
    payload: agentJson(input.payload),
  };
}

export function parseAgentProtocolMessage(value: unknown): AgentProtocolMessage {
  const input = record(value, "Agent 消息");
  const sequence = input.sequence;
  if (
    sequence !== undefined &&
    (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 0)
  )
    throw new AgentProtocolError("INVALID_MESSAGE", "Agent 消息序号无效");
  return {
    version: parseAgentProtocolVersion(input.version),
    execution: parseAgentExecutionStamp(input.execution),
    type: messageType(input.type),
    ...parseAgentOperation(input),
    ...(typeof sequence === "number" ? { sequence } : {}),
  };
}

export function parseAgentProtocolError(value: unknown): AgentProtocolError {
  const input = record(value, "Agent 错误");
  const state = input.executionState;
  if (
    state !== "not-started" &&
    state !== "running" &&
    state !== "committed" &&
    state !== "unknown"
  )
    throw new AgentProtocolError("INVALID_RESULT", "Agent 执行状态无效");
  if (typeof input.retryable !== "boolean")
    throw new AgentProtocolError("INVALID_RESULT", "Agent 重试状态无效");
  return new AgentProtocolError(
    text(input.code, "错误代码"),
    text(input.message, "错误信息"),
    state,
    input.retryable,
    input.details === undefined ? undefined : agentJson(input.details)
  );
}

export function agentProtocolError(
  error: unknown,
  state: AgentExecutionState = "unknown"
): AgentProtocolError {
  if (error instanceof AgentProtocolError) return error;
  if (isRecord(error) && error.name === "AgentProtocolError") {
    try {
      return parseAgentProtocolError(error);
    } catch {
      // 独立打包的 SDK 可以产生同契约错误；畸形错误仍按普通失败处理。
    }
  }
  return new AgentProtocolError(
    "OPERATION_FAILED",
    isRecord(error) && typeof error.message === "string" && error.message.trim()
      ? error.message
      : "Agent 操作失败",
    state
  );
}
