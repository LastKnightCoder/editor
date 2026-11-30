import { AgentProtocolError } from "@tau/plugins/agent-protocol";

export function agentFailureFields(error: unknown) {
  return {
    errorType:
      error instanceof AgentProtocolError
        ? "AgentProtocolError"
        : error instanceof AggregateError
          ? "AggregateError"
          : error instanceof Error
            ? "Error"
            : typeof error,
    ...(error instanceof AgentProtocolError
      ? { code: error.code, executionState: error.executionState, retryable: error.retryable }
      : {}),
    ...(error instanceof AggregateError ? { errorCount: error.errors.length } : {}),
  };
}
