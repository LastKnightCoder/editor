import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANION_METHODS as methods } from "@tau/shared/browser-companion";
import { extensionLocaleSource } from "../shared/i18n";
import { PageChat } from "../content/state/chat";
import { getState, patchChat, setState } from "../content/state/store";

const pageA = "https://example.com/a";
const pageB = "https://example.com/b";
const history = (sessionId: string) => ({
  sessionId,
  messages: [{ role: "user", content: sessionId }],
});
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(done => (resolve = done));
  return { promise, resolve };
};

const setup = () => {
  const call = vi.fn(async () => ({ url: pageB, title: "B", text: "参考正文" }));
  const rpc = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
    if (method === methods.runState) return { running: false };
    if (method === methods.chatHistory) return history("latest");
    if (method === methods.chatSession)
      return history((params as { session: { id: string } }).session.id);
    return [];
  });
  const chat = new PageChat({ rpc, call, changeChatSelection: vi.fn() } as never);
  chat.setPage(pageA);
  return { chat, rpc, call };
};

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storage.get(key) }),
        set: async (values: Record<string, string>) => {
          for (const [key, value] of Object.entries(values)) storage.set(key, value);
        },
        remove: async (key: string) => {
          storage.delete(key);
        },
      },
    },
  });
  setState({ status: { state: "ready" } });
});
afterEach(() => vi.unstubAllGlobals());

