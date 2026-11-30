import type { AgentLocalContract, AgentPluginServiceRef, AgentSessionContext } from "./agent";
import type { AgentHostServices, AgentHostCallOptions } from "./agent-services";
import type { JsonValue } from "./json";
import { agentJson, AgentProtocolError, parseAgentOperation } from "./agent-protocol";

export interface AgentBoundPluginServices {
  call(
    reference: AgentPluginServiceRef,
    payload: JsonValue,
    options?: AgentHostCallOptions
  ): Promise<JsonValue>;
}
export interface AgentPluginServices {
  forSession(context: AgentSessionContext): AgentBoundPluginServices;
}
export const agentPluginServices: AgentLocalContract<AgentPluginServices> = Object.freeze({
  id: "tau.services.plugins",
  major: 1,
  minMinor: 0,
  is(value: unknown): value is AgentPluginServices {
    return (
      !!value &&
      typeof value === "object" &&
      "forSession" in value &&
      typeof value.forSession === "function"
    );
  },
});

export function parseAgentPluginServiceRef(value: unknown): AgentPluginServiceRef {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_SERVICE_REFERENCE", "插件服务引用无效");
  const input = value as Record<string, unknown>;
  if (
    input.kind !== "tau.plugin-service.v1" ||
    typeof input.pluginId !== "string" ||
    !input.pluginId.trim() ||
    typeof input.workspaceId !== "string" ||
    !input.workspaceId.trim() ||
    typeof input.generation !== "string" ||
    !input.generation.trim() ||
    !input.method ||
    typeof input.method !== "object" ||
    Array.isArray(input.method)
  )
    throw new AgentProtocolError("INVALID_SERVICE_REFERENCE", "插件服务引用字段无效");
  const operation = parseAgentOperation({ ...input.method, payload: null });
  return Object.freeze({
    kind: "tau.plugin-service.v1",
    pluginId: input.pluginId,
    workspaceId: input.workspaceId,
    generation: input.generation,
    method: Object.freeze({
      domain: operation.domain,
      method: operation.method,
      payloadVersion: operation.payloadVersion,
    }),
  });
}

export function createAgentPluginServices(host: AgentHostServices): AgentPluginServices {
  return Object.freeze({
    forSession(context: AgentSessionContext): AgentBoundPluginServices {
      const bound = host.forSession(context);
      return Object.freeze({
        call(reference: AgentPluginServiceRef, payload: JsonValue, options?: AgentHostCallOptions) {
          return bound.request(
            {
              domain: "tau.plugins.services",
              method: "call",
              payloadVersion: { major: 1, minor: 0 },
              payload: agentJson({ reference: parseAgentPluginServiceRef(reference), payload }),
            },
            options
          );
        },
      });
    },
  });
}
