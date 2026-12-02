import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DatabaseExtension, DatabaseProps } from "@tau/database";
import { defineDatabaseExtension } from "@tau/database";
import { DesktopDatabase } from "../DesktopDatabase";
import { desktopDatabaseExtension } from "../desktopExtension";
import { rememberDatabaseConnection } from "@/services/command-context";

const mocks = vi.hoisted(() => ({
  active: "a",
  props: null as DatabaseProps | null,
  deleteContent: vi.fn(async () => 1),
  patchRow: vi.fn(async () => true),
  getContent: vi.fn(async (id: number) => ({
    content: [{ type: "paragraph", children: [{ text: String(id) }] }],
    count: 1,
    contracts: {},
  })),
  createPending: vi.fn(async (): Promise<number | null> => 71),
}));
vi.mock("@tau/database", () => ({
  LinkPlugin: { type: "link" },
  defineDatabaseExtension: (definition: Omit<DatabaseExtension, "apiVersion">) => definition,
  default: (props: DatabaseProps) => {
    mocks.props = props;
    return null;
  },
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: mocks.active } } }) },
}));
vi.mock("@/commands/content", () => ({
  deleteContent: mocks.deleteContent,
  getContentById: mocks.getContent,
  createPendingContent: mocks.createPending,
}));
vi.mock("@/commands/data-table", () => ({
  patchDataTableRow: mocks.patchRow,
  getDataTableById: vi.fn(async () => null),
  getDataTableDetail: vi.fn(async () => ({ table: null, views: [] })),
  updateDataTableChanges: vi.fn(async () => null),
}));
vi.mock("@/components/LocalImage", () => ({ default: () => null }));
vi.mock("../RowDetailBody", () => ({ RowDetailBody: () => null }));
vi.mock("../useFormulaAssist", () => ({ useFormulaAssist: () => undefined }));
vi.mock("../GalleryCover", () => ({ GalleryCover: () => null }));
vi.mock("../plugins/ImagePlugin", () => ({ default: { type: "image" } }));
vi.mock("../plugins/AttachmentPlugin", () => ({ default: { type: "attachment" } }));
vi.mock("../plugins/RichTextPlugin", () => ({ default: { type: "rich-text" } }));
vi.mock("../plugins/LinkRenderer", () => ({ default: () => null }));

