import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { PiSessionControl } from "../pi-session-port";
import {
  applyActiveTools,
  applyChatCompactionThreshold,
  createDisplayEntryWriter,
  steerHostSession,
} from "../pi-session-host-core";
import { applySessionEdit } from "../pi-session-store";
import { closeDanglingToolCalls } from "../pi-session-files";
import { retryHostSession } from "../pi-session-retry";
import { withHostSystemPrompt } from "../pi-session-prompt-context";

/** The transport boundary is local in these service tests; the underlying Pi session is real. */
export function localSessionControl(
  session: AgentSession,
  writer: ReturnType<typeof createDisplayEntryWriter>
): PiSessionControl {
  let disposed = false;
  return {
    get hasExited() {
      return disposed;
    },
    async prompt(text, options) {
      if (
        options.retry &&
        (await retryHostSession(
          session,
          options.retry,
          options.retrySystemPrompt ?? "",
          options.signal
        ))
      )
        return;
      if (options.display) writer.expect(options.inputId, { ...options.display, modelText: text });
      const abort = () => {
        void session.abort();
      };
      options.signal.addEventListener("abort", abort, { once: true });
      try {
        options.signal.throwIfAborted();
        await session.prompt(text, {
          inputId: options.inputId,
          images: options.images,
          expandPromptTemplates: options.expandPromptTemplates,
        });
      } finally {
        options.signal.removeEventListener("abort", abort);
      }
    },
    async steer(text, options) {
      return steerHostSession(session, text, options.images, options.runId, options.inputId);
    },
    abort: () => session.abort(),
    async abortCompaction() {
      session.abortCompaction();
    },
    async clearQueue() {
      return session.clearQueue();
    },
    compact: () => session.compact(),
    async edit(edit) {
      applySessionEdit(session.sessionManager, edit);
      session.refreshContext();
    },
    async setActiveTools(names) {
      session.setActiveToolsByName(names);
    },
    async setActiveBridgedTools(bridged, names) {
      applyActiveTools(session, new Set(bridged), names);
    },
    async configure(percent) {
      applyChatCompactionThreshold(session, percent);
    },
    async terminalInput() {
      throw new Error("This local service fixture has no terminal transport");
    },
    async resizeTerminal() {
      throw new Error("This local service fixture has no terminal transport");
    },
    async recover() {
      closeDanglingToolCalls(session.sessionManager);
      session.refreshContext();
    },
    async sendCustomMessage(input, signal) {
      signal.throwIfAborted();
      await withHostSystemPrompt(session, input.systemPrompt, () =>
        session.sendCustomMessage(input, { triggerTurn: input.triggerTurn })
      );
    },
    async dispose() {
      writer.dispose();
      await session.dispose();
      disposed = true;
    },
  };
}
