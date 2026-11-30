export type DocumentExitDecision = "retry" | "force" | "cancel";

export interface DocumentExitRequest {
  requestId: string;
  reason: "window-close" | "quit";
  error: string;
}
