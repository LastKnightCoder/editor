import { AgentProtocolError } from "@tau/plugins/agent-protocol";

export function runtimeRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_ARGUMENT", `${label} 必须是对象`);
  return Object.fromEntries(Object.entries(value));
}

export function runtimeString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new AgentProtocolError("INVALID_ARGUMENT", `${label} 必须是非空字符串`);
  return value;
}
