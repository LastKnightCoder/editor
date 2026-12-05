import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EProjectItemType } from "@/types/project";
import InsertNoteToTreeModal from "..";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { readingTranslator } from "../../reading.i18n";
import useSettingStore from "@/stores/useSettingStore";
import { currentCommandScope, rememberDatabaseConnection } from "@/services/command-context";

(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const commandMocks = vi.hoisted(() => ({
  getProjectList: vi.fn(),
  addRootProjectItem: vi.fn(),
  addChildProjectItem: vi.fn(),
  createSharedProjectItemFromContent: vi.fn(),
  getProjectItemsByIds: vi.fn(),
  getContentById: vi.fn(),
  recordLineage: vi.fn(),
}));

vi.mock("@/commands/project", () => ({
  getProjectList: commandMocks.getProjectList,
  addRootProjectItem: commandMocks.addRootProjectItem,
  addChildProjectItem: commandMocks.addChildProjectItem,
  createSharedProjectItemFromContent: commandMocks.createSharedProjectItemFromContent,
  getProjectItemsByIds: commandMocks.getProjectItemsByIds,
}));

vi.mock("@/commands/lineage", () => ({
  recordLineage: commandMocks.recordLineage,
}));

vi.mock("@/commands", () => ({
  getContentById: commandMocks.getContentById,
}));

vi.mock("@/electron", () => ({
  invoke: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  platform: "web",
}));

const mount = async (node: ReactNode) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(node);
  });

  return { root, container };
};

const unmount = async (root: Root, container: HTMLElement) => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
};

const flush = async () => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

describe("InsertNoteToTreeModal", () => {
  const initialSettings = useSettingStore.getState().setting;
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
    useSettingStore.setState({
      setting: {
        ...initialSettings,
        database: { ...initialSettings.database, active: "project-test" },
      },
    });
    rememberDatabaseConnection({
      databaseName: "project-test",
      connectionId: "project-connection",
    });
    commandMocks.getProjectList.mockResolvedValue([
      {
        id: 1,
        title: "项目",
        archived: false,
        children: [],
        createTime: 1,
        updateTime: 1,
        desc: [],
        pinned: false,
      },
    ]);
    commandMocks.getProjectItemsByIds.mockResolvedValue([]);
    commandMocks.getContentById.mockResolvedValue({ content: [{ type: "paragraph" }] });
    commandMocks.addRootProjectItem.mockResolvedValue([
      { id: 1, title: "项目" },
      { id: 22, title: "渲染笔记" },
    ]);
  });
  afterEach(() => useSettingStore.setState({ setting: initialSettings }));

  it("复制模式保留换语前的插入位置，按来源正文创建并记谱系 derived", async () => {
    const onSuccess = vi.fn();
    const { root, container } = await mount(
      <InsertNoteToTreeModal
        mode="project"
        open
        noteTitle="渲染笔记"
        noteContent={[]}
        sourceContentId={30}
        source={{ kind: "vl-note", id: 4 }}
        onCancel={vi.fn()}
        onSuccess={onSuccess}
      />
    );

    await flush();
    await flush();

    const projectItem = Array.from(document.body.querySelectorAll("div"))
      .filter(node => node.textContent?.trim() === "项目")
      .at(-1);
    expect(projectItem).toBeTruthy();
    await act(async () => {
      (projectItem as HTMLElement | undefined)?.click();
    });
    await flush();
    await flush();
    const originalLocale = desktopLocaleSource.getSnapshot();
    const reads = commandMocks.getProjectList.mock.calls.length;
    await act(async () => desktopLocaleSource.setLocale("en-US"));
    expect(commandMocks.getProjectList).toHaveBeenCalledTimes(reads);
    expect(commandMocks.addRootProjectItem).not.toHaveBeenCalled();

    const insertButton = Array.from(document.body.querySelectorAll("button")).find(
      button => button.textContent?.trim() === readingTranslator.t("tree.insert")
    ) as HTMLButtonElement | undefined;
    expect(insertButton?.disabled).toBe(false);
    await act(async () => {
      insertButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(commandMocks.getContentById).toHaveBeenCalledWith(30);
    expect(commandMocks.addRootProjectItem).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        title: "渲染笔记",
        content: [{ type: "paragraph" }],
        refType: "",
        projectItemType: EProjectItemType.Document,
      })
    );
    expect(commandMocks.recordLineage).toHaveBeenCalledWith({
      src: { kind: "vl-note", id: 4 },
      dst: { kind: "project-item", id: 22 },
      relation: "derived",
    });
    // 新建的条目交还调用方（插件 project.insertDocument 据此返回引用）
    expect(onSuccess).toHaveBeenCalledWith({ id: 22, title: "渲染笔记" });

    await unmount(root, container);
    await act(async () => desktopLocaleSource.setLocale(originalLocale));
  });

  it("来源正文读取期间切库，项目文档和血缘仍写原库且不通知新工作区", async () => {
    const originalSettings = useSettingStore.getState().setting;
    useSettingStore.setState({
      setting: {
        ...originalSettings,
        database: { ...originalSettings.database, active: "library-a" },
      },
    });
    rememberDatabaseConnection({ databaseName: "library-a", connectionId: "connection-a" });
    const content = Promise.withResolvers<{ content: unknown[] }>();
    commandMocks.getContentById.mockReturnValueOnce(content.promise);
    const writes: unknown[] = [];
    commandMocks.addRootProjectItem.mockImplementationOnce(async () => {
      writes.push(currentCommandScope()?.databaseName);
      return [{ id: 1 }, { id: 22 }];
    });
    commandMocks.recordLineage.mockImplementationOnce(async () => {
      writes.push(currentCommandScope()?.databaseName);
    });
    const onSuccess = vi.fn();
    const { root, container } = await mount(
      <InsertNoteToTreeModal
        mode="project"
        open
        noteTitle="PDF 笔记"
        noteContent={[]}
        sourceContentId={30}
        source={{ kind: "pdf", id: 4 }}
        onCancel={vi.fn()}
        onSuccess={onSuccess}
      />
    );
    try {
      await vi.waitFor(() => expect(commandMocks.getProjectList).toHaveBeenCalled());
      const project = Array.from(document.body.querySelectorAll("div"))
        .filter(node => node.textContent?.trim() === "项目")
        .at(-1);
      if (!(project instanceof HTMLElement)) throw new Error("缺少目标项目");
      await act(async () => project.click());
      let insert: HTMLButtonElement | undefined;
      await vi.waitFor(() => {
        insert = Array.from(document.body.querySelectorAll("button")).find(
          button => button.textContent?.trim() === readingTranslator.t("tree.insert")
        );
        expect(insert?.disabled).toBe(false);
      });
      await act(async () => insert?.click());
      await vi.waitFor(() => expect(commandMocks.getContentById).toHaveBeenCalledWith(30));
      await act(async () => {
        useSettingStore.setState(state => ({
          setting: {
            ...state.setting,
            database: { ...state.setting.database, active: "library-b" },
          },
        }));
        content.resolve({ content: [] });
      });
      await vi.waitFor(() => expect(writes).toEqual(["library-a", "library-a"]));
      expect(onSuccess).not.toHaveBeenCalled();
    } finally {
      await unmount(root, container);
      useSettingStore.setState({ setting: originalSettings });
    }
  });
});
