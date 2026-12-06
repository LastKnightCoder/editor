import { act, Activity, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginEntityRecord } from "@/types/plugin-entities";

const mocks = vi.hoisted(() => ({
  outputs: vi.fn<() => Promise<PluginEntityRecord[]>>(),
  resources: vi.fn(),
  listeners: new Map<
    string,
    (event: unknown, payload: { databaseName: string; projectId: number }) => void
  >(),
}));
vi.mock("@/electron", () => ({
  on: (name: string, listener: never) => mocks.listeners.set(name, listener),
  off: (name: string, listener: never) => {
    if (mocks.listeners.get(name) === listener) mocks.listeners.delete(name);
  },
}));
vi.mock("@/commands/plugin-entities", () => ({ listNotebookPluginOutputs: mocks.outputs }));
vi.mock("@/commands/vibe-learning-project", () => ({
  getVibeLearningProject: async () => ({ id: 7, title: "分布式" }),
  recordVibeLearningProjectOpen: async () => undefined,
}));
vi.mock("@/commands/vibe-learning", () => ({
  getVLNotesByProjectId: async () => [],
  getVLResourcesByProjectId: mocks.resources,
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (state: unknown) => unknown) =>
    select({ setting: { database: { active: "a" } } }),
}));
vi.mock("@/hooks/useDatabaseChangeEffect", () => ({
  useDatabaseChangeEffect: (effect: () => void) => {
    const callback = useRef(effect);
    useEffect(() => callback.current(), []);
  },
}));
vi.mock("@/hooks/useDockResize", () => ({
  DOCK_CHAT_MIN: 360,
  clampDockChatWidth: (width: number) => width,
  useDockResize: () => vi.fn(),
}));
vi.mock("@tau/ui", () => ({
  cn: () => "",
  toast: { error: vi.fn() },
  ResizableAndHideableSidebar: ({ children }: { children: ReactNode }) => children,
  FadeScroll: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../views/VibeLearningView/ChatPanel", () => ({ default: () => null }));
vi.mock("../views/VibeLearningView/AddResourceModal", () => ({ default: () => null }));
vi.mock("../views/VibeLearningView/search/NotebookSearchDialog", () => ({
  NotebookSearchDialog: ({ open }: { open: boolean }) => (
    <span data-notebook-search-open={String(open)} />
  ),
}));
vi.mock("../views/VibeLearningView/generate", () => ({ default: () => null }));
vi.mock("../views/VibeLearningView/tree/ResourceGroup", () => ({ ResourceGroup: () => null }));
vi.mock("../views/VibeLearningView/tree/SourceRow", () => ({ SourceRow: () => null }));
vi.mock("../views/VibeLearningView/tree/OutputGroup", () => ({ OutputGroup: () => null }));
vi.mock("../views/VibeLearningView/stage/ResourceStage", () => ({ ResourceStage: () => null }));
vi.mock("../views/VibeLearningView/stage/NoteEditorView", () => ({ default: () => null }));
vi.mock("../views/VibeLearningView/resourceKinds", () => ({
  canOpenInStage: () => false,
  openResourceExternally: vi.fn(),
}));
vi.mock("../views/VibeLearningView/stage/PluginOutputStage", () => ({
  PluginOutputStage: ({ entity }: { entity: PluginEntityRecord }) => (
    <output>{entity.title}</output>
  ),
}));
vi.mock("../views/VibeLearningView/stage/TaskStage", () => ({
  TaskStage: ({ task }: { task: { status: string } }) => <output>{task.status}</output>,
}));

import VibeLearningView from "../views/VibeLearningView";
import { useNotebookUpdates } from "../queries";
import { useVLTaskStore, type VLTask } from "../views/VibeLearningView/tasks/store";
import { setChatDatabase } from "@/services/chatDatabase";

let client: QueryClient;
let root: Root;
let container: HTMLDivElement;
let complete: (outputs: PluginEntityRecord[]) => void;
const selectionKey = "vibe-learning-opened-a-7";
const readSelection = () => JSON.parse(localStorage.getItem(selectionKey) ?? "null");
const entity = {
  id: 81,
  pluginId: "tau.podcast",
  kind: "episode",
  title: "Raft 播客",
} as PluginEntityRecord;

beforeEach(() => {
  mocks.resources.mockResolvedValue([]);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(selectionKey, JSON.stringify({ kind: "plugin-output", id: 81 }));
  setChatDatabase("a");
  useVLTaskStore.setState({ tasks: {}, productVersion: {}, openRequest: null });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.outputs.mockReset().mockImplementation(
    () =>
      new Promise(resolve => {
        complete = resolve;
      })
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  useVLTaskStore.setState({ tasks: {}, productVersion: {}, openRequest: null });
  setChatDatabase("");
  localStorage.clear();
});

async function mount() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <VibeLearningView projectId={7} />
      </QueryClientProvider>
    )
  );
}
async function waitFor(check: () => void) {
  await act(async () => {
    await vi.waitFor(check);
  });
}

it("通知请求的资料在列表加载后打开，未转换的失败文档也保留在阅读区", async () => {
  mocks.resources.mockResolvedValue([
    {
      id: 11,
      projectId: 7,
      name: "encrypted.pdf",
      resourceType: "pdf",
      sourceType: "local",
      originalPath: "/encrypted.pdf",
      markdownPath: null,
    },
  ]);
  const consumed = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <VibeLearningView projectId={7} requestedResourceId={11} onResourceOpened={consumed} />
      </QueryClientProvider>
    )
  );
  await waitFor(() => expect(readSelection()).toEqual({ kind: "resource", id: 11 }));
  expect(consumed).toHaveBeenCalledOnce();
});

