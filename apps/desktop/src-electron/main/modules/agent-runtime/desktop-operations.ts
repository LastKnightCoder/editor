import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { JsonValue } from "@tau/plugins";
import type { AgentMethodContext } from "@tau/plugins/agent-peer";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import { applyActiveTools, applyChatCompactionThreshold } from "../pi-session-host-core";
import { applySessionEdit } from "../pi-session-store";
import { closeDanglingToolCalls } from "../pi-session-files";
import { runtimeSessionEdit } from "./desktop-input";
import { runtimeRecord, runtimeString } from "./validation";

type RegisterOperation = (
  domain: string,
  method: string,
  handler: (value: JsonValue, context: AgentMethodContext) => unknown | Promise<unknown>
) => void;

function names(value: unknown): string[] {
  if (!Array.isArray(value)) throw new AgentProtocolError("INVALID_ARGUMENT", "工具名称必须是数组");
  return value.map(name => runtimeString(name, "工具名称"));
}

export function registerDesktopOperations(
  register: RegisterOperation,
  access: {
    session(): AgentSession;
    mutate<T>(run: (session: AgentSession) => T): Promise<T>;
    checkpoint(): Promise<void>;
    withPrompt<T>(prompt: string, run: () => Promise<T>): Promise<T>;
  }
): void {
  register("history", "edit", async value => {
    const input = runtimeRecord(value, "历史编辑");
    const edit = runtimeSessionEdit(input.edit);
    await access.mutate(session => {
      applySessionEdit(session.sessionManager, edit);
      session.refreshContext();
    });
    await access.checkpoint();
    return null;
  });
  register("history", "recover", async () => {
    const recovered = await access.mutate(session => {
      const count = closeDanglingToolCalls(session.sessionManager);
      session.refreshContext();
      return count;
    });
    await access.checkpoint();
    return { recovered };
  });
  register("session", "projection", async () => {
    await access.checkpoint();
    return null;
  });
  register("session", "abort-compaction", () => {
    access.session().abortCompaction();
    return null;
  });
  register("context", "settings", value => {
    const input = runtimeRecord(value, "会话设置");
    applyChatCompactionThreshold(access.session(), input.compactionPercent);
    return null;
  });
  register("tools", "set-active-bridged", async value => {
    const input = runtimeRecord(value, "桌面工具选择");
    applyActiveTools(access.session(), new Set(names(input.bridgedNames)), names(input.names));
    await access.checkpoint();
    return null;
  });
  register("session", "custom-message", async (value, context) => {
    const input = runtimeRecord(value, "自定义会话消息");
    if (
      typeof input.content !== "string" ||
      typeof input.display !== "boolean" ||
      typeof input.triggerTurn !== "boolean"
    )
      throw new AgentProtocolError("INVALID_ARGUMENT", "自定义会话消息无效");
    const session = access.session();
    if (!session.isIdle || session.isPreparingInput)
      throw new AgentProtocolError("SESSION_BUSY", "会话正在执行", "not-started", true);
    const abort = () => {
      void session.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    try {
      context.signal.throwIfAborted();
      const prompt =
        input.systemPrompt === undefined
          ? ""
          : typeof input.systemPrompt === "string"
            ? input.systemPrompt
            : runtimeString(input.systemPrompt, "系统提示");
      await access.withPrompt(prompt, () =>
        session.sendCustomMessage(
          {
            customType: runtimeString(input.customType, "customType"),
            content: input.content as string,
            display: input.display as boolean,
            ...(input.details === undefined ? {} : { details: input.details }),
          },
          { triggerTurn: input.triggerTurn as boolean }
        )
      );
      await access.checkpoint();
      return null;
    } finally {
      context.signal.removeEventListener("abort", abort);
    }
  });
}
