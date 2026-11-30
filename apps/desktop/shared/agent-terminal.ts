import type { InteractiveModeOptions } from "@earendil-works/pi-coding-agent";
import type { JsonValue } from "@tau/plugins";

type PiTerminal = NonNullable<InteractiveModeOptions["terminal"]>;
export type ProgramStatus = Parameters<PiTerminal["setProgramStatus"]>[0];

export type AgentTerminalOutput =
  | { type: "data"; data: string }
  | { type: "title"; title: string }
  | { type: "progress"; active: boolean }
  | { type: "status"; status: ProgramStatus };

export interface AgentTerminalFrame {
  sequence: number;
  output: AgentTerminalOutput;
}

export interface PiSessionUiPromptUpdate {
  sessionId: string;
  phase: "prompt-start" | "prompt-end";
  event: JsonValue;
  pendingCount: number;
}