it("产物查询迟到时保留选择，加载成功后恢复阅读区；已确认删除时才清除选择", async () => {
  await mount();
  expect(readSelection()).toEqual({
    kind: "plugin-output",
    id: 81,
  });
  await act(async () => complete([entity]));
  await waitFor(() => expect(container.textContent).toContain("Raft 播客"));
  mocks.outputs.mockResolvedValueOnce([]);
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["vibe-learning", "plugin-outputs"] });
  });
  await waitFor(() => expect(readSelection()).toBeNull());
});

it("列表刷新尚未拿到产物时仍能查看任务，取消删除产物后保留任务供重试", async () => {
  useVLTaskStore.getState().put({
    id: "task",
    databaseName: "a",
    projectId: 7,
    kind: "plugin",
    title: "播客脚本",
    plugin: { pluginId: "tau.podcast", kind: "episode", entityId: 81, label: "播客" },
    status: "running",
    phase: "分析资料",
    startedAt: 1,
    turns: [],
    output: "",
    outputTokens: 0,
    resourceNames: [],
  } satisfies VLTask);
  await mount();
  await waitFor(() => expect(container.textContent).toContain("running"));
  await act(async () => {
    complete([]);
    useVLTaskStore.getState().patch("task", { status: "cancelled" });
  });
  await waitFor(() => expect(container.textContent).toContain("cancelled"));
  expect(readSelection()).toEqual({
    kind: "plugin-output",
    id: 81,
  });
});

it("外部导入按资料库和 Notebook 刷新资料，同时失效列表缓存", async () => {
  function Probe() {
    const [version, setVersion] = useState(0);
    const refresh = useRef(() => setVersion(value => value + 1));
    useNotebookUpdates(7, refresh.current);
    return <output>{version}</output>;
  }
  client.setQueryData(["vibe-learning", "list"], [{ id: 7 }]);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>
    )
  );
  const update = mocks.listeners.get("vibe-learning:updated");
  if (!update) throw new Error("未订阅 Notebook 导入事件");
  await act(async () => update(null, { databaseName: "other.db", projectId: 7 }));
  expect(client.getQueryState(["vibe-learning", "list"])?.isInvalidated).toBe(false);
  await act(async () => update(null, { databaseName: "a.db", projectId: 8 }));
  expect(client.getQueryState(["vibe-learning", "list"])?.isInvalidated).toBe(true);
  expect(container.querySelector("output")?.value).toBe("0");
  await act(async () => update(null, { databaseName: "a.db", projectId: 7 }));
  expect(container.querySelector("output")?.value).toBe("1");
});

it("搜索快捷键尊重组合输入、模态和 Activity 隐藏态", async () => {
  mocks.resources.mockResolvedValue([
    { id: 1, projectId: 7, name: "source.md", resourceType: "md", markdownPath: "source.md" },
  ]);
  const show = async (mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Activity mode={mode}>
            <VibeLearningView projectId={7} />
          </Activity>
        </QueryClientProvider>
      )
    );
  const shortcut = async (options: KeyboardEventInit = {}) =>
    act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
          ...options,
        })
      )
    );
  await show("visible");
  await waitFor(() =>
    expect(container.querySelector("[data-notebook-search-open]")).not.toBeNull()
  );
  await shortcut({ isComposing: true });
  expect(
    container
      .querySelector("[data-notebook-search-open]")
      ?.getAttribute("data-notebook-search-open")
  ).toBe("false");
  const modal = document.createElement("div");
  modal.setAttribute("aria-modal", "true");
  modal.dataset.state = "open";
  document.body.append(modal);
  await shortcut();
  modal.remove();
  expect(
    container
      .querySelector("[data-notebook-search-open]")
      ?.getAttribute("data-notebook-search-open")
  ).toBe("false");
  await show("hidden");
  await shortcut();
  await show("visible");
  expect(
    container
      .querySelector("[data-notebook-search-open]")
      ?.getAttribute("data-notebook-search-open")
  ).toBe("false");
  await shortcut();
  expect(
    container
      .querySelector("[data-notebook-search-open]")
      ?.getAttribute("data-notebook-search-open")
  ).toBe("true");
});
