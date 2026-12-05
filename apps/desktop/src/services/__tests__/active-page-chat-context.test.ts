import { act, createElement, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "@/queryClient";
import { getChatDatabase, setChatDatabase } from "../chatDatabase";
import { rememberDatabaseConnection } from "../command-context";
import type { ChatMessage } from "@/types";
import {
  applyPendingChatQuote,
  clearPendingChatQuote,
  openChatSessionInDock,
  openChatWithQuote,
  useActivePageChatContextStore,
  getActivePageChatContext,
  getPendingChatQuote,
  preparePageChatSubmission,
  resetActivePageChatContexts,
  useActivePageChatContext,
  type ActivePageChatContext,
} from "../active-page-chat-context";
import { useShellStore } from "@/app/shellStore";
import useChatSessionStore, { MAIN_CHAT_BUCKET, bucketKeyOf } from "@/stores/useChatSessionStore";

const transport = vi.hoisted(() => {
  const calls: Array<{ channel: string; args: unknown[] }> = [];
  window.electron = {
    platform: "darwin",
    invoke: async (channel: string, ...args: unknown[]) => {
      calls.push({ channel, args });
      return undefined;
    },
    on: () => undefined,
    off: () => undefined,
    send: () => undefined,
    sendLog: () => undefined,
    getZoomFactor: () => 1,
  } as ElectronAPI;
  return { calls };
});
const source = (id: number, databaseName = getChatDatabase()): ActivePageChatContext => ({
  pageKey: "pdf-detail",
  databaseName,
  entityKey: `pdf:${id}`,
  lineageNode: { kind: "pdf", id },
  kind: "pdf",
  entityId: id,
  title: `PDF ${id}`,
  badgeLabel: `PDF ${id}`,
  buildTurnContext: () => `<active_pdf id="${id}" />`,
});
const chat = (id: string): ChatMessage => ({
  id,
  databaseName: getChatDatabase(),
  scope: "main-chat",
  domainRef: null,
  messages: [],
  title: "",
  titleDirty: false,
  createTime: 1,
  updateTime: 1,
  archived: false,
  groupId: null,
  orderNum: null,
});
beforeEach(() => {
  setChatDatabase("library-a");
  rememberDatabaseConnection({ databaseName: "library-a", connectionId: "connection-a" });
  transport.calls.length = 0;
});
afterEach(() => {
  resetActivePageChatContexts();
  setChatDatabase("");
});

describe("active-page-chat-context & applyPendingChatQuote", () => {
  beforeEach(() => {
    useActivePageChatContextStore.setState({
      byPageKey: {},
      pendingQuote: null,
      pendingQuoteSeq: 0,
    });
    useShellStore.setState({ assistView: null });
    useChatSessionStore.setState({ currentIds: {} });
  });

  it("openChatWithQuote 递增序号并展开唯一右侧 ChatDock", () => {
    openChatWithQuote(
      {
        kind: "media",
        media: "video",
        text: "关键推导",
        timeSec: 65,
      },
      source(42)
    );

    const state = useActivePageChatContextStore.getState();
    expect(state.pendingQuoteSeq).toBe(1);
    expect(state.pendingQuote).toMatchObject({
      kind: "media",
      media: "video",
      text: "关键推导",
      timeSec: 65,
    });
    expect(useShellStore.getState().assistView).toBe("chat");

    clearPendingChatQuote();
    expect(useActivePageChatContextStore.getState().pendingQuote).toBeNull();
  });

  it("openChatSessionInDock 切换 main-chat 当前会话并展开右侧栏", () => {
    openChatSessionInDock("session-123");
    expect(useChatSessionStore.getState().currentIds[bucketKeyOf(MAIN_CHAT_BUCKET)]).toBe(
      "session-123"
    );
    expect(useShellStore.getState().assistView).toBe("chat");
  });

  it("applyPendingChatQuote 拼接音视频时间戳与负值钳制", () => {
    const result = applyPendingChatQuote([{ type: "text", text: "请举个例子" }], {
      kind: "media",
      media: "audio",
      text: "  核心结论  ",
      timeSec: 125.8,
    });
    expect(result).toEqual([{ type: "text", text: "> [音频 02:05] 核心结论\n\n请举个例子" }]);

    const clamped = applyPendingChatQuote([], {
      kind: "media",
      media: "video",
      text: "开头",
      timeSec: -4,
    });
    expect(clamped).toEqual([{ type: "text", text: "> [视频 00:00] 开头\n\n" }]);
  });

  it("applyPendingChatQuote 在 PDF 轻量气泡转入深聊时同时保留原文引用与先前回答", () => {
    const result = applyPendingChatQuote([{ type: "text", text: "继续展开" }], {
      kind: "pdf",
      quote: { kind: "selection", pageNumber: 4, text: "Scaled Dot-Product Attention" },
      followUp: {
        actionLabel: "解释",
        answer: "通过除以 sqrt(d_k) 防止梯度消失。",
      },
    });
    const textItem = result.find(item => item.type === "text");
    expect(textItem?.type).toBe("text");
    if (textItem?.type === "text") {
      expect(textItem.text).toContain("[此前针对该片段的「解释」结果]");
      expect(textItem.text).toContain("通过除以 sqrt(d_k) 防止梯度消失。");
      expect(textItem.text).toContain("Scaled Dot-Product Attention");
      expect(textItem.text).toContain("继续展开");
    }
  });
});

describe("阅读提交的身份与引用所有权", () => {
  it("旧输入被接收时保留后来替换的引用，血缘仍归原会话和来源", async () => {
    const origin = source(42);
    openChatWithQuote({ kind: "media", media: "video", text: "引用 A", timeSec: 2 }, origin);
    const submission = preparePageChatSubmission(
      [{ type: "text", text: "问题" }],
      chat("chat-a"),
      origin,
      true,
      {}
    );
    openChatWithQuote({ kind: "media", media: "video", text: "引用 B", timeSec: 3 }, source(99));
    submission.onAccepted?.();
    await Promise.resolve();
    expect(getPendingChatQuote()).toMatchObject({ text: "引用 B" });
    expect(transport.calls).toContainEqual({
      channel: "lineage:record",
      args: [
        {
          src: { kind: "pdf", id: 42 },
          dst: { kind: "chat-session", id: "chat-a" },
          relation: "discussed_in",
        },
        { toolDatabaseName: "library-a", toolDatabaseConnection: "connection-a" },
      ],
    });
  });
  it("移出页面胶囊后不注入页面上下文，也不写血缘", () => {
    const submission = preparePageChatSubmission(
      [{ type: "text", text: "独立问题" }],
      chat("chat-a"),
      source(42),
      false,
      { includeAnnotations: true }
    );
    expect(submission.turnContext).toBeNull();
    submission.onAccepted?.();
    expect(transport.calls).toEqual([]);
  });
  it("队列受理只交接引用，模型受理后才写血缘", () => {
    openChatWithQuote(
      {
        kind: "pdf",
        quote: { kind: "area", pageNumber: 2, text: "", imageUrl: "data:image/png;base64,AQ==" },
      },
      source(42)
    );
    const submission = preparePageChatSubmission([], chat("chat-a"), source(42), true, {});
    expect(submission.content.some(item => item.type === "image")).toBe(true);
    submission.onQueued?.();
    expect(getPendingChatQuote()).toBeNull();
    expect(transport.calls).toEqual([]);
    submission.onAccepted?.();
    expect(transport.calls[0]?.channel).toBe("lineage:record");
  });
  it("待发引用随原文档跨页携带，切库后拒绝引用和旧库历史入口", () => {
    openChatWithQuote(
      { kind: "pdf", quote: { kind: "selection", pageNumber: 2, text: "原文" } },
      source(42)
    );
    const submission = preparePageChatSubmission(
      [{ type: "text", text: "展开" }],
      chat("chat-a"),
      source(99),
      true,
      {}
    );
    expect(submission.turnContext).toContain('id="42"');
    setChatDatabase("library-b");
    rememberDatabaseConnection({ databaseName: "library-b", connectionId: "connection-b" });
    expect(getPendingChatQuote()).toBeNull();
    expect(() =>
      preparePageChatSubmission([], chat("chat-b"), source(42, "library-a"), true, {})
    ).toThrow("资料库已切换");
    useShellStore.setState({ assistView: null });
    openChatSessionInDock("chat-a", "library-a");
    expect(useShellStore.getState().assistView).toBeNull();
  });
});

describe("Activity 与同页抽屉的上下文归属", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  function Reader({
    context,
    active = true,
    priority = 0,
  }: {
    context: ActivePageChatContext;
    active?: boolean;
    priority?: number;
  }) {
    useActivePageChatContext(context, active, priority);
    return null;
  }
  it("隐藏旧实例不会删掉同 pageKey 的新实例，恢复后使用最新实体", async () => {
    const render = (oldVisible: boolean) =>
      createElement(
        "div",
        null,
        createElement(Activity, {
          mode: oldVisible ? "visible" : "hidden",
          children: createElement(Reader, { context: source(1) }),
        }),
        createElement(Reader, { context: source(2) })
      );
    await act(async () => root.render(render(true)));
    await act(async () => root.render(render(false)));
    expect(getActivePageChatContext("pdf-detail")?.entityId).toBe(2);
    await act(async () => root.render(createElement(Reader, { context: source(3) })));
    expect(getActivePageChatContext("pdf-detail")?.entityId).toBe(3);
  });
  it("嵌入抽屉优先登记，关闭后恢复底层页面且隐藏时撤销", async () => {
    const base = source(1);
    const drawer = source(2);
    const render = (open: boolean, visible = true) =>
      createElement(Activity, {
        mode: visible ? "visible" : "hidden",
        children: createElement(
          "div",
          null,
          createElement(Reader, { context: base }),
          createElement(Reader, { context: drawer, active: open, priority: 1 })
        ),
      });
    await act(async () => root.render(render(true)));
    expect(getActivePageChatContext("pdf-detail")?.entityId).toBe(2);
    await act(async () => root.render(render(false)));
    expect(getActivePageChatContext("pdf-detail")?.entityId).toBe(1);
    await act(async () => root.render(render(false, false)));
    expect(getActivePageChatContext("pdf-detail")).toBeNull();
    await act(async () => root.render(render(true)));
    expect(getActivePageChatContext("pdf-detail")?.entityId).toBe(2);
  });
});

