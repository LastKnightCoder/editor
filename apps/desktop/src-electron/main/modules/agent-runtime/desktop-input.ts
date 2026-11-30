import type { PiPromptRetry } from "@/types/pi-session";
import type { DesktopDisplayData } from "../pi-session-files";
import type { SessionEdit } from "../pi-session-store";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import { runtimeRecord, runtimeString } from "./validation";

export function runtimeDisplay(value: unknown, modelText: string): DesktopDisplayData | undefined {
  if (value === undefined) return undefined;
  const input = runtimeRecord(value, "输入展示");
  if (
    !Array.isArray(input.content) ||
    input.content.some(
      value => !value || typeof value !== "object" || typeof value.type !== "string"
    )
  )
    throw new AgentProtocolError("INVALID_ARGUMENT", "输入展示内容无效");
  return {
    modelText,
    content: input.content as DesktopDisplayData["content"],
    ...(input.clientId === undefined
      ? {}
      : { clientId: runtimeString(input.clientId, "clientId") }),
  };
}

export function runtimeRetry(value: unknown): PiPromptRetry | undefined {
  if (value === undefined) return undefined;
  const input = runtimeRecord(value, "重试定位");
  return {
    ...(input.entryId === undefined ? {} : { entryId: runtimeString(input.entryId, "entryId") }),
    ...(input.clientId === undefined
      ? {}
      : { clientId: runtimeString(input.clientId, "clientId") }),
  };
}

export function runtimeSessionEdit(value: unknown): SessionEdit {
  const input = runtimeRecord(value, "历史编辑");
  if (input.kind === "rewind" || input.kind === "fork" || input.kind === "switch")
    return { kind: input.kind, entryId: runtimeString(input.entryId, "entryId") };
  if (input.kind === "omit" && Array.isArray(input.entryIds))
    return { kind: "omit", entryIds: input.entryIds.map(id => runtimeString(id, "entryId")) };
  throw new AgentProtocolError("INVALID_ARGUMENT", "历史编辑类型无效");
}
