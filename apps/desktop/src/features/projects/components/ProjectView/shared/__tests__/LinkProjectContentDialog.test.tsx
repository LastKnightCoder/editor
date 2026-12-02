import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Menu, toast } from "@tau/ui";
import { projectsTranslator } from "@/features/projects/i18n";
import { rememberDatabaseConnection } from "@/services/command-context";
import {
  EProjectItemType,
  type EntityCandidate,
  type Project,
  type ProjectTreeItem,
} from "@/types";
import { buildProjectTreeData, type ProjectTreeData } from "@/utils/projectTree";
import { LinkProjectContentDialog } from "../LinkProjectContentDialog";
import { LINK_DOCUMENT_MENU_KEY, buildAddMenuItems } from "../constants/menuItems";
import { renderMenuEntries } from "../menuEntries";

const { ipc, search } = vi.hoisted(() => {
  const ipc = vi.fn(),
    search = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { invoke: ipc, on: vi.fn(), off: vi.fn() },
  });
  return { ipc, search };
});
vi.mock("@/commands", () => ({ searchEntities: search }));
vi.mock("electron");

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let candidates: EntityCandidate[];
const linked = vi.fn();
const partialLinked = vi.fn();
const t = projectsTranslator.t;

beforeEach(() => {
  rememberDatabaseConnection({ databaseName: "links.db", connectionId: "original" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  candidates = [
    {
      id: 31,
      contentId: 41,
      kind: "card",
      title: "卡片一",
      meta: "",
      excerpt: "",
      time: 3,
    },
    {
      id: 81,
      contentId: 91,
      kind: "article",
      title: "用户原内容",
      meta: "",
      excerpt: "",
      time: 2,
    },
    {
      id: 61,
      contentId: 71,
      kind: "project_item",
      title: "已有项目文档",
      meta: "",
      excerpt: "",
      time: 1,
    },
  ];
  search.mockImplementation(async () => candidates);
  ipc.mockImplementation(async (channel: string, payload?: { sourceId?: number }) => {
    if (channel === "project:mutate-document")
      return {
        documentId: 100 + (payload?.sourceId ?? 0),
        contentId: candidates.find(candidate => candidate.id === payload?.sourceId)?.contentId,
        changed: true,
      };
    if (channel === "get-project-item") return { id: 7, children: [131, 181, 161], projects: [5] };
    throw new Error(`未处理的传输：${channel}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  linked.mockReset();
  partialLinked.mockReset();
  ipc.mockReset();
  search.mockReset();
  vi.restoreAllMocks();
});

function Harness({ parentId, treeData }: { parentId: number; treeData?: ProjectTreeData }) {
  const [open, setOpen] = useState(false);
  return (
    <QueryClientProvider client={client}>
      <Menu
        trigger={
          <button type="button" data-open>
            打开菜单
          </button>
        }
      >
        {renderMenuEntries(buildAddMenuItems(t, []), key => {
          if (key === LINK_DOCUMENT_MENU_KEY) setOpen(true);
        })}
      </Menu>
      {open && (
        <LinkProjectContentDialog
          databaseName="links.db"
          projectId={5}
          parentId={parentId}
          treeData={treeData}
          onClose={() => setOpen(false)}
          onLinked={linked}
          onPartialLinked={partialLinked}
        />
      )}
    </QueryClientProvider>
  );
}

async function openDialog(parentId: number, treeData?: ProjectTreeData) {
  await act(async () => root.render(<Harness parentId={parentId} treeData={treeData} />));
  const trigger = document.querySelector<HTMLButtonElement>("[data-open]");
  if (!trigger) throw new Error("菜单触发器未挂载");
  await act(async () => trigger.click());
  const label = t("link.document");
  await act(async () => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node =>
      node.textContent?.includes(label)
    );
    if (!item) throw new Error("关联文档菜单项不可用");
    item.click();
  });
  await act(async () => {
    await vi.waitFor(() => expect(document.querySelector('[role="option"]')).not.toBeNull());
  });
}

async function pickOptions(indices: number[]) {
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  for (const index of indices) {
    const row = options[index];
    if (!row) throw new Error(`候选项 ${index} 未渲染`);
    await act(async () => row.click());
  }
}

async function confirmDialog() {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')];
  const submit = buttons.find(button => button.textContent?.trim() === "关联");
  if (!submit) throw new Error("确认关联按钮未找到");
  await act(async () => submit.click());
}

const makeItem = (id: number, overrides: Partial<ProjectTreeItem> = {}): ProjectTreeItem => ({
  id,
  createTime: 1,
  updateTime: 1,
  title: `doc-${id}`,
  children: [],
  parents: [],
  projects: [5],
  refType: "",
  refId: 0,
  projectItemType: EProjectItemType.Document,
  contentId: id * 10,
  whiteboardContentId: 0,
  ...overrides,
});

const project: Project = {
  id: 5,
  createTime: 1,
  updateTime: 1,
  title: "测试项目",
  desc: [],
  children: [10],
  pinned: false,
  archived: false,
};

it.each([0, 7] as const)(
  "统一关联文档支持多选跨类型（卡片、文章、项目文档）挂载到父目录 %i 并返回新文档 ID",
  async parentId => {
    await openDialog(parentId);
    await pickOptions([0, 1, 2]);
    await confirmDialog();
    await vi.waitFor(() => expect(linked).toHaveBeenCalledTimes(1));

    const mutations = ipc.mock.calls.filter(([channel]) => channel === "project:mutate-document");
    expect(mutations.map(call => call[1])).toEqual([
      { action: "link", position: { projectId: 5, parentId }, sourceType: "card", sourceId: 31 },
      { action: "link", position: { projectId: 5, parentId }, sourceType: "article", sourceId: 81 },
      {
        action: "link",
        position: { projectId: 5, parentId },
        sourceType: "document",
        sourceId: 61,
      },
    ]);
    for (const call of mutations) {
      expect(call[2]).toMatchObject({
        toolDatabaseName: "links.db",
        toolDatabaseConnection: "original",
      });
    }
    expect(linked).toHaveBeenCalledWith([131, 181, 161]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }
);

it("已挂载子项与祖先节点在选择器中置灰不可重复选择", async () => {
  const items = new Map<number, ProjectTreeItem>([
    [10, makeItem(10, { children: [7] })],
    [7, makeItem(7, { parents: [10], children: [20, 21, 61] })],
    [20, makeItem(20, { parents: [7], refType: "card", refId: 31, contentId: 41 })],
    [21, makeItem(21, { parents: [7], refType: "article", refId: 81, contentId: 91 })],
    [61, makeItem(61, { parents: [7] })],
  ]);
  candidates = [
    ...candidates,
    {
      id: 10,
      contentId: 100,
      kind: "project_item",
      title: "祖先文档",
      meta: "",
      excerpt: "",
      time: 0,
    },
    {
      id: 7,
      contentId: 70,
      kind: "project_item",
      title: "当前父文档",
      meta: "",
      excerpt: "",
      time: 0,
    },
    {
      id: 99,
      contentId: 990,
      kind: "project_item",
      title: "可选文档",
      meta: "",
      excerpt: "",
      time: 0,
    },
  ];
  await openDialog(7, buildProjectTreeData(project, items));

  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map(node => node.getAttribute("aria-disabled"))).toEqual([
    "true", // card 31 已挂载
    "true", // article 81 已挂载
    "true", // project_item 61 已挂载
    "true", // project_item 10 祖先（防成环）
    "true", // project_item 7 自身（防成环）
    null, // project_item 99 可选
  ]);
});

it.each([false, true])(
  "部分成功后仅重试未完成项，父节点补偿读取失败=%s 时仍保留原始错误和成功回执",
  async parentReadFails => {
    const failure = new Error("第二项写入失败");
    const notify = vi.spyOn(toast, "error");
    const original = ipc.getMockImplementation();
    if (!original) throw new Error("传输夹具未初始化");
    let failed = false;
    ipc.mockImplementation(async (channel: string, payload?: { sourceId?: number }) => {
      if (channel === "project:mutate-document" && payload?.sourceId === 81 && !failed) {
        failed = true;
        throw failure;
      }
      if (channel === "get-project-item" && parentReadFails) throw new Error("补偿读取失败");
      return original(channel, payload);
    });
    client.setQueryData(["projects", "detail", 5], project);
    await openDialog(7);
    await pickOptions([0, 1, 2]);
    await confirmDialog();

    expect(partialLinked).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(failure.message));
    expect(client.getQueryState(["projects", "detail", 5])?.isInvalidated).toBe(true);
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map(node => node.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
      "true",
    ]);
    expect(options[0].getAttribute("aria-disabled")).toBe("true");
    await pickOptions([2]);
    expect(options[2].getAttribute("aria-selected")).toBe("false");
    await pickOptions([2]);
    await confirmDialog();

    const mutations = ipc.mock.calls.filter(([channel]) => channel === "project:mutate-document");
    expect(mutations.map(call => call[1].sourceId)).toEqual([31, 81, 81, 61]);
    expect(linked).toHaveBeenCalledExactlyOnceWith([131, 181, 161]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }
);

it("全部写入完成后父节点读取失败仍刷新目录，不要求重放已完成的写入", async () => {
  const original = ipc.getMockImplementation();
  if (!original) throw new Error("传输夹具未初始化");
  ipc.mockImplementation(async (channel: string, payload?: { sourceId?: number }) => {
    if (channel === "get-project-item") throw new Error("父节点暂不可读");
    return original(channel, payload);
  });
  client.setQueryData(["projects", "detail", 5], project);
  await openDialog(7);
  await pickOptions([0]);
  await confirmDialog();

  expect(client.getQueryState(["projects", "detail", 5])?.isInvalidated).toBe(true);
  expect(linked).toHaveBeenCalledExactlyOnceWith([131]);
  expect(partialLinked).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("补偿失效刷新也失败时仍提示原始写入错误，重试保留此前成功项", async () => {
  const failure = new Error("来源文章暂不可关联");
  const notify = vi.spyOn(toast, "error");
  vi.spyOn(client, "invalidateQueries").mockRejectedValueOnce(new Error("目录刷新失败"));
  const original = ipc.getMockImplementation();
  if (!original) throw new Error("传输夹具未初始化");
  let failed = false;
  ipc.mockImplementation(async (channel: string, payload?: { sourceId?: number }) => {
    if (channel === "project:mutate-document" && payload?.sourceId === 81 && !failed) {
      failed = true;
      throw failure;
    }
    return original(channel, payload);
  });
  await openDialog(0);
  await pickOptions([0, 1]);
  await confirmDialog();

  expect(notify).toHaveBeenCalledWith(expect.stringContaining(failure.message));
  expect(partialLinked).toHaveBeenCalledTimes(1);
  await confirmDialog();
  expect(linked).toHaveBeenCalledExactlyOnceWith([131, 181]);
  expect(
    ipc.mock.calls
      .filter(([channel]) => channel === "project:mutate-document")
      .map(call => call[1].sourceId)
  ).toEqual([31, 81, 81]);
});

it.each(["card", "article"] as const)("%s 的旧正文已挂载时仍可关联当前正文", async kind => {
  const index = candidates.findIndex(candidate => candidate.kind === kind);
  const candidate = candidates[index];
  const child = makeItem(20, {
    refType: kind,
    refId: candidate.id,
    contentId: 999,
  });
  await openDialog(0, buildProjectTreeData({ ...project, children: [20] }, new Map([[20, child]])));
  const option = document.querySelectorAll('[role="option"]')[index];
  expect(option.getAttribute("aria-disabled")).not.toBe("true");
  await pickOptions([index]);
  await confirmDialog();

  const mutations = ipc.mock.calls.filter(([channel]) => channel === "project:mutate-document");
  expect(mutations.map(call => call[1])).toEqual([
    {
      action: "link",
      position: { projectId: 5, parentId: 0 },
      sourceType: kind,
      sourceId: candidate.id,
    },
  ]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("保存尚未完成时保留选择器，失败后可以重试而不提前关闭", async () => {
  let reject: (error: Error) => void = () => undefined;
  const pending = new Promise<never>((_resolve, fail) => {
    reject = fail;
  });
  ipc.mockImplementationOnce(async () => pending);
  await openDialog(0);
  await pickOptions([1]);
  await confirmDialog();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(linked).not.toHaveBeenCalled();
  await act(async () => reject(new Error("关联目录已变化")));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await confirmDialog();
  await vi.waitFor(() => expect(linked).toHaveBeenCalledTimes(1));
});

it("选择器打开后连接被替换时拒绝使用旧候选编号写入新库", async () => {
  await openDialog(0);
  await pickOptions([1]);
  await act(async () =>
    rememberDatabaseConnection({ databaseName: "links.db", connectionId: "replacement" })
  );
  await confirmDialog();
  expect(ipc.mock.calls.filter(([channel]) => channel === "project:mutate-document")).toEqual([]);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("原连接的写入结果迟到时不刷新替换后的资料库", async () => {
  let resolve: (value: object) => void = () => undefined;
  ipc.mockImplementationOnce(
    () =>
      new Promise(done => {
        resolve = done;
      })
  );
  await openDialog(0);
  await pickOptions([2]);
  await confirmDialog();
  await act(async () => {
    rememberDatabaseConnection({ databaseName: "links.db", connectionId: "replacement" });
    resolve({ documentId: 111, contentId: 91, changed: true });
  });
  expect(linked).not.toHaveBeenCalled();
});
