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

  it("流式状态更新保留历史，追加记录与返回的副本不能改写已接纳内容", () => {
    const { manager, context, checkpoint, view } = fixture();
    view.accept(checkpoint, context);
    const originalId = manager.getLeafId();
    manager.appendMessage({ role: "user", content: "added", timestamp: 2 });
    const appended = manager.getEntries().slice(1);
    const history = {
      ...checkpoint.history,
      reset: false,
      baseSize: 1,
      baseId: originalId,
      entries: appended,
      leafId: manager.getLeafId(),
    };
    view.accept({ ...checkpoint, sequence: 1, history }, context);
    const expected = structuredClone(manager.buildSessionContext().messages);
    const added = appended[0];
    if (added?.type === "message" && added.message.role === "user")
      added.message.content = "changed";
    const read = view.sessionManager.getEntries();
    read.length = 0;
    view.accept(
      {
        ...checkpoint,
        sequence: 2,
        isIdle: false,
        isStreaming: true,
        history: { ...history, baseSize: 2, baseId: history.leafId, entries: [] },
      },
      context
    );
    expect(view.state.messages).toEqual(expected);
    expect(view.status).toMatchObject({ isIdle: false, isStreaming: true });
    expect(view.sessionManager.getEntries().map(entry => entry.id)).toEqual([
      originalId,
      history.leafId,
    ]);
  });

  it("不追加记录的回退和清空叶子同步更新可读上下文", () => {
    const { manager, context, checkpoint, view } = fixture();
    const firstId = manager.getLeafId();
    if (!firstId) throw new Error("缺少首条消息");
    manager.appendMessage({ role: "user", content: "second", timestamp: 2 });
    const entries = manager.getEntries();
    view.accept({ ...checkpoint, history: { ...checkpoint.history, entries } }, context);
    const history = {
      ...checkpoint.history,
      reset: false,
      baseSize: entries.length,
      baseId: entries.at(-1)?.id ?? null,
      entries: [],
      leafId: firstId,
    };
    view.accept({ ...checkpoint, sequence: 1, history }, context);
    expect(view.state.messages).toEqual(
      manager.getBranch(firstId).flatMap(entry => (entry.type === "message" ? [entry.message] : []))
    );
    view.accept({ ...checkpoint, sequence: 2, history: { ...history, leafId: null } }, context);
    expect(view.state.messages).toEqual([]);
    expect(view.sessionManager.getBranch()).toEqual([]);
  });

  it("截断历史后不能从旧索引读回已移除的记录", () => {
    const { manager, context, checkpoint, view } = fixture();
    const firstId = manager.getLeafId();
    manager.appendMessage({ role: "user", content: "removed", timestamp: 2 });
    const removedId = manager.getLeafId();
    if (!removedId) throw new Error("缺少待移除消息");
    view.accept(
      { ...checkpoint, history: { ...checkpoint.history, entries: manager.getEntries() } },
      context
    );
    view.accept(
      {
        ...checkpoint,
        sequence: 1,
        history: {
          ...checkpoint.history,
          reset: false,
          baseSize: 1,
          baseId: firstId,
          entries: [],
          leafId: firstId,
        },
      },
      context
    );
    expect(view.sessionManager.getBranch(removedId)).toEqual([]);
    expect(view.state.messages).toEqual(
      checkpoint.history.entries.flatMap(entry => (entry.type === "message" ? [entry.message] : []))
    );
  });
});
