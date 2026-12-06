import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphOverlayApi } from "@/components/LinkGraph";
import type {
  KnowledgeEndpoint,
  KnowledgeInsightNode,
  KnowledgeInsightsPayload,
  KnowledgeInsightsPhase,
} from "@/types/knowledge-insights";

const mocks = vi.hoisted(() => ({
  data: null as KnowledgeInsightsPayload | null,
  phase: null as KnowledgeInsightsPhase | null,
  analyze: vi.fn(),
  setStatus: vi.fn(),
  discuss: vi.fn(async () => true),
  addContentLink: vi.fn(async () => true),
  removeContentLink: vi.fn(async () => true),
  writeCard: vi.fn(async () => {}),
  compose: vi.fn(async () => 99),
  deferTodo: vi.fn<
    (
      input: unknown,
      scope: unknown
    ) => Promise<{ item: { id: number }; created: boolean; previousStatus: string }>
  >(async () => ({ item: { id: 501 }, created: true, previousStatus: "open" })),
  openDock: vi.fn(async () => {}),
  dismiss: null as null | (() => void),
  preview: vi.fn(),
}));

vi.mock("../insightsQueries", () => ({
  useKnowledgeInsights: () => ({
    enabled: true,
    data: mocks.data,
    analyze: { mutateAsync: mocks.analyze },
    setStatus: {
      mutate: (input: { nodeId: number; itemId: string; status: string }) => {
        mocks.setStatus(input);
        const patch = (node: KnowledgeInsightNode | null) =>
          node && node.id === input.nodeId
            ? {
                ...node,
                result: {
                  ...node.result,
                  marks: node.result.marks.map(mark =>
                    mark.id === input.itemId ? { ...mark, status: input.status as never } : mark
                  ),
                },
              }
            : node;
        if (mocks.data)
          mocks.data = {
            ...mocks.data,
            global: patch(mocks.data.global),
            topics: mocks.data.topics.map(topic => patch(topic)!),
          };
      },
    },
  }),
  useKnowledgeInsightsPhase: () => mocks.phase,
}));
vi.mock("@/page/PageProvider", () => ({
  useOverlayDismiss: (dismiss: () => void, active: boolean) => {
    mocks.dismiss = active ? dismiss : null;
  },
}));
vi.mock("@/services/insight-chat", () => ({ discussInsight: mocks.discuss }));
vi.mock("@/commands/content-link", () => ({
  addContentLink: mocks.addContentLink,
  removeContentLink: mocks.removeContentLink,
}));
vi.mock("@/services/pattern-card", () => ({ startPatternCard: mocks.writeCard }));
vi.mock("@/services/insight-compose", () => ({ startComposeFromInsight: mocks.compose }));
vi.mock("@/services/insight-todo", () => ({
  deferInsightToTodo: mocks.deferTodo,
  undoDeferInsightTodo: vi.fn(async () => {}),
}));
vi.mock("@/features/content-dock/openInDock", () => ({
  isDockContentKind: () => true,
  openContentInDock: mocks.openDock,
}));

import { useMapInsights } from "../insights/useMapInsights";

const end = (kind: "card" | "article", id: number): KnowledgeEndpoint => ({
  ref: { kind, id },
  contentId: id,
  title: `${kind}-${id}`,
  topic: "学习方法",
  heading: "",
  block: 3,
  excerpt: "要点",
});

const node = (
  id: number,
  scope: "global" | "topic",
  marks: KnowledgeInsightNode["result"]["marks"],
  topicId: number | null = null
): KnowledgeInsightNode => ({
  id,
  scope,
  parentId: null,
  projectId: null,
  label: scope === "topic" ? "JavaScript" : "",
  topicId,
  model: "m",
  updateTime: 1,
  result: {
    lead: scope === "global" ? "版图两三句" : "主题两三句",
    marks,
    asks: [],
    growth: [1, 2, 3],
    candidates: 4,
    dismissed: [],
  },
});

const fixture = (): KnowledgeInsightsPayload => ({
  configured: true,
  running: false,
  coverage: 1,
  projects: [],
  global: node(1, "global", [
    {
      id: "g1",
      kind: "bridge",
      why: "两边都在说提取练习",
      text: "主动回想比重读记得牢",
      ends: [end("card", 1), end("article", 2)],
      status: "open",
    },
    {
      id: "g2",
      kind: "asked",
      why: "问了三次",
      text: "组播地址怎么分配",
      ends: [],
      prompts: [{ sessionId: "s1", messageId: "a", text: "组播是什么", time: 1 }],
      topicLabel: "JavaScript",
      status: "open",
    },
  ]),
  topics: [
    node(
      2,
      "topic",
      [
        {
          id: "t-old-dup",
          kind: "dup",
          why: "旧重复应被过滤",
          ends: [end("card", 3), end("article", 4)],
          status: "open",
        },
        {
          id: "t-gap",
          kind: "gap",
          why: "缺少一篇综述文章",
          text: "还缺：事件循环总纲",
          ends: [end("card", 3)],
          status: "open",
        },
      ],
      10
    ),
  ],
});

const topics = [{ id: 10, parent: -1, label: "JavaScript", colorSlot: 0, size: 5 }];

