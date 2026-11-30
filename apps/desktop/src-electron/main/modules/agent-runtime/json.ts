import { agentJson } from "@tau/plugins/agent-protocol";
import type { JsonValue } from "@tau/plugins";

/** Match native Pi's JSON boundary, including omission of optional undefined properties. */
export function nativeRuntimeJson(value: unknown): JsonValue {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? null : agentJson(JSON.parse(serialized));
}
