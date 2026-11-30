import type { AgentExecutionStamp } from "@tau/plugins/agent";
import type { AgentProtocolMessage } from "@tau/plugins/agent-protocol";

export type AgentRendererServiceOwner =
  | { kind: "application" }
  | { kind: "workspace"; databaseName: string; workspaceId: string };
export type AgentRendererServiceRegistration = AgentRendererServiceOwner & {
  registrationId: string;
};
export interface AgentRendererServiceFrame {
  registrationId: string;
  message: AgentProtocolMessage;
}
export interface AgentRendererServiceClose {
  registrationId: string;
  execution: AgentExecutionStamp;
}
export function agentRendererServiceCallKey(execution: AgentExecutionStamp): string {
  return JSON.stringify([
    execution.runtimeId,
    execution.generation,
    execution.workspaceId,
    execution.sessionId,
    execution.epoch,
    execution.requestId,
  ]);
}
