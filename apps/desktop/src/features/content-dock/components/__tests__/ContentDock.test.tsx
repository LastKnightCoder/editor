import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Descendant } from "slate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useShellStore } from "@/app/shellStore";
import type { IArticle } from "@/types";
import { defaultArticleEventBus } from "@/utils/event-bus";
import {
  DOCK_CONTENT_DRIVERS,
  type DockContentKind,
} from "@/features/editor-window/documentDrivers";
import { ContentDock } from "../ContentDock";

vi.mock("@/components/ContentEditor", () => ({ default: () => null }));
vi.mock("@/components/AddTag", () => ({ default: () => null }));
vi.mock("@/components/CollaborativeTitle", () => ({ CollaborativeTitleField: () => null }));
vi.mock("@/hooks/useContentSession", () => ({ default: () => ({ entry: undefined }) }));
vi.mock("@/hooks/useCollaborationDocument", () => ({ default: () => ({ frozen: false }) }));
vi.mock("@/page/PageProvider", () => ({ useOverlayDismiss: () => undefined }));
vi.mock("@/features/pdfs/reader/pdfRelated", () => ({ invalidatePdfRelated: vi.fn() }));
vi.mock("@/editor-extensions", () => ({ createProjectCardListExtension: () => [] }));

const content: Descendant[] = [
  { type: "paragraph", children: [{ type: "formatted", text: "正文开头" }] },
];
const entities = {
  card: {
    id: 1,
    contentId: 11,
    content,
    aiTitle: "卡片标题",
    tags: [],
    create_time: 1,
    update_time: 1,
  },
  article: {
    id: 1,
    contentId: 11,
    content,
    title: "文章标题",
    tags: [],
    create_time: 1,
    update_time: 1,
  },
  "project-item": {
    id: 1,
    contentId: 11,
    content,
    title: "项目文档标题",
    createTime: 1,
    updateTime: 1,
  },
  "diary-moment": { id: 1, contentId: 11, content, tags: [], createTime: 1, updateTime: 1 },
};
const initial = useShellStore.getState();
const storageKey = useShellStore.persist.getOptions().name;
const originalStorage = storageKey ? localStorage.getItem(storageKey) : null;
let host: HTMLDivElement;
let root: Root;

function Harness() {
  const entry = useShellStore(state => state.assistStack.at(-1));
  if (!entry) return null;
  return (
    <ContentDock
      entry={entry}
      open
      onClose={() => useShellStore.getState().hideAssist()}
      update={patch => useShellStore.getState().updateAssistEntry(entry.key, patch)}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  useShellStore.setState({ assistStack: [], assistView: null, assistExpanded: false });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useShellStore.setState(initial);
  if (storageKey) {
    if (originalStorage === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, originalStorage);
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function open(kind: DockContentKind) {
  // 只替换持久化边界，保留真实驱动转换、文档 hook 与辅助栏状态通知链。
  vi.spyOn(DOCK_CONTENT_DRIVERS[kind], "load").mockResolvedValue(entities[kind]);
  useShellStore.getState().showAssist("content", { view: "content", params: { kind, id: 1 } });
  await act(async () => root.render(<Harness />));
}

it.each([
  ["card", "卡片标题"],
  ["article", "文章标题"],
  ["project-item", "项目文档标题"],
  ["diary-moment", "正文开头"],
] as const)("打开 %s 后标题同步能够收敛，无关重渲染不再回写", async (kind, title) => {
  // 事故回归：正文对象每次渲染都是新引用，打开右栏后曾触发 React #185。
  await open(kind);
  expect(useShellStore.getState().assistStack.at(-1)?.label).toBe(title);

  const update = vi.spyOn(useShellStore.getState(), "updateAssistEntry");
  await act(async () => useShellStore.getState().setAssistExpanded(true));
  await act(async () => root.render(<Harness />));
  expect(update).not.toHaveBeenCalled();
});

it("收到真实改名通知后更新返回名称，非标题元数据更新不触发标题回写", async () => {
  await open("article");
  const publisher = defaultArticleEventBus.createEditor();
  const changed: IArticle = {
    ...entities.article,
    title: "另一处修改的标题",
    author: "",
    links: [],
    bannerBg: "",
    isTop: false,
    isDelete: false,
    count: 0,
  };
  await act(async () => publisher.publishArticleEvent("article:updated", changed));
  expect(useShellStore.getState().assistStack.at(-1)?.label).toBe(changed.title);

  const update = vi.spyOn(useShellStore.getState(), "updateAssistEntry");
  await act(async () =>
    publisher.publishArticleEvent("article:updated", { ...changed, tags: ["新标签"] })
  );
  expect(update).not.toHaveBeenCalled();
});
