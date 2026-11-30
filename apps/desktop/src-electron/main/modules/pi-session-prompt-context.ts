import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";

export async function withHostSystemPrompt<T>(
  session: AgentSession,
  prompt: string,
  run: () => Promise<T>
): Promise<T> {
  const previous = session.agent.transformContext;
  session.agent.transformContext = async (context, signal) => {
    const transformed = previous ? await previous(context, signal) : context;
    if (!prompt) return transformed;
    const current = getCurrentSystemMessage(transformed);
    return [
      {
        role: "system",
        content: prompt,
        ...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
        timestamp: current?.timestamp ?? Date.now(),
      },
      ...transformed.filter(message => message.role !== "system"),
    ];
  };
  try {
    return await run();
  } finally {
    session.agent.transformContext = previous;
  }
}
