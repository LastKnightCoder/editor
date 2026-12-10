import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EProjectItemType, type Project, type ProjectItem } from "@/types";
import { toast } from "@tau/ui";
import {
  exportPdfWithDialog,
  getProjectItemById,
  removeRootProjectItem,
  removeChildProjectItem,
} from "@/commands";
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
  removeRootProjectItem: vi.fn(),
  removeChildProjectItem: vi.fn(),
}));
vi.mock("@/commands/video-source", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands/video-source")>()),
  getVideoDeleteImpact: async () => ({ retainedContents: 0, sharedNotes: 0, references: 0 }),
}));
vi.mock("@/services/content-transfer", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/content-transfer")>()),
  readContentForExport: async (content: ProjectItem["content"]) => ({ content }),
}));
vi.mock("@/utils/pdf-html-builder", async importOriginal => ({
  ...(await importOriginal<typeof import("@/utils/pdf-html-builder")>()),
  buildPdfHtml: async () => ({ html: "<p>正文</p>", styles: "", warnings: [] }),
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
function Request({
  id,
  action,
  isRoot,
  reloadTree,
}: {
  id: number;
  action: string;
  isRoot: boolean;
  reloadTree?: () => Promise<void>;
}) {
  const { handleMoreMenuClick } = useProjectItemActions({
    projectId: 7,
    projectItem: item(id),
    scopeId: `${id}@0`,
    parentProjectItemId: 7,
    isRoot,
    reloadTree,
  });
  return <button data-request={id} onClick={() => handleMoreMenuClick(action)} />;
}
function Harness({
  active = 1,
  action = "export-pdf",
  isRoot = true,
  reloadTree,
}: {
  active?: number;
  action?: string;
  isRoot?: boolean;
  reloadTree?: () => Promise<void>;
}) {
  return (
    <ProjectContext.Provider value={{ projectId: 7, itemId: active }}>
      <ProjectItemActionsProvider>
        <Request id={1} action={action} isRoot={isRoot} reloadTree={reloadTree} />
        <Request id={2} action={action} isRoot={isRoot} reloadTree={reloadTree} />
      </ProjectItemActionsProvider>
    </ProjectContext.Provider>
  );
}
let root: Root, host: HTMLDivElement, client: QueryClient;
let remaining: Set<number>;
const project = (): Project => ({
  id: 7,
  title: "项目",
  desc: [],
  children: [...remaining],
  createTime: 1,
  updateTime: 1,
  archived: false,
  pinned: false,
});
const removeRoot = async (
  _projectId: number,
  id: number
): ReturnType<typeof removeRootProjectItem> => {
  remaining.delete(id);
  return [project(), item(id)];
};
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
  remaining = new Set([1, 2]);
  vi.mocked(removeRootProjectItem).mockReset().mockImplementation(removeRoot);
  vi.mocked(removeChildProjectItem)
    .mockReset()
    .mockImplementation(async (_projectId, parentId, id) => {
      remaining.delete(id);
      return [item(parentId), item(id)];
    });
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
  vi.restoreAllMocks();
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

async function openRemoval(isRoot = true, reloadTree?: () => Promise<void>) {
  vi.mocked(getProjectItemById).mockResolvedValueOnce({
    ...item(1),
    projectItemType: EProjectItemType.Pdf,
    contentId: 0,
    refType: "pdf",
    refId: 101,
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Harness action="remove" isRoot={isRoot} reloadTree={reloadTree} />
      </QueryClientProvider>
    )
  );
  await request(1);
  await flush();
  return dialog();
}

async function confirmRemoval() {
  const buttons = dialog().querySelectorAll<HTMLButtonElement>("button");
  await act(async () => buttons[buttons.length - 1].click());
  await flush(250);
}

// 项目菜单曾在删除命令完成前关闭弹窗，异常被确认组件接住后用户既看不到错误，也无法原地重试。
it("删除等待期间保留并锁定确认弹窗，命令成功后才关闭", async () => {
  const pending = Promise.withResolvers<void>();
  vi.mocked(removeRootProjectItem).mockImplementationOnce(async (...args) => {
    await pending.promise;
    return removeRoot(args[0], args[1]);
  });
  const confirmation = await openRemoval();
  await confirmRemoval();
  expect(dialog()).toBe(confirmation);
  expect(
    [...confirmation.querySelectorAll<HTMLButtonElement>("button")].every(button => button.disabled)
  ).toBe(true);
  expect(remaining.has(1)).toBe(true);
  await act(async () => pending.resolve());
  await flush(250);
  expect(dialog()).toBeNull();
  expect(remaining.has(1)).toBe(false);
});

it.each([true, false])("删除失败提示错误并保留弹窗，重试成功后关闭：根条目=%s", async isRoot => {
  const feedback = vi.spyOn(toast, "error").mockImplementation(() => 1);
  const command = isRoot ? vi.mocked(removeRootProjectItem) : vi.mocked(removeChildProjectItem);
  command.mockRejectedValueOnce(new Error("fixture unavailable"));
  const confirmation = await openRemoval(isRoot);
  await confirmRemoval();
  expect(dialog()).toBe(confirmation);
  expect(remaining.has(1)).toBe(true);
  expect(feedback).toHaveBeenCalledTimes(1);
  await confirmRemoval();
  expect(remaining.has(1)).toBe(false);
  expect(dialog()).toBeNull();
});

it("移除返回空结果时提示失败，不把未执行的删除当成成功", async () => {
  const feedback = vi.spyOn(toast, "error").mockImplementation(() => 1);
  vi.mocked(removeRootProjectItem).mockResolvedValueOnce(null);
  const confirmation = await openRemoval();
  await confirmRemoval();
  expect(dialog()).toBe(confirmation);
  expect(remaining.has(1)).toBe(true);
  expect(feedback).toHaveBeenCalledTimes(1);
});

it("数据库已移除但目录刷新失败时告知刷新问题并结束确认", async () => {
  const feedback = vi.spyOn(toast, "error").mockImplementation(() => 1);
  await openRemoval(true, async () => {
    throw new Error("fixture refresh failed");
  });
  await confirmRemoval();
  expect(remaining.has(1)).toBe(false);
  expect(dialog()).toBeNull();
  expect(feedback).toHaveBeenCalledTimes(1);
});