describe("扩展会话管理", () => {
  const comparePage = { url: pageB, title: "B", host: "example.com", lastActive: 1 };

  it("等待对比摘录时拒绝重复发送和切换会话", async () => {
    const { chat, rpc, call } = setup();
    const pending = deferred();
    call.mockImplementationOnce(() => pending.promise as ReturnType<typeof call>);
    patchChat({ loaded: true, usePage: false, comparePages: [comparePage] });
    const sessionId = getState().chat.sessionId;
    const first = chat.ask("比较两页");
    expect(await chat.ask("重复发送")).toBeNull();
    await chat.switchSession("another");
    expect(getState().chat.sessionId).toBe(sessionId);
    expect(rpc).not.toHaveBeenCalled();
    pending.resolve({ ...comparePage, text: "参考正文" });
    await first;
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      methods.runStart,
      expect.objectContaining({
        session: { id: sessionId, pageUrl: pageA },
        messages: [{ role: "user", content: "比较两页" }],
      })
    );
  });

  it("等待摘录时 SPA 往返不会把旧问题写入新会话", async () => {
    const { chat, rpc, call } = setup();
    const pending = deferred();
    call.mockImplementationOnce(() => pending.promise as ReturnType<typeof call>);
    patchChat({ loaded: true, usePage: false, comparePages: [comparePage] });
    const sending = chat.ask("旧页面问题");
    chat.setPage(pageB);
    chat.setPage(pageA);
    const sessionId = getState().chat.sessionId;
    pending.resolve({ ...comparePage, text: "迟到正文" });
    expect(await sending).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(getState().chat).toMatchObject({ sessionId, runId: null, messages: [] });
  });

  it("停止等待摘录后可以另开会话，迟到摘录不会继续发送", async () => {
    const { chat, rpc, call } = setup();
    const pending = deferred();
    call.mockImplementationOnce(() => pending.promise as ReturnType<typeof call>);
    const quote = { text: "选区", block: 1 };
    patchChat({ loaded: true, usePage: false, quote, comparePages: [comparePage] });
    const sending = chat.ask("旧问题", { quote });
    await chat.abort();
    expect(getState().chat).toMatchObject({ runId: null, messages: [], quote });
    chat.newSession();
    pending.resolve({ ...comparePage, text: "迟到正文" });
    expect(await sending).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
    expect(getState().chat.messages).toEqual([]);
  });

  it("SPA 往返后丢弃旧页面代次的会话和列表", async () => {
    const { chat, rpc } = setup();
    const pendingHistory = deferred();
    const pendingList = deferred();
    rpc.mockImplementationOnce(() => pendingHistory.promise);
    rpc.mockImplementationOnce(() => pendingList.promise);
    const switching = chat.switchSession("old");
    const listing = chat.listSessions();
    chat.setPage(pageB);
    chat.setPage(pageA);
    const currentId = getState().chat.sessionId;

    pendingHistory.resolve(history("old"));
    pendingList.resolve([{ id: "old" }]);
    await Promise.all([switching, listing]);
    expect(getState().chat).toMatchObject({ sessionId: currentId, messages: [], sessions: [] });
    expect(storage.size).toBe(0);
  });

  it("新建会话后丢弃旧选择的运行快照", async () => {
    const { chat, rpc } = setup();
    await chat.load();
    const pending = deferred();
    rpc.mockImplementationOnce(async () => history("older"));
    rpc.mockImplementationOnce(() => pending.promise);
    const switching = chat.switchSession("older");
    await vi.waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith(methods.runState, {
        session: { id: "older", pageUrl: pageA },
      })
    );
    chat.newSession();
    const currentId = getState().chat.sessionId;
    pending.resolve({ running: true, runId: "stale", snapshot: { runId: "stale" } });
    await switching;
    expect(getState().chat).toMatchObject({ sessionId: currentId, runId: null, messages: [] });
    expect(storage.size).toBe(0);
  });

  it("首轮落盘后记住新会话，刷新时优先于其他历史", async () => {
    const { chat, rpc } = setup();
    await chat.load();
    chat.newSession();
    patchChat({ usePage: false });
    const { sessionId } = getState().chat;
    rpc.mockResolvedValueOnce({ runId: "accepted" });
    const runId = await chat.ask("第一问");
    if (!runId) throw new Error("首轮未被受理");
    expect(rpc).toHaveBeenLastCalledWith(
      methods.runStart,
      expect.objectContaining({ sessionMode: "create" })
    );
    expect(storage.size).toBe(0);
    chat.onEvent({
      runId,
      seq: 0,
      sessionSaved: true,
      event: { type: "settled", ok: true, aborted: false, lastText: "" },
    });
    expect(storage.get(`chat-session:${pageA}`)).toBe(sessionId);

    const reopened = setup().chat;
    await reopened.load();
    expect(getState().chat).toMatchObject({ sessionId, sessionSaved: true });
  });

  it("续聊目标已被其他标签页删除时清空旧状态", async () => {
    const { chat, rpc } = setup();
    await chat.load();
    patchChat({
      usePage: false,
      sessions: [{ id: "latest", title: "旧对话", createTime: 1, updateTime: 1, messageCount: 1 }],
    });
    rpc.mockResolvedValueOnce({ missingSession: true });
    expect(await chat.ask("继续问")).toBeNull();
    expect(rpc).toHaveBeenLastCalledWith(
      methods.runStart,
      expect.objectContaining({
        sessionMode: "continue",
        session: { id: "latest", pageUrl: pageA },
      })
    );
    expect(getState().chat).toMatchObject({
      sessionSaved: false,
      runId: null,
      messages: [],
      sessions: [],
      error: { kind: "session-missing" },
    });
    expect(getState().chat.sessionId).not.toBe("latest");
  });
});

it("请求失败保留原始诊断，切换语言不重新提交", async () => {
  const { chat, rpc } = setup();
  await chat.load();
  patchChat({ usePage: false });
  const cause = new Error("original backend diagnostic");
  rpc.mockRejectedValueOnce(cause);
  expect(await chat.ask("原始问题")).toBeNull();
  const issue = getState().chat.error;
  expect(issue).toEqual({ kind: "diagnostic", cause });
  const requests = rpc.mock.calls.length;
  for (const locale of ["zh-TW", "en-US"] as const) {
    extensionLocaleSource.setLocale(locale);
    expect(getState().chat.error).toBe(issue);
    expect(rpc.mock.calls).toHaveLength(requests);
  }
});
