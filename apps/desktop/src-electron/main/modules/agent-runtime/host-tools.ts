import { randomUUID } from "node:crypto";
import type { AgentMethodContext, AgentProtocolPeer } from "@tau/plugins/agent-peer";
import { AgentProtocolError, agentJson } from "@tau/plugins/agent-protocol";
import type { Disposable, JsonValue } from "@tau/plugins";
import { runtimeRecord, runtimeString } from "./validation";
import { withPiHostExecution, type PiHostToolDefinition } from "../pi-host-tool";
import { nativeRuntimeJson } from "./json";

export interface AgentHostToolBinding {
  readonly id: string;
  readonly definition: JsonValue;
}

export interface AgentHostToolInvocation {
  readonly toolCallId: string;
  readonly args: JsonValue;
}

export interface AgentHostToolAuthorization {
  readonly toolCall: { readonly id: string; readonly name: string; readonly arguments: JsonValue };
  readonly args: JsonValue;
}

export function parseAgentHostToolBindings(value: unknown): AgentHostToolBinding[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new AgentProtocolError("INVALID_ARGUMENT", "宿主工具必须是数组");
  const names = new Set<string>();
  return value.map(value => {
    const binding = runtimeRecord(value, "宿主工具绑定");
    const definition = runtimeRecord(binding.definition, "宿主工具定义");
    const name = runtimeString(definition.name, "工具名称");
    runtimeString(definition.label, "工具标签");
    if (typeof definition.description !== "string")
      throw new AgentProtocolError("INVALID_ARGUMENT", "工具描述必须是文本");
    runtimeRecord(definition.parameters, "工具参数 schema");
    if (names.has(name)) throw new AgentProtocolError("DUPLICATE_TOOL", "宿主工具名称重复");
    names.add(name);
    return { id: runtimeString(binding.id, "工具绑定身份"), definition: agentJson(definition) };
  });
}

/** Each registration owns its executor; an in-flight call retains that executor across replacement. */
export class AgentHostTools implements Disposable {
  private readonly tools = new Map<
    string,
    {
      execute(input: AgentHostToolInvocation, context: AgentMethodContext): Promise<JsonValue>;
    }
  >();
  private readonly handlers: Disposable[];
  private closed = false;

  constructor(
    peer: AgentProtocolPeer,
    options: {
      authorize?(
        input: AgentHostToolAuthorization,
        context: AgentMethodContext
      ): Promise<JsonValue>;
    } = {}
  ) {
    const version = { major: 1, minor: 0 };
    this.handlers = [
      peer.register(
        { domain: "host.tools", method: "execute", payloadVersion: version },
        async (value, context) => {
          const input = runtimeRecord(value, "宿主工具调用");
          const tool = this.tools.get(runtimeString(input.id, "工具绑定身份"));
          if (!tool) throw new AgentProtocolError("TOOL_REPLACED", "原宿主工具绑定已失效");
          const invocation = {
            toolCallId: runtimeString(input.toolCallId, "toolCallId"),
            args: agentJson(input.args),
          };
          context.signal.throwIfAborted();
          return tool.execute(invocation, context);
        }
      ),
      peer.register(
        { domain: "host.tools", method: "authorize", payloadVersion: version },
        async (value, context) => {
          if (!options.authorize)
            throw new AgentProtocolError("AUTHORIZATION_UNAVAILABLE", "宿主工具审批尚未接入");
          const input = runtimeRecord(value, "宿主工具审批");
          const toolCall = runtimeRecord(input.toolCall, "工具调用");
          return options.authorize(
            {
              toolCall: {
                id: runtimeString(toolCall.id, "toolCallId"),
                name: runtimeString(toolCall.name, "工具名称"),
                arguments: agentJson(toolCall.arguments),
              },
              args: agentJson(input.args),
            },
            context
          );
        }
      ),
    ];
  }

  register(
    definition: JsonValue,
    execute: (input: AgentHostToolInvocation, context: AgentMethodContext) => Promise<JsonValue>
  ): AgentHostToolBinding & Disposable {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "宿主工具注册表已关闭");
    const id = randomUUID();
    const [binding] = parseAgentHostToolBindings([{ id, definition }]);
    if (!binding) throw new Error("工具定义未解析");
    this.tools.set(id, { execute });
    return {
      ...binding,
      dispose: () => {
        this.tools.delete(id);
      },
    };
  }

  registerTool(tool: PiHostToolDefinition): AgentHostToolBinding & Disposable {
    const { execute: _execute, ...definition } = tool;
    if (Object.values(definition).some(value => typeof value === "function"))
      throw new AgentProtocolError(
        "TOOL_REQUIRES_RUNTIME_MODULE",
        "原生工具回调需要在会话运行模块中注册"
      );
    const execute = tool.execute.bind(tool);
    return this.register(nativeRuntimeJson(definition), async (input, context) => {
      let progress = Promise.resolve();
      const update: NonNullable<Parameters<PiHostToolDefinition["execute"]>[3]> = partial => {
        const payload = nativeRuntimeJson(partial);
        progress = progress.then(() =>
          context.report({
            domain: "host.tools",
            method: "update",
            payloadVersion: { major: 1, minor: 0 },
            payload,
          })
        );
        void progress.catch(() => {});
      };
      try {
        const result = await withPiHostExecution(context.execution, () =>
          execute(input.toolCallId, input.args, context.signal, update)
        );
        await progress;
        context.signal.throwIfAborted();
        return nativeRuntimeJson(result);
      } catch (error) {
        await progress.catch(() => {});
        throw error;
      }
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.tools.clear();
    for (const handler of this.handlers) void handler.dispose();
  }
}
