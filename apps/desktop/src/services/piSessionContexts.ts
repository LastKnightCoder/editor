import type { PiSessionContextChange } from "../../shared/pi-session-context";

const listeners = new Set<(change: PiSessionContextChange) => void>();
const contexts = new Map<string, PiSessionContextChange>();
export function getPiSessionContext(sessionId: string): PiSessionContextChange | undefined {
  const context = contexts.get(sessionId);
  return context ? structuredClone(context) : undefined;
}
export function forgetPiSessionContext(sessionId: string, generation: string | undefined): void {
  if (generation && contexts.get(sessionId)?.context.generation === generation)
    contexts.delete(sessionId);
}
export function subscribePiSessionContexts(
  listener: (change: PiSessionContextChange) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function receivePiSessionContext(change: PiSessionContextChange): void {
  const snapshot = structuredClone(change);
  contexts.set(snapshot.sessionId, snapshot);
  for (const listener of listeners) listener(structuredClone(snapshot));
}
