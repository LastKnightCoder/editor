import type { PreparedAgentExtension } from "./agent";
import { agentJson, AgentProtocolError } from "./agent-protocol";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_EXTENSION_BUNDLE", "扩展包字段必须是对象");
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new AgentProtocolError("INVALID_EXTENSION_BUNDLE", "扩展包身份、版本或路径为空");
  return value;
}

function version(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new AgentProtocolError("INVALID_EXTENSION_BUNDLE", "扩展契约版本无效");
  return value;
}

export function parsePreparedAgentExtension(value: unknown): PreparedAgentExtension {
  const input = record(agentJson(value));
  const runtimeModule = record(input.runtimeModule);
  if (!Array.isArray(input.contracts) || !Array.isArray(input.resources))
    throw new AgentProtocolError("INVALID_EXTENSION_BUNDLE", "扩展包缺少契约或资源数组");
  return {
    providerId: text(input.providerId),
    extensionId: text(input.extensionId),
    revision: text(input.revision),
    configurationRevision: text(input.configurationRevision),
    source: agentJson(input.source),
    runtimeModule: {
      pluginId: text(runtimeModule.pluginId),
      entry: text(runtimeModule.entry),
      revision: text(runtimeModule.revision),
    },
    contracts: input.contracts.map(value => {
      const contract = record(value);
      return {
        id: text(contract.id),
        major: version(contract.major),
        minMinor: version(contract.minMinor),
      };
    }),
    resources: input.resources.map(value => {
      const resource = record(value);
      return {
        id: text(resource.id),
        kind: text(resource.kind),
        path: text(resource.path),
        ...(resource.metadata === undefined ? {} : { metadata: agentJson(resource.metadata) }),
      };
    }),
  };
}