it("保留原实例的回调在切库后不再保存或转发行清理，且不自行删除行正文", async () => {
  mocks.active = "a";
  mocks.deleteContent.mockClear();
  const save = vi.fn();
  const saveView = vi.fn();
  const cleanup = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const config = { columnOrder: [], rowOrder: [], sorts: [], filters: null };
  const change = {
    source: "user" as const,
    rows: { upsert: [], remove: [] },
    dataChanged: true,
    viewChanged: false,
  };
  try {
    await act(async () =>
      root.render(
        <DesktopDatabase
          columns={[]}
          data={[]}
          views={[]}
          activeViewId={1}
          viewConfig={config}
          onDataChange={save}
          onViewConfigChange={saveView}
          onRowCleanup={cleanup}
        />
      )
    );
    const old = mocks.props!;
    old.onDataChange?.({ columns: [], rows: [] }, change);
    old.onViewConfigChange?.(config);
    await old.onRowCleanup?.({ id: "r", detailContentId: 17 });
    expect(save).toHaveBeenCalledTimes(1);
    expect(saveView).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    mocks.active = "b";
    old.onDataChange?.({ columns: [], rows: [] }, change);
    old.onViewConfigChange?.(config);
    await old.onRowCleanup?.({ id: "r", detailContentId: 17 });
    expect(save).toHaveBeenCalledTimes(1);
    expect(saveView).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(mocks.deleteContent).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("持久化视图字段只留在宿主，创建视图和晚到补丁通过闭包绑定表身份", async () => {
  mocks.active = "a";
  mocks.patchRow.mockClear();
  const config = { columnOrder: [], rowOrder: [], sorts: [], filters: null };
  const stored = {
    id: 3,
    tableId: 9,
    createTime: 11,
    updateTime: 22,
    name: "表格",
    type: "table" as const,
    order: 0,
    config,
  };
  const create = vi.fn(async () => stored);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <DesktopDatabase
          tableId={9}
          columns={[]}
          data={[]}
          views={[stored]}
          activeViewId={3}
          viewConfig={config}
          onCreateView={create}
        />
      )
    );
    expect(mocks.props!.views[0]).toEqual({ id: 3, name: "表格", type: "table", order: 0, config });
    const created = await mocks.props!.onCreateView!({
      name: "新视图",
      type: "table",
      order: 1,
      config,
    });
    expect(created).not.toHaveProperty("tableId");
    expect(created).not.toHaveProperty("createTime");
    await mocks.props!.onDetachedRowPatch!(
      "r",
      { detailContentId: 71 },
      { id: "r", title: "旧标题" }
    );
    expect(mocks.patchRow).toHaveBeenCalledExactlyOnceWith({
      tableId: 9,
      rowId: "r",
      patch: { detailContentId: 71 },
      expected: { detailContentId: null },
    });
    mocks.active = "b";
    expect(await mocks.props!.onDetachedRowPatch!("r", { detailContentId: 72 }, { id: "r" })).toBe(
      false
    );
    expect(mocks.patchRow).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("扩展集经稳定合并传入：桌面扩展在前、调用方扩展跟随，未传时为桌面扩展常量", async () => {
  mocks.active = "a";
  const extra = defineDatabaseExtension({ id: "test.extra", create: () => ({}) });
  const config = { columnOrder: [], rowOrder: [], sorts: [], filters: null };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (extensions?: readonly DatabaseExtension[]) =>
    act(async () =>
      root.render(
        <DesktopDatabase
          columns={[]}
          data={[]}
          views={[]}
          activeViewId={1}
          viewConfig={config}
          extensions={extensions}
        />
      )
    );
  try {
    await render([extra]);
    expect(mocks.props!.extensions).toEqual([desktopDatabaseExtension, extra]);
    await render();
    expect(mocks.props!.extensions).toEqual([desktopDatabaseExtension]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

const withCloneHost = async (
  run: (prepare: NonNullable<DatabaseProps["prepareDuplicateRow"]>) => Promise<void>
) => {
  mocks.active = "a";
  mocks.getContent.mockClear();
  mocks.createPending.mockReset();
  let nextId = 100;
  mocks.createPending.mockImplementation(async () => ++nextId);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <DesktopDatabase
          columns={[]}
          data={[]}
          views={[]}
          activeViewId={1}
          viewConfig={{ columnOrder: [], rowOrder: [], sorts: [], filters: null }}
        />
      )
    );
    const prepare = mocks.props?.prepareDuplicateRow;
    if (!prepare) throw new Error("桌面宿主未提供复制能力");
    await run(prepare);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
};

it("复制行的正文和每个富文本条目分别创建独立的 pending 正文", async () => {
  await withCloneHost(async prepare => {
    const source = {
      id: "row",
      detailContentId: 17,
      notes: [
        { id: "first", contentId: 42 },
        { id: "second", contentId: 43 },
      ],
    };
    const result = await prepare(source, [{ id: "notes", title: "笔记", type: "rich-text" }]);
    expect(result?.detailContentId).toBe(101);
    expect(result?.notes).toEqual([
      { id: expect.any(String), contentId: 102 },
      { id: expect.any(String), contentId: 103 },
    ]);
    expect(result?.notes).not.toEqual(source.notes);
    expect(mocks.getContent.mock.calls.map(([id]) => id)).toEqual([17, 42, 43]);
    expect(mocks.createPending).toHaveBeenNthCalledWith(
      1,
      [{ type: "paragraph", children: [{ text: "17" }] }],
      1,
      {}
    );
    expect(source.notes.map(item => item.contentId)).toEqual([42, 43]);
  });
});

it("正文克隆中途失败时返回失败，不回退到共享原始正文引用", async () => {
  await withCloneHost(async prepare => {
    mocks.createPending.mockResolvedValueOnce(101).mockResolvedValueOnce(null);
    const result = await prepare(
      { id: "r", detailContentId: 17, notes: [{ id: "n", contentId: 42 }] },
      [{ id: "notes", title: "笔记", type: "rich-text" }]
    );
    expect(result).toBeNull();
    expect(mocks.createPending).toHaveBeenCalledTimes(2);
  });
});

it.each(["switch", "reconnect"])(
  "克隆等待期间 %s 后丢弃旧结果，空正文行也不能绕过连接检查",
  async change => {
    await withCloneHost(async prepare => {
      let finish: (id: number) => void = () => undefined;
      mocks.createPending.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      );
      const pending = prepare({ id: "r", detailContentId: 17 }, []);
      await act(async () => {
        await Promise.resolve();
        if (change === "switch") mocks.active = "b";
        else rememberDatabaseConnection({ databaseName: "a", connectionId: "clone-reconnected" });
        finish(101);
      });
      expect(await pending).toBeNull();
      expect(await prepare({ id: "empty" }, [])).toBeNull();
    });
  }
);
