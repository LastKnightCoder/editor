import type { AgentSession, SessionEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import type { AgentSessionContext } from "@tau/plugins/agent";
import { sameAgentSessionContext } from "@tau/plugins/agent-protocol";

export type AgentRuntimePhase = "new" | "opening" | "transitioning" | "ready" | "failed" | "closed";

export interface PiSessionCheckpoint {
  sequence: number;
  context: AgentSessionContext;
  phase: AgentRuntimePhase;
  sessionId: string;
  sessionFile?: string;
  cwd: string;
  isIdle: boolean;
  isStreaming: boolean;
  isCompacting: boolean;
  activePromptRunId?: number;
  thinkingLevel: AgentSession["thinkingLevel"];
  activeTools: string[];
  model?: { providerId: string; modelId: string };
  revision: string;
  history: {
    reset: boolean;
    header: SessionHeader;
    baseSize: number;
    baseId: string | null;
    entries: SessionEntry[];
    leafId: string | null;
  };
}

export function piSessionRevision(session: AgentSession): string {
  const manager = session.sessionManager;
  const entries = manager.getEntries();
  return `${manager.getSessionId()}:${entries.length}:${entries.at(-1)?.id ?? ""}:${manager.getLeafId() ?? ""}`;
}

export class PiSessionProjector {
  private readonly cursors = new WeakMap<
    AgentSession,
    { context: AgentSessionContext; size: number; id: string | null; sequence: number }
  >();

  capture(
    session: AgentSession,
    context: AgentSessionContext,
    phase: AgentRuntimePhase,
    reset = false
  ): PiSessionCheckpoint {
    const manager = session.sessionManager;
    const header = manager.getHeader();
    if (!header) throw new Error("原生会话缺少 header");
    const entries = manager.getEntries();
    const previous = this.cursors.get(session);
    const sameContext = previous && sameAgentSessionContext(previous.context, context);
    const replace =
      reset ||
      !sameContext ||
      previous.size > entries.length ||
      (previous.size > 0 && entries[previous.size - 1]?.id !== previous.id);
    const baseSize = replace ? 0 : previous.size;
    const sequence = sameContext ? previous.sequence + 1 : 0;
    const checkpoint: PiSessionCheckpoint = {
      sequence,
      context,
      phase,
      sessionId: session.sessionId,
      ...(session.sessionFile ? { sessionFile: session.sessionFile } : {}),
      cwd: manager.getCwd(),
      isIdle: session.isIdle && !session.isPreparingInput,
      isStreaming: session.isStreaming,
      isCompacting: session.isCompacting,
      ...(session.activePromptRunId === undefined
        ? {}
        : { activePromptRunId: session.activePromptRunId }),
      thinkingLevel: session.thinkingLevel,
      activeTools: session.getActiveToolNames(),
      ...(session.model
        ? { model: { providerId: session.model.provider, modelId: session.model.id } }
        : {}),
      revision: piSessionRevision(session),
      history: {
        reset: replace,
        header,
        baseSize,
        baseId: baseSize ? (previous?.id ?? null) : null,
        entries: entries.slice(baseSize),
        leafId: manager.getLeafId(),
      },
    };
    this.cursors.set(session, {
      context,
      size: entries.length,
      id: entries.at(-1)?.id ?? null,
      sequence,
    });
    return structuredClone(checkpoint);
  }
}
