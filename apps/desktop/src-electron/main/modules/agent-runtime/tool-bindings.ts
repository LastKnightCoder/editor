import type {
  AgentToolResult,
  ToolCallEvent,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentBoundPeer } from "@tau/plugins/agent-peer";
import { AgentProtocolError, agentJson } from "@tau/plugins/agent-protocol";
import type { JsonValue } from "@tau/plugins";
import { runtimeRecord, runtimeString } from "./validation";
import type { AgentHostToolBinding } from "./host-tools";
import { nativeRuntimeJson } from "./json";

const version = { major: 1, minor: 0 };

export function parseHostToolResult(value: JsonValue): AgentToolResult {
  const input = runtimeRecord(value, "宿主工具结果");
  if (!Array.isArray(input.content))
    throw new AgentProtocolError("INVALID_TOOL_RESULT", "工具结果缺少 content", "unknown");
  const content = input.content.map(value => {
    const block = runtimeRecord(value, "工具结果内容");
    if (block.type === "text" && typeof block.text === "string")
      return { ...block, type: "text" as const, text: block.text };
    if (block.type === "image")
      return {
        ...block,
        type: "image" as const,
        data: runtimeString(block.data, "图片内容"),
        mimeType: runtimeString(block.mimeType, "图片类型"),
      };
    throw new AgentProtocolError("INVALID_TOOL_RESULT", "工具结果内容无效", "unknown");
  });
  return {
    ...input,
    content,
    details: input.details === undefined ? undefined : agentJson(input.details),
  };
}

export function bindRuntimeHostTools(
  bindings: readonly AgentHostToolBinding[],
  getPeer: () => AgentBoundPeer
): ToolDefinition[] {
  return bindings.map(binding => {
    const definition = runtimeRecord(binding.definition, "宿主工具定义");
    return {
      ...definition,
      name: runtimeString(definition.name, "工具名称"),
      label: runtimeString(definition.label, "工具标签"),
      description: typeof definition.description === "string" ? definition.description : "",
      parameters: runtimeRecord(
        definition.parameters,
        "工具参数 schema"
      ) as ToolDefinition["parameters"],
      execute: async (toolCallId, args, signal, onUpdate) =>
        parseHostToolResult(
          await getPeer().request(
            {
              domain: "host.tools",
              method: "execute",
              payloadVersion: version,
              payload: nativeRuntimeJson({ id: binding.id, toolCallId, args }),
            },
            {
              signal,
              onProgress: message => {
                if (
                  message.domain !== "host.tools" ||
                  message.method !== "update" ||
                  message.payloadVersion.major !== version.major
                )
                  throw new AgentProtocolError(
                    "INVALID_TOOL_PROGRESS",
                    "工具进度数据协议无效",
                    "unknown"
                  );
                onUpdate?.(parseHostToolResult(message.payload));
              },
            }
          )
        ),
    };
  });
}

export async function authorizeRuntimeTool(
  peer: AgentBoundPeer,
  event: ToolCallEvent,
  signal?: AbortSignal
) {
  const value = await peer.request(
    {
      domain: "host.tools",
      method: "authorize",
      payloadVersion: version,
      payload: nativeRuntimeJson({
        toolCall: { id: event.toolCallId, name: event.toolName, arguments: event.input },
        args: event.input,
      }),
    },
    { signal }
  );
  if (value === null) return undefined;
  const decision = runtimeRecord(value, "宿主工具审批结果");
  if (decision.block !== undefined && typeof decision.block !== "boolean")
    throw new AgentProtocolError("INVALID_TOOL_DECISION", "工具审批结果无效");
  if (decision.reason !== undefined && typeof decision.reason !== "string")
    throw new AgentProtocolError("INVALID_TOOL_DECISION", "工具审批原因无效");
  if (decision.terminate !== undefined && typeof decision.terminate !== "boolean")
    throw new AgentProtocolError("INVALID_TOOL_DECISION", "工具终止结果无效");
  return { block: decision.block, reason: decision.reason, terminate: decision.terminate };
}
