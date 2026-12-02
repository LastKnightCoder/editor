import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type ProjectItem } from "@/types";
import { exportPdfWithDialog, getProjectItemById } from "@/commands";
import { defaultProjectItemEventBus } from "@/utils/event-bus";
import ProjectContext from "../../../ProjectContext";
import { ProjectItemActionsProvider, useProjectItemActions } from "../ProjectItemActionsProvider";

vi.mock("electron");
vi.mock("@/page/PageProvider", () => ({ usePage: () => ({ navigator: { push: vi.fn() } }) }));
vi.mock("@/commands/workspace-preferences", () => ({
  getWorkspacePreferences: async () => ({ disabledFeatures: [] }),
  saveWorkspacePreferences: vi.fn(),
}));
vi.mock("@/commands", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands")>()),
  getProjectItemById: vi.fn(async (id: number) => item(id)),
  exportPdfWithDialog: vi.fn(async () => ({ canceled: false, filePath: "test.pdf", warnings: [] })),
}));
vi.mock("@/services/content-transfer", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/content-transfer")>()),
  readContentForExport: async (content: ProjectItem["content"]) => ({ content }),
}));
vi.mock("@/utils/pdf-html-builder", async importOriginal => ({
  ...(await importOriginal<typeof import("@/utils/pdf-html-builder")>()),
  buildPdfHtml: async () => ({ html: "<p>正文</p>", styles: "" }),
  processCodeBlocks: (html: string) => html,
}));
function item(id: number): ProjectItem {
  return {
    id,
    title: `文档 ${id}`,
    content: [],
    count: 0,
    contentId: id + 100,
    createTime: 1,
    updateTime: 1,
    children: [],
    parents: [],
    projects: [7],
    refType: "",
    refId: 0,
    whiteboardContentId: 0,
    projectItemType: EProjectItemType.Document,
  };
}
function Request({ id }: { id: number }) {
  const { handleMoreMenuClick } = useProjectItemActions({
    projectId: 7,
    projectItem: item(id),
    scopeId: `${id}@0`,
    parentProjectItemId: 7,
    isRoot: true,
  });
  return <button data-request={id} onClick={() => handleMoreMenuClick("export-pdf")} />;
}
function Harness({ active = 1 }: { active?: number }) {
  return (
    <ProjectContext.Provider value={{ projectId: 7, itemId: active }}>
      <ProjectItemActionsProvider>
        <Request id={1} />
        <Request id={2} />
      </ProjectItemActionsProvider>
    </ProjectContext.Provider>
  );
}
let root: Root, host: HTMLDivElement, client: QueryClient;
async function flush(ms = 50) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}
async function request(id: number) {
  await act(async () => host.querySelector<HTMLButtonElement>(`[data-request="${id}"]`)!.click());
  await flush();
}
const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!;
async function exportPdf() {
  const buttons = dialog().querySelectorAll<HTMLButtonElement>("button");
  await act(async () => buttons[buttons.length - 1].click());
  await flush();
}
beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    )
  );
  await flush();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  defaultProjectItemEventBus.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("弹窗打开后切换当前笔记，导出目标仍是最初请求的笔记", async () => {
  await request(1);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness active={2} />
      </QueryClientProvider>
    )
  );
  await exportPdf();
  expect(exportPdfWithDialog).toHaveBeenCalledTimes(1);
  expect(vi.mocked(exportPdfWithDialog).mock.calls[0][0].metadata.title).toBe("文档 1");
});

it("跨笔记打开等待前一个弹窗退场，各笔记保留自己的 PDF 设置", async () => {
  await request(1);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    for (const input of dialog().querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')) {
      setter.call(input, "33");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await exportPdf();
  expect(vi.mocked(exportPdfWithDialog).mock.calls[0][0].options.margins).toEqual({
    top: 33,
    bottom: 33,
    left: 33,
    right: 33,
  });
  await request(2);
  await flush(250);
  await exportPdf();
  expect(vi.mocked(exportPdfWithDialog).mock.calls[1][0].metadata.title).toBe("文档 2");
  expect(vi.mocked(exportPdfWithDialog).mock.calls[1][0].options.margins).toEqual({
    top: 20,
    bottom: 20,
    left: 15,
    right: 15,
  });
  await flush(250);
  await request(1);
  await exportPdf();
  expect(vi.mocked(exportPdfWithDialog).mock.calls[2][0].options.margins).toEqual({
    top: 33,
    bottom: 33,
    left: 33,
    right: 33,
  });
});

it("新目标读取在旧弹窗关闭之后才返回时仍会打开，不丢弃用户动作", async () => {
  await request(1);
  await exportPdf();
  let finish: (value: ProjectItem) => void = () => undefined;
  vi.mocked(getProjectItemById).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await request(2);
  await flush(250);
  expect(dialog()).toBeNull();
  await act(async () => finish(item(2)));
  await flush();
  await exportPdf();
  expect(vi.mocked(exportPdfWithDialog).mock.calls[1][0].metadata.title).toBe("文档 2");
});
