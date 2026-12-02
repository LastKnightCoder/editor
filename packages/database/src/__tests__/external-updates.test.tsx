import { act, createRef, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database, { type DatabaseRef } from "../Database";
import { createDatabaseStore } from "../DatabaseStore";
import type { DatabaseStoreType } from "../DatabaseContext";
import type { DatabaseProps } from "../types";

const mocks = vi.hoisted(() => ({
  store: undefined as DatabaseStoreType | undefined,
}));
vi.mock("../plugins", async () => {
  const { default: select } = await import("../plugins/SelectPlugin");
  const { default: multiSelect } = await import("../plugins/MultiSelectPlugin");
  return { builtInPlugins: [select, multiSelect] };
});
vi.mock("../hooks", () => ({
  useColumnResize: () => ({ isResizing: false, startResize: () => {} }),
  useKeyboardNavigation: () => {},
  useUndoRedoShortcut: () => {},
}));
vi.mock("../ViewTabs", () => ({ default: () => null }));
vi.mock("../views/GalleryView", () => ({ default: () => null }));
vi.mock("../views/CalendarView", () => ({ default: () => null }));
vi.mock("../views/KanbanView", () => ({ default: () => null }));
vi.mock("../views/TableView", async () => {
  const { DatabaseContext } = await import("../DatabaseContext");
  return {
    default: function MockTableView() {
      const store = useContext(DatabaseContext)!;
      mocks.store = store;
      const state = store();
      const { rows: orderedRows, grouped: isGrouped } = state.projection;
      return <div data-grouped={isGrouped}>{orderedRows.map(row => row.id).join(",")}</div>;
    },
  };
});
let host: HTMLDivElement;
let root: Root;
const config = {
  columnOrder: ["title"],
  rowOrder: ["2", "1"],
  sorts: [],
  filters: null,
  groupBy: { id: "group-title", fieldId: "title" },
};
const props: DatabaseProps = {
  columns: [{ id: "title", title: "标题", type: "text" }],
  data: [
    { id: "1", title: "一" },
    { id: "2", title: "二" },
  ],
  views: [
    {
      id: 1,
      name: "列表",
      type: "table",
      config,
      order: 0,
    },
  ],
  activeViewId: 1,
  viewConfig: config,
};
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("props 重渲染不覆盖内部状态，显式外部补丁保留编辑且不回写", async () => {
  const ref = createRef<DatabaseRef>();
  const onDataChange = vi.fn();
  const onViewConfigChange = vi.fn();
  await act(async () =>
    root.render(
      <Database
        {...props}
        ref={ref}
        onDataChange={onDataChange}
        onViewConfigChange={onViewConfigChange}
      />
    )
  );
  await act(async () => {
    ref.current!.updateRow("1", { title: "本地修改" });
    mocks.store!.getState().selectCell("1", "title");
    mocks.store!.getState().startEditing("1", "title");
  });
  expect(onDataChange).toHaveBeenCalled();
  onDataChange.mockClear();
  onViewConfigChange.mockClear();
  await act(async () =>
    root.render(
      <Database
        {...props}
        data={[{ id: "3", title: "无效 props 更新" }]}
        ref={ref}
        onDataChange={onDataChange}
        onViewConfigChange={onViewConfigChange}
      />
    )
  );
  expect(ref.current!.getRows()[0].title).toBe("本地修改");
  await act(async () =>
    ref.current!.dispatch(
      {
        type: "rows.apply",
        changes: {
          upsert: [
            { id: "1", tags: ["新标签"] },
            { id: "3", title: "三" },
          ],
          remove: ["2"],
        },
      },
      "external"
    )
  );
  expect(ref.current!.getRows()).toEqual([
    { id: "1", title: "本地修改", tags: ["新标签"] },
    { id: "3", title: "三" },
  ]);
  expect(mocks.store!.getState().editingCell).toEqual({ rowId: "1", columnId: "title" });
  expect(onDataChange).not.toHaveBeenCalled();
  expect(onViewConfigChange).not.toHaveBeenCalled();
});

it("外部列宽更新保留编辑草稿并不触发保存回写", async () => {
  const ref = createRef<DatabaseRef>();
  const onDataChange = vi.fn();
  const onViewConfigChange = vi.fn();
  await act(async () =>
    root.render(
      <Database
        {...props}
        ref={ref}
        onDataChange={onDataChange}
        onViewConfigChange={onViewConfigChange}
      />
    )
  );
  await act(async () => {
    ref.current?.updateRow("1", { title: "未保存的输入" });
    mocks.store?.getState().startEditing("1", "title");
  });
  onDataChange.mockClear();
  onViewConfigChange.mockClear();
  await act(async () =>
    ref.current?.dispatch({ type: "column.resize", id: "title", width: 420 }, "external")
  );
  expect(mocks.store?.getState()).toMatchObject({
    columnWidths: { title: 420 },
    editingCell: { rowId: "1", columnId: "title" },
    viewConfig: { columnWidths: { title: 420 } },
  });
  expect(ref.current?.getRows().find(row => row.id === "1")?.title).toBe("未保存的输入");
  expect(onDataChange).not.toHaveBeenCalled();
  expect(onViewConfigChange).not.toHaveBeenCalled();
});

it("整份查询结果原子更新列与行，保留有效选择和列宽且不回写数据", async () => {
  const ref = createRef<DatabaseRef>();
  const onDataChange = vi.fn();
  const onViewConfigChange = vi.fn();
  await act(async () =>
    root.render(
      <Database
        {...props}
        ref={ref}
        readonly
        onDataChange={onDataChange}
        onViewConfigChange={onViewConfigChange}
      />
    )
  );
  const api = ref.current;
  const store = mocks.store;
  if (!api || !store) throw new Error("数据库实例未初始化");
  await act(async () => {
    store.getState().selectCell("1", "title");
    api.dispatch({ type: "column.resize", id: "title", width: 420 }, "external");
  });
  await act(async () =>
    api.dispatch(
      {
        type: "dataset.receive",
        columns: [...props.columns, { id: "tags", title: "标签", type: "multiSelect" }],
        rows: [
          { id: "1", title: "更新", tags: ["读书"] },
          { id: "3", title: "新增" },
        ],
      },
      "external"
    )
  );
  expect(store.getState().columns.map(column => column.id)).toEqual(["title", "tags"]);
  expect(api.getRows()).toEqual([
    { id: "1", title: "更新", tags: ["读书"] },
    { id: "3", title: "新增" },
  ]);
  expect(store.getState().selectedCell).toEqual({ rowId: "1", columnId: "title" });
  expect(store.getState().columnWidths.title).toBe(420);
  expect(onDataChange).not.toHaveBeenCalled();
  expect(onViewConfigChange).not.toHaveBeenCalled();
});

it("搜索范围按相关性呈现，清空后恢复内部行序和分组", async () => {
  const ref = createRef<DatabaseRef>();
  await act(async () => root.render(<Database {...props} ref={ref} />));
  const before = mocks.store!.getState().viewConfig;
  await act(async () => ref.current!.setQuery({ searchResults: ["1", "2"], grouping: "none" }));
  expect(host.textContent).toBe("1,2");
  expect(host.querySelector('[data-grouped="false"]')).toBeTruthy();
  await act(async () => {
    mocks.store!.getState().selectCell("1", "title");
    mocks.store!.getState().moveCellSelection("down");
  });
  expect(mocks.store!.getState().selectedCell?.rowId).toBe("2");
  await act(async () => {
    ref.current!.setQuery({ searchResults: ["1"], grouping: "none" });
    mocks.store!.getState().selectCell("1", "title");
    mocks.store!.getState().moveCellSelection("down");
  });
  expect(mocks.store!.getState().selectedCell?.rowId).toBe("1");
  await act(async () => ref.current!.setQuery({ searchResults: [], grouping: "none" }));
  expect(host.textContent).toBe("");
  expect(ref.current!.getRows()).toHaveLength(2);
  await act(async () => ref.current!.setQuery({ searchResults: null, grouping: "view" }));
  expect(host.textContent).toBe("2,1");
  expect(mocks.store!.getState().viewConfig).toBe(before);
});

it("旧快照合并保留读取期间新增的列和修改的行", () => {
  const columns = [{ id: "title", title: "名称", type: "text" }];
  const initial = [{ id: "r", title: "初始", remote: 0 }];
  const store = createDatabaseStore(columns, initial);
  store.getState().addColumn({ id: "local", title: "本地列", type: "text" });
  store.getState().updateCellValue("r", "title", "新草稿");
  store
    .getState()
    .dispatch(
      { type: "dataset.reconcile", columns, rows: [{ id: "r", title: "初始", remote: 1 }] },
      "external"
    );
  expect(store.getState().columns.map(c => c.id)).toContain("local");
  expect(store.getState().rows[0]).toMatchObject({ title: "新草稿", remote: 1 });
});

it("自关联的确认回写保留撤销与重做，两端随同恢复", () => {
  const columns = [
    {
      id: "forward",
      title: "前置",
      type: "relation",
      config: { targetTableId: 1, reverseColumnId: "back" },
    },
    {
      id: "back",
      title: "后续",
      type: "relation",
      config: { targetTableId: 1, reverseColumnId: "forward" },
    },
  ];
  const initial = [
    { id: "a", forward: [], back: [] },
    { id: "b", forward: [], back: [] },
  ];
  const store = createDatabaseStore(columns, initial);
  store
    .getState()
    .dispatch(
      { type: "related.receive", related: { selfId: 1, tables: new Map(), missing: new Set() } },
      "external"
    );
  store.getState().updateCellValue("b", "forward", ["a"]);
  const submitted = { columns: store.getState().columns, rows: store.getState().rows };
  expect(submitted.rows.find(r => r.id === "a")?.back).toEqual(["b"]);
  store.getState().dispatch({ type: "dataset.reconcile", ...submitted, submitted }, "external");
  store.getState().undo();
  expect(store.getState().rows.find(r => r.id === "a")?.back).toEqual([]);
  expect(store.getState().rows.find(r => r.id === "b")?.forward).toEqual([]);
  store.getState().redo();
  expect(store.getState().rows.find(r => r.id === "a")?.back).toEqual(["b"]);
});

it("较早保存的确认不覆盖后续列配置，反向身份随确认进入撤销快照", () => {
  const store = createDatabaseStore([{ id: "title", title: "名称", type: "text" }], [{ id: "r" }]);
  store.getState().addColumn({
    id: "rel",
    title: "关联",
    type: "relation",
    config: { targetTableId: 2, limit: "many", reverseTitle: "反向" },
  });
  const submitted = { columns: store.getState().columns, rows: store.getState().rows };
  store.getState().editColumn("rel", { title: "改名" });
  const confirmed = {
    columns: submitted.columns.map(c =>
      c.id === "rel"
        ? { ...c, config: { targetTableId: 2, limit: "many", reverseColumnId: "reverse" } }
        : c
    ),
    rows: submitted.rows,
  };
  store.getState().dispatch({ type: "dataset.reconcile", ...confirmed, submitted }, "external");
  expect(store.getState().columns.find(c => c.id === "rel")).toMatchObject({
    title: "改名",
    config: { reverseColumnId: "reverse" },
  });
  store.getState().undo();
  expect(store.getState().columns.find(c => c.id === "rel")).toMatchObject({
    title: "关联",
    config: { reverseColumnId: "reverse" },
  });
  store.getState().undo();
  expect(store.getState().columns.some(c => c.id === "rel")).toBe(false);
});
