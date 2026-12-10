import { beforeEach, expect, it, vi } from "vitest";
import { Role } from "@tau/shared/chat-core";
import {
  buildMessage,
  createChat,
  listRecentChats,
  regenerateLast,
  releaseChatLibrary,
  sendMessage,
  useChatStore,
} from "../chatController";
import { selectActiveChatActivity, type ChatState } from "../chatStore";
import { getQueryClient } from "../../../router/query/PageQueryProvider";
import type { MobileAiService } from "../../ai";

const service = vi.hoisted(() => ({
  tools: { list: vi.fn() },
  sessions: {
    create: vi.fn(async () => ({ row: { title: "已有对话" }, messages: [], revision: "r1" })),
    editHistory: vi.fn(async () => ({ revision: "r2" })),
    list: vi.fn(),
    get: vi.fn(),
  },
  runs: {
    start: vi.fn(async () => undefined),
    subscribe: vi.fn<MobileAiService["runs"]["subscribe"]>(() => () => undefined),
  },
}));
vi.mock("../../ai", () => ({ getMobileAiService: () => service }));
vi.mock("../hostTools", () => ({
  registerHostCapabilities: () => ({ toolIds: ["host:read"], dispose: vi.fn() }),
}));

beforeEach(async () => {
  await releaseChatLibrary("one.db");
  vi.clearAllMocks();
  service.tools.list.mockReturnValue([]);
  useChatStore.setState({ chats: {} });
  getQueryClient().clear();
  await createChat("one.db", "chat-1", { providerId: "provider", modelId: "model" });
});

it("最近对话跨过其他作用域的记录，凑满所需条目后停止分页", async () => {
  service.sessions.list
    .mockResolvedValueOnce({
      items: [{ id: "plugin-1", scope: "plugin:notes" }],
      nextOffset: 30,
      hasMore: true,
    })
    .mockResolvedValueOnce({
      items: [
        { id: "main-1", scope: "main-chat" },
        { id: "plugin-2", scope: "plugin:notes" },
        { id: "content-1", scope: "content-chat" },
      ],
      nextOffset: 60,
      hasMore: true,
    })
    .mockResolvedValueOnce({
      items: [
        { id: "main-2", scope: "main-chat" },
        { id: "main-3", scope: "main-chat" },
      ],
      nextOffset: 90,
      hasMore: true,
    });

  expect((await listRecentChats("one.db")).map(item => item.id)).toEqual([
    "main-1",
    "content-1",
    "main-2",
  ]);
  expect(service.sessions.list.mock.calls.map(([, filter]) => filter.offset)).toEqual([0, 30, 60]);
});

it("目录分页游标未前进时明确失败，避免空页无限循环", async () => {
  service.sessions.list.mockResolvedValue({ items: [], nextOffset: 0, hasMore: true });
  await expect(listRecentChats("one.db")).rejects.toThrow("对话记录分页未前进");
});

it("后台生成落盘后使当前库列表失效，保留其他库缓存", async () => {
  const client = getQueryClient();
  const recentKey = ["aiChat", "recent", "one.db"];
  const historyKey = ["aiChat", "history", "one.db"];
  const otherKey = ["aiChat", "recent", "two.db"];
  client.setQueryData(recentKey, []);
  client.setQueryData(historyKey, []);
  client.setQueryData(otherKey, []);
  service.sessions.get.mockResolvedValue({
    row: { title: "已有对话" },
    messages: [],
    revision: "r2",
  });

  await sendMessage("chat-1", "查找笔记");
  const subscription = service.runs.subscribe.mock.calls.at(-1);
  if (!subscription) throw new Error("运行未登记订阅");
  const [runId, notify] = subscription;
  notify({
    runId,
    seq: 1,
    session: { databaseName: "one.db", sessionId: "chat-1" },
    event: {
      type: "settled",
      result: {
        runId,
        session: { databaseName: "one.db", sessionId: "chat-1" },
        outcome: "completed",
        messages: [],
        committedRevision: "r2",
      },
    },
  });

  expect(client.getQueryState(recentKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(historyKey)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherKey)?.isInvalidated).toBe(false);
});