function createApi(): GraphOverlayApi {
  return {
    project: key =>
      key === "card:1"
        ? { x: 100, y: 120, r: 6 }
        : key === "article:2"
          ? { x: 260, y: 120, r: 8 }
          : { x: 180, y: 200, r: 6 },
    topicShape: id => (id === 10 ? { x: 200, y: 180, radius: 60 } : null),
    subtopicCenter: () => null,
    scale: () => 1,
    nodeLabelScale: 2,
    subtopicLabelScale: 1.5,
    subscribeFrame: () => () => {},
    flyToTopic: vi.fn(),
    flyToAll: vi.fn(),
    flyToItems: vi.fn(),
  };
}

let api: GraphOverlayApi;
let host: HTMLDivElement;
let root: Root;

function Harness({ initial }: { initial?: string }) {
  const insights = useMapInsights(topics, initial, {
    preview: mocks.preview,
  });
  return (
    <div>
      {insights.button}
      <div ref={() => insights.overlayRef(api)}>{insights.overlay}</div>
      {insights.report}
      {insights.floating}
    </div>
  );
}

const byText = (text: string) =>
  [...document.querySelectorAll("button")].find(b => b.textContent?.includes(text));
const click = (el: Element | null | undefined) =>
  act(() => {
    (el as HTMLElement | undefined)?.click();
  });
const rerender = (initial?: string) =>
  act(async () => {
    root.render(<Harness initial={initial} />);
  });

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.data = null;
  mocks.phase = null;
  vi.clearAllMocks();
  api = createApi();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await rerender();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("知识地图的洞见视图（平铺宏观清单 + 聚光灯画布）", () => {
  it("首次进入调用分析，完成后右侧一屏平铺全局与主题宏观发现，自动过滤 dup", async () => {
    mocks.analyze.mockImplementation(async () => {
      mocks.data = fixture();
      return mocks.data;
    });
    await act(async () => {
      click(byText("AI 洞见"));
    });
    await rerender();
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    // 包含全局 bridge/asked 与主题 gap，不含旧 dup，且画布无阻塞浮层
    expect(document.querySelectorAll("[data-map-finding]").length).toBe(3);
    expect(document.querySelector('[data-map-finding="t-old-dup"]')).toBeNull();
    expect(document.querySelector("[data-map-popover]")).toBeNull();
  });

  it("bridge 支持任意实体类型就地建立文档级关联；点击笔记芯片在右栏打开全文", async () => {
    mocks.data = fixture();
    await rerender();
    click(byText("AI 洞见"));
    await rerender();

    // 默认选中第一条 bridge，直接点「建立文档级关联」（card ↔ article 零跳转）
    await act(async () => {
      click(byText("建立文档级关联"));
    });
    expect(mocks.addContentLink).toHaveBeenCalledWith(
      { kind: "card", id: 1 },
      { kind: "article", id: 2 }
    );
    expect(mocks.setStatus).toHaveBeenCalledWith({
      nodeId: 1,
      itemId: "g1",
      status: "linked",
    });

    // 点笔记芯片打开右栏 ContentDock，不走旧 MapItemDrawer
    await rerender();
    click(document.querySelector('[data-map-finding="t-gap"]'));
    await rerender();
    click(byText("card-3"));
    expect(mocks.openDock).toHaveBeenCalledWith({ kind: "card", id: 3 }, { at: { block: 3 } });
  });

  it("asked 走带着对话写卡片，gap 走创作模式起草文章，并支持加入待办暂缓", async () => {
    mocks.data = fixture();
    await rerender();
    click(byText("AI 洞见"));
    await rerender();

    // 选中 asked 并点击带着对话写卡片
    click(document.querySelector('[data-map-finding="g2"]'));
    await rerender();
    click(byText("带着对话写卡片"));
    expect(mocks.writeCard).toHaveBeenCalledWith(1, expect.objectContaining({ id: "g2" }));

    // 选中 gap 并点击在创作模式起草文章
    click(document.querySelector('[data-map-finding="t-gap"]'));
    await rerender();
    click(byText("在创作模式起草文章"));
    expect(mocks.compose).toHaveBeenCalledWith(2, expect.objectContaining({ id: "t-gap" }));

    // 点击加入待办暂缓
    await act(async () => {
      click(byText("加入待办"));
    });
    expect(mocks.deferTodo).toHaveBeenCalledTimes(1);
    expect(mocks.deferTodo.mock.calls[0][0]).toMatchObject({
      identity: { source: "knowledge", id: 2 },
    });
  });

  it("点击条目时镜头聚焦涉及节点；Esc 依次取消选中与退出洞见", async () => {
    mocks.data = fixture();
    await rerender();
    click(byText("AI 洞见"));
    await rerender();
    click(document.querySelector('[data-map-finding="g1"]'));
    expect(api.flyToItems).toHaveBeenCalledWith(["card:1", "article:2"]);
    expect(mocks.dismiss).not.toBeNull();
    await act(async () => {
      mocks.dismiss?.();
    });
    expect(document.querySelector("[data-map-insights-report]")).not.toBeNull();
    await act(async () => {
      mocks.dismiss?.();
    });
    expect(document.querySelector("[data-map-insights-report]")).toBeNull();
  });
});
