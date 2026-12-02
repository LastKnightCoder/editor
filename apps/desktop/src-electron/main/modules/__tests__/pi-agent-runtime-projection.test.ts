import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { AgentSessionContext } from "@tau/plugins/agent";
import type { PiSessionCheckpoint } from "../agent-runtime/projection";
import { PiSessionReadView } from "../agent-runtime/read-view";

function fixture() {
  const manager = SessionManager.inMemory("/workspace");
  manager.appendMessage({ role: "user", content: "original", timestamp: 1 });
  const header = manager.getHeader();
  if (!header) throw new Error("会话 header 未创建");
  const context: AgentSessionContext = {
    workspaceId: "library-a",
    sessionId: manager.getSessionId(),
    epoch: "first",
  };
  const checkpoint: PiSessionCheckpoint = {
    context,
    sequence: 0,
    phase: "ready",
    sessionId: manager.getSessionId(),
    cwd: manager.getCwd(),
    isIdle: true,
    isStreaming: false,
    isCompacting: false,
    thinkingLevel: "off",
    activeTools: [],
    revision: "initial",
    history: {
      reset: true,
      header,
      baseSize: 0,
      baseId: null,
      entries: manager.getEntries(),
      leafId: manager.getLeafId(),
    },
  };
  return { manager, context, checkpoint, view: new PiSessionReadView() };
}

describe("原生会话的只读宿主投影", () => {
  it("恢复原生 entry 身份与上下文，读取结果的修改不改变保存的投影", () => {
    const { manager, context, checkpoint, view } = fixture();
    view.accept(checkpoint, context);
    expect(view.sessionManager.getBranch()).toEqual(manager.getBranch());
    expect(view.state.messages).toEqual(manager.buildSessionContext().messages);
    const copy = view.sessionManager.getEntries();
    copy.length = 0;
    checkpoint.history.entries.length = 0;
    expect(view.sessionManager.getEntries()).toEqual(manager.getEntries());
  });

  it("换库后忽略旧代次完整快照，错误增量不能覆盖已确认的历史", () => {
    const { context, checkpoint, view } = fixture();
    view.accept(checkpoint, context);
    const next = { ...context, workspaceId: "library-b", epoch: "next" };
    view.accept({ ...checkpoint, context: next }, next);
    view.accept({ ...checkpoint, sequence: 100 }, next);
    expect(view.current.context).toEqual(next);
    const before = view.sessionManager.getEntries();
    expect(() =>
      view.accept(
        {
          ...checkpoint,
          context: next,
          sequence: 1,
          history: { ...checkpoint.history, reset: false, baseSize: 10, baseId: "missing" },
        },
        next
      )
    ).toThrowError(expect.objectContaining({ code: "PROJECTION_CONFLICT" }));
    expect(view.sessionManager.getEntries()).toEqual(before);
  });

  it("乱序旧快照不能回退叶子，缺失叶子的投影必须显式失败", () => {
    const { manager, context, checkpoint, view } = fixture();
    view.accept(checkpoint, context);
    manager.appendMessage({ role: "user", content: "next", timestamp: 2 });
    view.accept(
      {
        ...checkpoint,
        sequence: 2,
        history: {
          ...checkpoint.history,
          entries: manager.getEntries(),
          leafId: manager.getLeafId(),
        },
      },
      context
    );
    view.accept({ ...checkpoint, sequence: 1 }, context);
    expect(view.sessionManager.getLeafId()).toBe(manager.getLeafId());
    expect(() =>
      view.accept(
        { ...checkpoint, sequence: 3, history: { ...checkpoint.history, leafId: "unknown-entry" } },
        context
      )
    ).toThrowError(expect.objectContaining({ code: "PROJECTION_CONFLICT" }));
    expect(view.sessionManager.getLeafId()).toBe(manager.getLeafId());
  });
});