it("每轮读取本库当前工具，插件新增和停用立即反映到聊天请求", async () => {
  service.tools.list.mockReturnValue([{ id: "host:read" }, { id: "plugin:notes:lookup" }]);
  await sendMessage("chat-1", "查找笔记");
  expect(service.tools.list).toHaveBeenCalledWith({ databaseName: "one.db" });
  expect(service.runs.start).toHaveBeenLastCalledWith(
    expect.objectContaining({
      toolIds: ["host:read", "plugin:notes:lookup"],
    })
  );
  useChatStore.getState().patch("chat-1", { runId: null });
  service.tools.list.mockReturnValue([{ id: "plugin:calendar:lookup" }]);
  await sendMessage("chat-1", "再查日程");
  expect(service.runs.start).toHaveBeenLastCalledWith(
    expect.objectContaining({
      toolIds: ["host:read", "plugin:calendar:lookup"],
    })
  );
});

it("手动 Skill 绑定消息并进入运行，历史重新生成仍携带原选择", async () => {
  const input = { text: "整理周报", skillIds: ["notes:weekly", "notes:weekly"] };
  await sendMessage("chat-1", input);
  expect(service.runs.start).toHaveBeenLastCalledWith(
    expect.objectContaining({
      skillIds: ["notes:weekly"],
      message: [{ type: "text", text: "整理周报", skills: ["notes:weekly"] }],
    })
  );
  useChatStore.getState().patch("chat-1", {
    runId: null,
    messages: [{ role: Role.User, content: buildMessage(input), piEntryIds: ["user-entry"] }],
  });
  await regenerateLast("chat-1");
  expect(service.sessions.editHistory).toHaveBeenCalledWith(
    { databaseName: "one.db", sessionId: "chat-1" },
    "r1",
    { kind: "rewind", entryId: "user-entry" }
  );
  expect(service.runs.start).toHaveBeenLastCalledWith(
    expect.objectContaining({
      expectedRevision: "r2",
      skillIds: ["notes:weekly"],
    })
  );
});

it("纯图片的手动 Skill 保留在展示消息中，不改变图片输入", () => {
  expect(
    buildMessage({ text: "", images: ["data:image/png;base64,AA=="], skillIds: ["notes:vision"] })
  ).toEqual([
    { type: "image", image: "data:image/png;base64,AA==" },
    { type: "text", text: "", skills: ["notes:vision"] },
  ]);
});

it("内置 Skill 的历史标识与桌面一致，运行时恢复来源限定", async () => {
  await sendMessage("chat-1", { text: "查数据库", skillIds: ["internal:database-schema"] });
  expect(service.runs.start).toHaveBeenLastCalledWith(
    expect.objectContaining({
      message: [{ type: "text", text: "查数据库", skills: ["database-schema"] }],
      skillIds: ["internal:database-schema"],
    })
  );
});

it("活跃对话摘要只看当前库并按待审批 > 提问 > 生成中排序", () => {
  const base = (overrides: Partial<ChatState>): ChatState => ({
    sessionId: "s",
    databaseName: "one.db",
    title: "对话",
    revision: "r1",
    messages: [],
    runId: null,
    status: "idle",
    approvals: [],
    questions: [],
    error: null,
    model: null,
    ...overrides,
  });
  const chats: Record<string, ChatState> = {
    other: base({ sessionId: "other", databaseName: "two.db", runId: "r0", title: "其他库" }),
    idle: base({ sessionId: "idle", title: "空闲" }),
    running: base({ sessionId: "running", runId: "r1", title: "生成中" }),
    question: base({
      sessionId: "question",
      runId: "r2",
      title: "提问中",
      questions: [{} as ChatState["questions"][number]],
    }),
    approval: base({
      sessionId: "approval",
      runId: "r3",
      title: "待审批",
      approvals: [{} as ChatState["approvals"][number]],
    }),
  };
  expect(selectActiveChatActivity(chats, "one.db")).toEqual({
    sessionId: "approval",
    title: "待审批",
    kind: "approval",
    activeCount: 3,
  });
  const withoutApproval = { ...chats };
  delete withoutApproval.approval;
  expect(selectActiveChatActivity(withoutApproval, "one.db")).toEqual({
    sessionId: "question",
    title: "提问中",
    kind: "question",
    activeCount: 2,
  });
  expect(selectActiveChatActivity(chats, "two.db")).toEqual({
    sessionId: "other",
    title: "其他库",
    kind: "running",
    activeCount: 1,
  });
  expect(selectActiveChatActivity(chats, "")).toBeNull();
});
