import type { AgentExecutionStamp } from "@tau/plugins/agent";
import type { PiHostToolSpec } from "../src/types/pi-session";
import type { DatabaseConnection } from "../src/types/database-connection";
import {
  agentJson,
  AgentProtocolError,
  parseAgentExecutionStamp,
} from "@tau/plugins/agent-protocol";

export interface PiSessionAssemblyTarget {
  readonly sessionId: string;
  readonly context: AgentExecutionStamp;
  readonly cwd: string;
  readonly sessionFile?: string;
  readonly parentSession?: string;
  readonly reason?: string;
  readonly conversationKey: string;
  readonly chatScope: string;
  readonly databaseConnection?: DatabaseConnection;
}
export interface PiSessionToolPreparation {
  readonly toolSetId: string;
  readonly specs: readonly PiHostToolSpec[];
  readonly activeToolNames: readonly string[];
  readonly systemPrompt?: string;
}
export interface PiSessionToolInheritance {
  readonly parentSessionId: string;
  readonly parentGeneration: string;
  readonly agentId: string;
  readonly agentTitle?: string;
  readonly configuration: Omit<PiSessionToolPreparation, "toolSetId">;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_ASSEMBLY", "会话装配必须是对象");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new AgentProtocolError("INVALID_ASSEMBLY", "会话装配身份不能为空");
  return value;
}
export function parsePiSessionAssemblyTarget(value: unknown): PiSessionAssemblyTarget {
  const input = record(agentJson(value));
  if (typeof input.cwd !== "string")
    throw new AgentProtocolError("INVALID_ASSEMBLY", "目标工作目录无效");
  const connection =
    input.databaseConnection === undefined ? undefined : record(input.databaseConnection);
  return {
    sessionId: text(input.sessionId),
    context: parseAgentExecutionStamp(input.context),
    cwd: input.cwd,
    ...(connection
      ? {
          databaseConnection: {
            databaseName: text(connection.databaseName),
            connectionId: text(connection.connectionId),
          },
        }
      : {}),
    conversationKey: text(input.conversationKey),
    chatScope: text(input.chatScope),
    ...(input.sessionFile === undefined ? {} : { sessionFile: text(input.sessionFile) }),
    ...(input.parentSession === undefined ? {} : { parentSession: text(input.parentSession) }),
    ...(input.reason === undefined ? {} : { reason: text(input.reason) }),
  };
}
export function parsePiSessionToolPreparation(value: unknown): PiSessionToolPreparation {
  const input = record(agentJson(value));
  if (
    !Array.isArray(input.specs) ||
    !Array.isArray(input.activeToolNames) ||
    (input.systemPrompt !== undefined && typeof input.systemPrompt !== "string")
  )
    throw new AgentProtocolError("INVALID_ASSEMBLY", "工具集合装配无效");
  const specs = input.specs.map(value => {
    const spec = record(value);
    if (
      typeof spec.description !== "string" ||
      (spec.risk !== undefined &&
        spec.risk !== "read" &&
        spec.risk !== "write" &&
        spec.risk !== "execute")
    )
      throw new AgentProtocolError("INVALID_ASSEMBLY", "目标工具描述或风险类型无效");
    return {
      name: text(spec.name),
      description: spec.description,
      parameters: record(spec.parameters),
      ...(spec.source === undefined ? {} : { source: text(spec.source) }),
      ...(spec.executionIdentity === undefined
        ? {}
        : { executionIdentity: text(spec.executionIdentity) }),
      ...(spec.risk === undefined ? {} : { risk: spec.risk }),
    } as PiHostToolSpec;
  });
  return {
    toolSetId: text(input.toolSetId),
    specs,
    activeToolNames: input.activeToolNames.map(text),
    ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt as string }),
  };
}

export function parsePiSessionToolInheritance(value: unknown): PiSessionToolInheritance {
  const input = record(agentJson(value));
  if (input.agentTitle !== undefined && typeof input.agentTitle !== "string")
    throw new AgentProtocolError("INVALID_ASSEMBLY", "子 Agent 标题无效");
  const configuration = parsePiSessionToolPreparation({
    ...record(input.configuration),
    toolSetId: "inherited",
  });
  return {
    parentSessionId: text(input.parentSessionId),
    parentGeneration: text(input.parentGeneration),
    agentId: text(input.agentId),
    ...(input.agentTitle === undefined ? {} : { agentTitle: input.agentTitle as string }),
    configuration: {
      specs: configuration.specs,
      activeToolNames: configuration.activeToolNames,
      ...(configuration.systemPrompt === undefined
        ? {}
        : { systemPrompt: configuration.systemPrompt }),
    },
  };
}
