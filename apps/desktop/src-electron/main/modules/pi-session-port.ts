import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { PiPromptDisplay, PiPromptRetry } from "@/types/pi-session";
import type { ReadonlyPiSessionManager } from "./agent-runtime/read-view";
import type { SessionEdit } from "./pi-session-files";
import type { SteerOutcome } from "./pi-session-host-core";

export interface PiSessionView {
  readonly sessionId: string;
  readonly sessionFile: string | undefined;
  readonly isIdle: boolean;
  readonly isStreaming: boolean;
  readonly isCompacting: boolean;
  readonly activePromptRunId: number | undefined;
  readonly sessionManager: ReadonlyPiSessionManager;
  readonly state: Pick<AgentSession["state"], "messages" | "streamingMessage">;
  readonly modelRef?: { providerId: string; modelId: string };
  getActiveToolNames(): string[];
  subscribe(listener: (event: AgentSessionEvent) => void): () => void;
}

export interface PiSessionPromptOptions {
  inputId: string;
  signal: AbortSignal;
  images?: ImageContent[];
  display?: PiPromptDisplay;
  retry?: PiPromptRetry;
  retrySystemPrompt?: string;
  expandPromptTemplates?: boolean;
}

export interface PiSessionControl {
  readonly hasExited: boolean;
  prompt(text: string, options: PiSessionPromptOptions): Promise<void>;
  steer(text: string, options: PiSessionPromptOptions & { runId: number }): Promise<SteerOutcome>;
  abort(): Promise<void>;
  abortCompaction(): Promise<void>;
  clearQueue(): Promise<ReturnType<AgentSession["clearQueue"]>>;
  compact(): Promise<{ estimatedTokensAfter?: number }>;
  edit(edit: SessionEdit, signal?: AbortSignal): Promise<void>;
  setActiveTools(names: string[]): Promise<void>;
  setActiveBridgedTools(bridgedNames: string[], names: string[]): Promise<void>;
  configure(compactionPercent: unknown): Promise<void>;
  recover(): Promise<void>;
  terminalInput(data: string): Promise<void>;
  resizeTerminal(columns: number, rows: number, redraw?: boolean): Promise<void>;
  sendCustomMessage(
    input: {
      customType: string;
      content: string;
      display: boolean;
      details?: { messageIds: string[] };
      triggerTurn: boolean;
      systemPrompt: string;
    },
    signal: AbortSignal
  ): Promise<void>;
  dispose(): Promise<void>;
}