it("已交给队列的引用被拒时恢复，用户取消或新引用不会被旧拒绝回执覆盖", () => {
  const origin = source(42);
  openChatWithQuote({ kind: "media", media: "audio", text: "原始引用", timeSec: 4 }, origin);
  const submission = preparePageChatSubmission(
    [{ type: "text", text: "问题" }],
    chat("a"),
    origin,
    true,
    {}
  );
  submission.onQueued?.();
  submission.onRejected?.();
  expect(getPendingChatQuote()).toMatchObject({ text: "原始引用" });
  clearPendingChatQuote();
  submission.onRejected?.();
  expect(getPendingChatQuote()).toBeNull();
  openChatWithQuote({ kind: "media", media: "audio", text: "新引用", timeSec: 6 }, origin);
  submission.onRejected?.();
  expect(getPendingChatQuote()).toMatchObject({ text: "新引用" });
});
it("旧库回执只向原连接记录，原连接失效时提交预检拒绝", async () => {
  const origin = source(42);
  const submission = preparePageChatSubmission(
    [{ type: "text", text: "问题" }],
    chat("original-chat"),
    origin,
    true,
    {}
  );
  setChatDatabase("library-b");
  rememberDatabaseConnection({ databaseName: "library-b", connectionId: "connection-b" });
  expect(await submission.beforeSend?.()).toBe(false);
  submission.onAccepted?.();
  await Promise.resolve();
  expect(transport.calls[0]).toEqual({
    channel: "lineage:record",
    args: [
      {
        src: { kind: "pdf", id: 42 },
        dst: { kind: "chat-session", id: "original-chat" },
        relation: "discussed_in",
      },
      { toolDatabaseName: "library-a", toolDatabaseConnection: "connection-a" },
    ],
  });
});

it("新对话血缘落库后立即失效来源 PDF 关联查询，不污染其他库的缓存", async () => {
  const key = ["pdf-related", "library-a", 42, "connection-a"];
  const other = ["pdf-related", "library-b", 42, "connection-b"];
  queryClient.setQueryData(key, { chats: [] });
  queryClient.setQueryData(other, { chats: [] });
  try {
    const submission = preparePageChatSubmission(
      [{ type: "text", text: "问题" }],
      chat("new-chat"),
      source(42),
      true,
      {}
    );
    submission.onAccepted?.();
    await vi.waitFor(() => expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true));
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  } finally {
    queryClient.removeQueries({ queryKey: ["pdf-related"] });
  }
});
