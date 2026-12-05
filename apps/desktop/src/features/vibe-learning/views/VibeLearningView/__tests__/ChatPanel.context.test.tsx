import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VLResource, VLResourceCardSummary } from "@/types/vibe-learning";
import type { NotebookChatScope } from "../useNotebookChatScope";
import ChatPanel from "../ChatPanel";
import { useResourceCards } from "../useResourceCards";
import { ResourceBriefCard } from "../stage/ResourceBriefCard";

interface CapturedProps {
  customSystemPrompt: string;
  getTurnContext: () => string | null;
  composerAccessory: ReactNode;
}
type CardsResult = { success: boolean; cards: VLResourceCardSummary[]; error?: string };
type Updated = (_event: unknown, payload: { mainDbName: string; projectId: number }) => void;
const boundary = vi.hoisted(() => ({
  props: null as CapturedProps | null,
  connected: true,
  cards: vi.fn<() => Promise<CardsResult>>(),
  listeners: new Set<Updated>(),
}));
vi.mock("@/commands/vibe-learning", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands/vibe-learning")>()),
  getVLResourceCards: boundary.cards,
}));
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<typeof import("@/electron")>()),
  on: (event: string, listener: Updated) => {
    if (event === "vibe-learning-resource-updated") boundary.listeners.add(listener);
  },
  off: (event: string, listener: Updated) => {
    if (event === "vibe-learning-resource-updated") boundary.listeners.delete(listener);
  },
}));
vi.mock("@/features/vibe-learning/i18n", () => ({
  notebookTranslator: { t: (key: string) => key },
  notebookCount: (key: string) => key,
  notebookNumber: String,
  useNotebookI18n: () => undefined,
}));
vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("@/hooks/useDatabaseConnected", () => ({ default: () => boundary.connected }));
vi.mock("@/hooks/useScopedChat", () => ({
  useScopedChat: () => ({
    rows: [],
    loaded: true,
    currentChat: { id: "chat" },
    select: vi.fn(),
    newChat: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
  }),
}));
vi.mock("../useVibeLearningChat", () => ({ useVibeLearningChat: () => "notebook" }));
vi.mock("@/components/ChatDropdownSelector", () => ({ default: () => null }));
vi.mock("@/components/ChatUI", () => ({ useChatMarkdownComponents: () => ({}) }));
vi.mock("@/components/ChatSidebar/MarkdownContext", () => ({
  MarkdownProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/ChatSidebar/ChatContainer", () => ({
  default: (props: CapturedProps) => {
    boundary.props = props;
    return props.composerAccessory;
  },
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
  boundary.connected = true;
  boundary.cards.mockReset().mockResolvedValue({ success: true, cards: [] });
  boundary.listeners.clear();
  vi.useFakeTimers();
});
afterEach(async () => {
  await act(async () => root.unmount());
  expect(boundary.listeners.size).toBe(0);
  vi.useRealTimers();
  host.remove();
});
const resources: VLResource[] = [1, 2].map(id => ({
  id,
  projectId: 1,
  sortIndex: id,
  createTime: 0,
  updateTime: 0,
  name: `资料${id}`,
  originalPath: `${id}.md`,
  markdownPath: `${id}.md`,
  resourceType: "md",
  fileSize: null,
  duration: null,
  sourceType: null,
  sourceMetaInfo: null,
}));
const props = () => {
  if (!boundary.props) throw new Error("聊天尚未挂载");
  return boundary.props;
};

const scope = (items: VLResource[], selected = items.map(r => r.id)): NotebookChatScope => ({
  readyResources: items,
  selectedResources: items.filter(r => selected.includes(r.id)),
  selectedResourceIds: selected,
  isScoped: selected.length < items.length,
  isEmptySelection: selected.length === 0,
  isSelected: id => selected.includes(id),
  isReady: () => true,
  toggle: vi.fn(),
  selectAll: vi.fn(),
  clearAll: vi.fn(),
});
async function renderCards(
  mainDbName = "main.db",
  items = resources,
  selected = items.map(r => r.id),
  projectId = 1
) {
  await act(async () =>
    root.render(
      <ChatPanel
        isVisible
        projectId={projectId}
        mainDbName={mainDbName}
        title="稳定课题"
        resources={items}
        scope={scope(items, selected)}
        onCitationClick={() => undefined}
      />
    )
  );
}
function pendingCards() {
  let resolve: (result: CardsResult) => void = () => {
    throw new Error("请求尚未创建");
  };
  const promise = new Promise<CardsResult>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
const updated = (database = "main.db") => {
  for (const listener of boundary.listeners)
    listener(undefined, { mainDbName: database, projectId: 1 });
};

it("切换阅读、忽略阅读和调整范围只改变回合上下文，系统提示及回调保持稳定", async () => {
  document.body.append(host);
  const scope = (selected: number[]): NotebookChatScope => ({
    readyResources: resources,
    selectedResources: resources.filter(item => selected.includes(item.id)),
    selectedResourceIds: selected,
    isScoped: selected.length < resources.length,
    isEmptySelection: selected.length === 0,
    isSelected: id => selected.includes(id),
    isReady: () => true,
    toggle: vi.fn(),
    selectAll: vi.fn(),
    clearAll: vi.fn(),
  });
  const render = async (id: number, selected: number[]) => {
    await act(async () => {
      root.render(
        <ChatPanel
          isVisible
          projectId={1}
          mainDbName="main.db"
          title="稳定课题"
          resources={resources}
          scope={scope(selected)}
          activeReading={{ kind: "resource", id, title: `阅读${id}` }}
          onCitationClick={() => undefined}
        />
      );
    });
  };
  await render(1, [1, 2]);
  const system = props().customSystemPrompt;
  const getContext = props().getTurnContext;
  expect(getContext()).toContain("阅读1");
  await render(2, [2]);
  expect(props().customSystemPrompt).toBe(system);
  expect(props().getTurnContext).toBe(getContext);
  expect(getContext()).toContain("阅读2");
  expect(getContext()).not.toContain('"资料1"');
  const ignore = host.querySelector<HTMLButtonElement>('button[aria-label="reading.ignore"]');
  if (!ignore) throw new Error("缺少忽略阅读入口");
  await act(async () => ignore.click());
  expect(getContext()).not.toContain("当前正在阅读");
  expect(props().customSystemPrompt).toBe(system);
});

it("名片异步到达只更新选中资料的回合上下文，系统提示和回调保持不变", async () => {
  const pending = pendingCards();
  boundary.cards.mockReturnValueOnce(pending.promise);
  await renderCards("main.db", resources, [2]);
  const system = props().customSystemPrompt;
  const getContext = props().getTurnContext;
  await act(async () =>
    pending.resolve({
      success: true,
      cards: [
        { resourceId: 1, summary: "排除资料的摘要" },
        { resourceId: 2, summary: "已选择资料的摘要", keywords: ["术语"], totalChars: 5000 },
      ],
    })
  );
  expect(getContext()).toContain("已选择资料的摘要");
  expect(getContext()).not.toContain("排除资料的摘要");
  expect(props().customSystemPrompt).toBe(system);
  expect(props().getTurnContext).toBe(getContext);
});

it("宿主接管时加载和失败都不触发内部请求，刷新保留展示但不向 AI 提交旧名片", async () => {
  const first = pendingCards();
  const refresh = pendingCards();
  boundary.cards.mockReturnValueOnce(first.promise).mockReturnValueOnce(refresh.promise);
  function Owner() {
    const { cards, status } = useResourceCards("main.db", 1, "1,2", true);
    return (
      <>
        <section data-brief>
          <ResourceBriefCard
            card={cards?.get(1)}
            canGenerateCard={status === "ready"}
            onGenerateCard={() => undefined}
          />
        </section>
        <ChatPanel
          isVisible
          projectId={1}
          mainDbName="main.db"
          title="Notebook"
          resources={resources}
          scope={scope(resources)}
          resourceCardMap={status === "ready" ? cards : null}
          onCitationClick={() => undefined}
        />
      </>
    );
  }
  await act(async () => root.render(<Owner />));
  expect(boundary.cards).toHaveBeenCalledTimes(1);
  const brief = host.querySelector("[data-brief]");
  expect(brief?.querySelector("button")).toBeNull();
  await act(async () =>
    first.resolve({ success: true, cards: [{ resourceId: 1, summary: "Original summary" }] })
  );
  expect(brief?.textContent).toContain("Original summary");
  expect(props().getTurnContext()).toContain("Original summary");
  await act(async () => {
    updated();
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(boundary.cards).toHaveBeenCalledTimes(2);
  expect(brief?.textContent).toContain("Original summary");
  expect(brief?.querySelector("button:not([aria-expanded])")).toBeNull();
  expect(props().getTurnContext()).not.toContain("Original summary");
  await act(async () => refresh.resolve({ success: false, cards: [], error: "unavailable" }));
  expect(boundary.cards).toHaveBeenCalledTimes(2);
  expect(brief?.textContent).toContain("Original summary");
  expect(props().getTurnContext()).not.toContain("Original summary");
  boundary.cards.mockResolvedValueOnce({ success: true, cards: [] });
  await act(async () => {
    updated();
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(brief?.textContent).not.toContain("Original summary");
  expect(brief?.querySelector("button:not([aria-expanded])")).not.toBeNull();
});

it("跨库切换立即屏蔽旧名片，失败和迟到旧请求都不能污染新库", async () => {
  boundary.cards.mockResolvedValueOnce({
    success: true,
    cards: [{ resourceId: 1, summary: "A库摘要" }],
  });
  await renderCards("a.db");
  expect(props().getTurnContext()).toContain("A库摘要");
  const late = pendingCards();
  boundary.cards.mockReturnValueOnce(late.promise);
  await act(async () => {
    updated("a");
    await vi.advanceTimersByTimeAsync(50);
  });
  boundary.cards.mockResolvedValueOnce({ success: false, cards: [], error: "unavailable" });
  await renderCards("b.db");
  expect(props().getTurnContext()).not.toContain("A库摘要");
  await act(async () =>
    late.resolve({ success: true, cards: [{ resourceId: 1, summary: "迟到的A库摘要" }] })
  );
  expect(props().getTurnContext()).not.toContain("迟到的A库摘要");
});

it("项目变化和断开连接会立即停用原项目缓存", async () => {
  boundary.cards.mockResolvedValueOnce({
    success: true,
    cards: [{ resourceId: 1, summary: "原项目摘要" }],
  });
  await renderCards();
  expect(props().getTurnContext()).toContain("原项目摘要");
  const pending = pendingCards();
  boundary.cards.mockReturnValueOnce(pending.promise);
  await renderCards("main.db", resources, [1, 2], 2);
  expect(props().getTurnContext()).not.toContain("原项目摘要");
  await act(async () =>
    pending.resolve({ success: true, cards: [{ resourceId: 1, summary: "新项目摘要" }] })
  );
  expect(props().getTurnContext()).toContain("新项目摘要");
  boundary.connected = false;
  await renderCards("main.db", resources, [1, 2], 2);
  expect(props().getTurnContext()).not.toContain("新项目摘要");
});

it("连续更新合并刷新，更新前的在途响应不发布陈旧名片", async () => {
  const first = pendingCards();
  const next = pendingCards();
  boundary.cards.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  await renderCards();
  await act(async () => {
    for (let i = 0; i < 10; i += 1) updated();
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(boundary.cards).toHaveBeenCalledTimes(1);
  await act(async () => {
    first.resolve({ success: true, cards: [{ resourceId: 1, summary: "旧摘要" }] });
  });
  expect(props().getTurnContext()).not.toContain("旧摘要");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(boundary.cards).toHaveBeenCalledTimes(2);
  await act(async () =>
    next.resolve({ success: true, cards: [{ resourceId: 1, summary: "新摘要" }] })
  );
  expect(props().getTurnContext()).toContain("新摘要");
});

it("大量名片受回合预算限制且保留完整资料范围", async () => {
  const items = Array.from({ length: 50 }, (_, index) => ({
    ...resources[0],
    id: index + 1,
    name: `资料${index + 1}.pdf`,
  }));
  boundary.cards.mockResolvedValueOnce({
    success: true,
    cards: items.map(r => ({
      resourceId: r.id,
      summary: "摘".repeat(160),
      keywords: Array.from({ length: 6 }, (_, i) => `${i}${"词".repeat(23)}`),
      totalChars: 50000,
    })),
  });
  await renderCards("main.db", items);
  const context = props().getTurnContext();
  if (!context) throw new Error("缺少 Notebook 回合上下文");
  expect(context.length).toBeLessThanOrEqual(6000);
  expect([...context.matchAll(/resourceId: (\d+)/g)].map(match => Number(match[1]))).toEqual(
    items.map(item => item.id)
  );
});
