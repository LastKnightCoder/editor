import type { AgentPluginServiceDefinition, AgentPluginServiceRef } from "./agent";
import type { AgentMethodContext } from "./agent-peer";
import type { Disposable, JsonValue } from "./contract";
import { parseAgentPluginServiceRef } from "./agent-plugin-services";
import {
  AgentProtocolError,
  agentJson,
  agentProtocolError,
  parseAgentOperation,
  type AgentExecutionState,
} from "./agent-protocol";

interface Entry {
  reference: AgentPluginServiceRef;
  execute: AgentPluginServiceDefinition["execute"];
  signal: AbortSignal;
  close(): void;
}

/** 回调留在原插件运行环境；引用固定注册代次，不按名称接管旧调用。 */
export class AgentPluginServiceDirectory implements Disposable {
  private readonly entries = new Map<string, Entry>();
  private closed = false;

  constructor(private readonly workspace: { workspaceId: string }) {}

  expose(
    owner: { pluginId: string; workspaceId: string; signal: AbortSignal },
    input: AgentPluginServiceRef,
    definition: AgentPluginServiceDefinition
  ): Disposable {
    if (this.closed) throw new AgentProtocolError("SERVICE_UNAVAILABLE", "插件服务目录已关闭");
    owner.signal.throwIfAborted();
    const reference = parseAgentPluginServiceRef(input);
    const operation = parseAgentOperation({ ...definition, payload: null });
    if (
      typeof definition.execute !== "function" ||
      reference.method.domain !== operation.domain ||
      reference.method.method !== operation.method ||
      reference.method.payloadVersion.major !== operation.payloadVersion.major ||
      reference.method.payloadVersion.minor !== operation.payloadVersion.minor
    )
      throw new AgentProtocolError("SERVICE_REFERENCE_CONFLICT", "插件服务版本与原引用不一致");
    if (
      reference.pluginId !== owner.pluginId ||
      reference.workspaceId !== owner.workspaceId ||
      reference.workspaceId !== this.workspace.workspaceId
    )
      throw new AgentProtocolError("SERVICE_OWNER_CONFLICT", "插件服务引用与原拥有者不一致");
    if (this.entries.has(reference.generation))
      throw new AgentProtocolError("SERVICE_CONFLICT", "插件服务代次已注册");
    const local = new AbortController();
    const entry: Entry = {
      reference,
      execute: definition.execute.bind(definition),
      signal: AbortSignal.any([owner.signal, local.signal]),
      close: () => {
        if (this.entries.get(reference.generation) === entry)
          this.entries.delete(reference.generation);
        local.abort(new AgentProtocolError("SERVICE_RELEASED", "插件服务已注销", "unknown"));
        owner.signal.removeEventListener("abort", entry.close);
      },
    };
    this.entries.set(reference.generation, entry);
    owner.signal.addEventListener("abort", entry.close, { once: true });
    return { dispose: entry.close };
  }

  async invoke(
    input: AgentPluginServiceRef,
    payload: JsonValue,
    context: AgentMethodContext
  ): Promise<JsonValue> {
    const reference = parseAgentPluginServiceRef(input);
    const entry = this.entries.get(reference.generation);
    if (this.closed || !entry)
      throw new AgentProtocolError("SERVICE_UNAVAILABLE", "原插件服务已不可用");
    if (JSON.stringify(entry.reference) !== JSON.stringify(reference))
      throw new AgentProtocolError("SERVICE_REFERENCE_CONFLICT", "插件服务引用与原注册不一致");
    const signal = AbortSignal.any([entry.signal, context.signal]);
    const assertActive = (state: AgentExecutionState) => {
      if (signal.aborted)
        throw new AgentProtocolError(
          entry.signal.aborted ? "SERVICE_RELEASED" : "ABORTED",
          entry.signal.aborted ? "原插件服务已释放，不能采用迟到结果" : "插件服务调用已取消",
          state
        );
    };
    assertActive("not-started");
    try {
      const result = await entry.execute(agentJson(payload), {
        ...context,
        payloadVersion: reference.method.payloadVersion,
        signal,
        report: async operation => {
          assertActive("unknown");
          await context.report(operation);
        },
      });
      assertActive("unknown");
      return agentJson(result);
    } catch (error) {
      if (signal.aborted && agentProtocolError(error).executionState !== "committed")
        assertActive("unknown");
      throw error;
    }
  }

  dispose(): void {
    this.closed = true;
    for (const entry of [...this.entries.values()]) entry.close();
  }
}
