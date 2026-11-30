import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentExecutionStamp } from "@tau/plugins/agent";
import { parseAgentExecutionStamp } from "@tau/plugins/agent-protocol";

const executions = new AsyncLocalStorage<AgentExecutionStamp>();
export const currentPiHostExecution = (): AgentExecutionStamp | undefined => executions.getStore();
export function withPiHostExecution<T>(execution: AgentExecutionStamp, run: () => T): T {
  return executions.run(parseAgentExecutionStamp(execution), run);
}

/** Host tools execute beside their application services; native Pi extension contexts stay in Pi. */
type PiHostToolMetadata = {
  [
    Key in keyof ToolDefinition as NonNullable<ToolDefinition[Key]> extends (
      ...args: never[]
    ) => unknown
      ? never
      : Key
  ]: ToolDefinition[Key];
};

export type PiHostToolDefinition = PiHostToolMetadata & {
  execute(
    toolCallId: string,
    input: Parameters<ToolDefinition["execute"]>[1],
    signal?: AbortSignal,
    onUpdate?: Parameters<ToolDefinition["execute"]>[3]
  ): ReturnType<ToolDefinition["execute"]>;
};
