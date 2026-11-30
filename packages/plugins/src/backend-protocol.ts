import type { JsonValue } from "./json";
import { copyJson } from "./values";
import type { BackendProcessOptions } from "./backend";

export const BACKEND_SESSION_INVALID = "PLUGIN_BACKEND_SESSION_INVALID:";

export const BACKEND_LIMITS = Object.freeze({
  messageBytes: 1024 * 1024,
  concurrent: 16,
  queue: 128,
  startupMs: 10_000,
  requestMs: 30_000,
  cleanupMs: 3_000,
  idleMs: 60_000,
});
export type BackendRequest =
  | { type: "tool-result"; generation: string; id: string; value: JsonValue }
  | { type: "tool-error"; generation: string; id: string; message: string }
  | { type: "call"; generation: string; id: string; method: string; input: JsonValue }
  | { type: "cancel"; generation: string; id: string }
  | { type: "ping"; generation: string }
  | { type: "stop"; generation: string };
export type BackendReply =
  | ({
      type: "tool-call";
      generation: string;
      id: string;
      toolId: string;
      args: string[];
    } & BackendProcessOptions)
  | { type: "tool-cancel"; generation: string; id: string }
  | { type: "ready" | "pong" | "stopped"; generation: string }
  | { type: "result"; generation: string; id: string; value: JsonValue }
  | { type: "error"; generation: string; id?: string; message: string }
  | { type: "event"; generation: string; event: string; value: JsonValue };

export function assertBackendName(value: unknown): asserts value is string {
  if (typeof value !== "string" || !/^[a-zA-Z][\w.-]{0,127}$/.test(value))
    throw new Error("后台方法或事件名称无效");
}

export function parseBackendProcessOptions(value: {
  timeoutMs?: unknown;
  env?: unknown;
}): BackendProcessOptions {
  const result: BackendProcessOptions = {};
  if (value.timeoutMs !== undefined) {
    if (
      !Number.isSafeInteger(value.timeoutMs) ||
      (value.timeoutMs as number) < 0 ||
      (value.timeoutMs as number) > 0x7fffffff
    )
      throw new Error("外部工具执行期限无效");
    result.timeoutMs = value.timeoutMs as number;
  }
  if (value.env !== undefined) {
    if (!value.env || typeof value.env !== "object" || Array.isArray(value.env))
      throw new Error("外部工具环境变量无效");
    const env: Record<string, string> = {};
    for (const [name, entry] of Object.entries(value.env)) {
      if (!name || /[=\0]/.test(name) || typeof entry !== "string" || entry.includes("\0"))
        throw new Error("外部工具环境变量无效");
      Object.defineProperty(env, name, {
        value: entry,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    result.env = env;
  }
  return result;
}

export function backendJson(value: unknown): JsonValue {
  const result = copyJson(value);
  const visit = (value: JsonValue): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key))
        throw new Error("后台数据包含保留字段");
      visit(item);
    }
  };
  visit(result);
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > BACKEND_LIMITS.messageBytes)
    throw new Error("后台消息超过大小限制");
  return result;
}
