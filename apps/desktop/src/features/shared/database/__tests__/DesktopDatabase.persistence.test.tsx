import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import Sqlite from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { DatabaseContext, defineDatabaseExtension, type DatabaseStoreType } from "@tau/database";
import DataTableTable from "../../../../../src-electron/main/modules/tables/data-table";
import { DesktopDatabase } from "../DesktopDatabase";
import { useEditDatabase, type UseEditDatabaseDeps } from "@tau/shared";
import { rememberDatabaseConnection } from "@/services/command-context";

vi.mock("electron");
vi.mock("../../../../../src-electron/main/modules/video-note-index-queue");
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: "persistence.db" } } }) },
}));
vi.mock("../desktopExtension", () => ({
  desktopDatabaseExtension: { id: "test.desktop", apiVersion: 1, create: () => ({}) },
}));
vi.mock("../useDesktopRelations", () => ({ useDesktopRelations: () => undefined }));

let db: Sqlite.Database;
let root: Root;
let host: HTMLDivElement;
let store: DatabaseStoreType | null;
const title = { id: "title", title: "名称", type: "text", isPrimary: true };
const extension = defineDatabaseExtension({
  id: "test.persistence",
  create: () => ({
    views: [
      {
        type: "test.persistence",
        name: "Persistence",
        icon: () => null,
        Component: () => {
          store = useContext(DatabaseContext);
          return null;
        },
      },
    ],
  }),
});
const extensions = [extension];
const state = () => {
  if (!store) throw new Error("数据库尚未挂载");
  return store.getState();
};
const read = (id: number) => {
  const table = DataTableTable.getById(db, id);
  if (!table) throw new Error("数据表不存在");
  return table;
};
beforeEach(() => {
  db = new Sqlite(":memory:");
  db.exec(schema);
  store = null;
  rememberDatabaseConnection({ databaseName: "persistence.db", connectionId: "persistence" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  db.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(id: number, beforeSave?: () => Promise<void>) {
  db.prepare("UPDATE data_table_views SET type = 'test.persistence' WHERE table_id = ?").run(id);
  const unsupported = async () => {
    throw new Error("本用例不应调用视图写入");
  };
  const deps: UseEditDatabaseDeps = {
    getDataTableDetail: async target => DataTableTable.getDetail(db, target),
    updateDataTableChanges: async input => {
      await beforeSave?.();
      return DataTableTable.applyChanges(db, input);
    },
    updateDataTable: async input => DataTableTable.update(db, input),
    updateDataTableView: unsupported,
    createDataTableView: unsupported,
    deleteDataTableView: unsupported,
    setActiveDataTableView: unsupported,
    reorderDataTableViews: unsupported,
  };
  function PersistenceHost() {
    const binding = useEditDatabase(id, deps);
    const table = binding?.table;
    const active = binding?.views.find(view => view.id === binding.activeViewId);
    if (!table || !active || !binding) return null;
    return (
      <DndProvider backend={HTML5Backend}>
        <DesktopDatabase
          tableId={id}
          columns={table.columns}
          data={table.rows}
          views={binding.views}
          activeViewId={active.id}
          viewConfig={active.config}
          extensions={extensions}
          onDataChange={binding.onDataChange}
        />
      </DndProvider>
    );
  }
  await act(async () => root.render(<PersistenceHost />));
}

// 行恢复必须同时恢复被主进程清掉的入链，凭据要跟随同一历史操作往返。
it("删除与撤销重做经过真实宿主和 SQLite，单向入链随行恢复", async () => {
  const target = DataTableTable.create(db, { columns: [title], rows: [{ id: "a" }] });
  const source = DataTableTable.create(db, {
    columns: [
      title,
      { id: "rel", title: "关联", type: "relation", config: { targetTableId: target.id } },
    ],
    rows: [{ id: "s", rel: ["a"] }],
  });
  await mount(target.id);
  for (let round = 0; round < 2; round++) {
    await act(async () => (round === 0 ? state().deleteRows(["a"]) : state().redo()));
    expect(read(target.id).rows).toEqual([]);
    expect(read(source.id).rows[0].rel).toEqual([]);
    await act(async () => state().undo());
    expect(read(target.id).rows.map(row => row.id)).toEqual(["a"]);
    expect(read(source.id).rows[0].rel).toEqual(["a"]);
  }
});

it("复制保存被单行关联拒绝时回退副本，保留随后排队的独立编辑及其撤销", async () => {
  const target = DataTableTable.create(db, { columns: [title], rows: [{ id: "t" }] });
  const initial = DataTableTable.create(db, {
    columns: [title],
    rows: [
      { id: "a", title: "源" },
      { id: "b", title: "原值" },
    ],
  });
  DataTableTable.applyChanges(db, {
    id: initial.id,
    columns: [
      title,
      {
        id: "rel",
        title: "关联",
        type: "relation",
        config: { targetTableId: target.id, reverseTitle: "反向" },
      },
    ],
    expectedColumns: initial.columns,
    rows: { upsert: [{ id: "a", rel: ["t"] }], remove: [], expected: [{ id: "a", rel: null }] },
  });
  const back = read(target.id);
  DataTableTable.applyChanges(db, {
    id: target.id,
    columns: back.columns.map(column =>
      column.type === "relation"
        ? { ...column, config: { ...(column.config as Record<string, unknown>), limit: "one" } }
        : column
    ),
    expectedColumns: back.columns,
    rows: { upsert: [], remove: [] },
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let first = true;
  await mount(initial.id, async () => {
    if (first) {
      first = false;
      await gate;
    }
  });
  await act(async () => {
    const source = state().rows.find(row => row.id === "a");
    if (!source) throw new Error("源行不存在");
    state().applyCellChanges({
      addColumns: [],
      columnConfigs: {},
      patches: [],
      insertRows: [{ ...source, id: "copy" }],
    });
    state().updateCellValue("b", "title", "保留的新值");
    release();
  });
  expect(state().rows.map(row => row.id)).toEqual(["a", "b"]);
  expect(read(initial.id).rows.map(row => row.id)).toEqual(["a", "b"]);
  expect(read(initial.id).rows.find(row => row.id === "b")?.title).toBe("保留的新值");
  expect(state().batchFeedback).toBeNull();
  await act(async () => state().undo());
  expect(read(initial.id).rows.find(row => row.id === "b")?.title).toBe("原值");
  expect(state().rows.map(row => row.id)).toEqual(["a", "b"]);
});

it("入链在删除后被其他操作修改时整笔拒绝撤销，原历史仍能安全重试", async () => {
  const target = DataTableTable.create(db, { columns: [title], rows: [{ id: "a" }, { id: "b" }] });
  const source = DataTableTable.create(db, {
    columns: [
      title,
      { id: "rel", title: "关联", type: "relation", config: { targetTableId: target.id } },
    ],
    rows: [{ id: "s", rel: ["a"] }],
  });
  await mount(target.id);
  await act(async () => state().deleteRows(["a"]));
  DataTableTable.applyChanges(db, {
    id: source.id,
    rows: { upsert: [{ id: "s", rel: ["b"] }], expected: [{ id: "s", rel: [] }], remove: [] },
  });
  await act(async () => state().undo());
  expect(read(target.id).rows.map(row => row.id)).toEqual(["b"]);
  expect(state().rows.map(row => row.id)).toEqual(["b"]);
  expect(read(source.id).rows[0].rel).toEqual(["b"]);
  DataTableTable.applyChanges(db, {
    id: source.id,
    rows: { upsert: [{ id: "s", rel: [] }], expected: [{ id: "s", rel: ["b"] }], remove: [] },
  });
  await act(async () => state().undo());
  expect(read(target.id).rows.map(row => row.id)).toEqual(["b", "a"]);
  expect(read(source.id).rows[0].rel).toEqual(["a"]);
});

it.each(["one", "many"])("双向关联 %s 约束下的删行撤销恢复双方指针", async limit => {
  const target = DataTableTable.create(db, { columns: [title], rows: [{ id: "t" }] });
  const source = DataTableTable.create(db, { columns: [title], rows: [{ id: "s" }] });
  DataTableTable.applyChanges(db, {
    id: source.id,
    columns: [
      title,
      {
        id: "rel",
        title: "关联",
        type: "relation",
        config: { targetTableId: target.id, reverseTitle: "来源", limit },
      },
    ],
    expectedColumns: source.columns,
    rows: { upsert: [{ id: "s", rel: ["t"] }], remove: [], expected: [{ id: "s", rel: null }] },
  });
  const reverseColumn = read(target.id).columns.find(column => column.type === "relation");
  if (!reverseColumn) throw new Error("反向列不存在");
  const reverse = reverseColumn.id;
  await mount(target.id);
  await act(async () => state().deleteRows(["t"]));
  expect(read(source.id).rows[0].rel).toEqual([]);
  await act(async () => state().undo());
  expect(read(source.id).rows[0].rel).toEqual(["t"]);
  expect(read(target.id).rows[0][reverse]).toEqual(["s"]);
});

it("自关联删行的本地投影、保存和撤销同时恢复单向与双向指针", async () => {
  const table = DataTableTable.create(db, { columns: [title], rows: [{ id: "a" }, { id: "b" }] });
  DataTableTable.applyChanges(db, {
    id: table.id,
    columns: [
      title,
      {
        id: "rel",
        title: "双向",
        type: "relation",
        config: { targetTableId: table.id, reverseTitle: "反向" },
      },
      { id: "oneway", title: "单向", type: "relation", config: { targetTableId: table.id } },
    ],
    expectedColumns: table.columns,
    rows: {
      upsert: [{ id: "a", rel: ["b"], oneway: ["b"] }],
      expected: [{ id: "a", rel: null, oneway: null }],
      remove: [],
    },
  });
  const reverseColumn = read(table.id).columns.find(
    column => column.type === "relation" && column.id !== "rel" && column.id !== "oneway"
  );
  if (!reverseColumn) throw new Error("反向列不存在");
  const reverse = reverseColumn.id;
  await mount(table.id);
  await act(async () =>
    state().dispatch(
      {
        type: "related.receive",
        related: { selfId: table.id, tables: new Map(), missing: new Set() },
      },
      "external"
    )
  );
  await act(async () => state().deleteRows(["b"]));
  expect(state().rows[0]).toMatchObject({ id: "a", rel: [], oneway: [] });
  expect(read(table.id).rows[0]).toMatchObject({ id: "a", rel: [], oneway: [] });
  await act(async () => state().undo());
  expect(state().rows.find(row => row.id === "a")).toMatchObject({ rel: ["b"], oneway: ["b"] });
  expect(read(table.id).rows.find(row => row.id === "a")).toMatchObject({
    rel: ["b"],
    oneway: ["b"],
  });
  expect(read(table.id).rows.find(row => row.id === "b")?.[reverse]).toEqual(["a"]);
});

it("同一字段连续保存失败后恢复确认值，继续编辑仍能保存和撤销", async () => {
  const table = DataTableTable.create(db, {
    columns: [title],
    rows: [{ id: "a", title: "原值" }],
  });
  let release: () => void = () => undefined;
  let requests = 0;
  await mount(table.id, async () => {
    requests++;
    if (requests === 1) await new Promise<void>(resolve => (release = resolve));
    if (requests <= 2) throw new Error("transport unavailable");
  });
  await act(async () => {
    state().updateCellValue("a", "title", "失败一");
    state().updateCellValue("a", "title", "失败二");
  });
  await act(async () => release());
  expect(state().rows[0].title).toBe("原值");
  expect(read(table.id).rows[0].title).toBe("原值");
  await act(async () => state().updateCellValue("a", "title", "随后成功"));
  expect(read(table.id).rows[0].title).toBe("随后成功");
  await act(async () => state().undo());
  expect(read(table.id).rows[0].title).toBe("原值");
  await act(async () => state().redo());
  expect(read(table.id).rows[0].title).toBe("随后成功");
});

it.each(["edit", "undo", "redo", "limit"])(
  "撤销保存失败期间的独立编辑保留历史：%s",
  async action => {
    const target = DataTableTable.create(db, {
      columns: [title],
      rows: [{ id: "a" }, { id: "b", title: "原值" }],
    });
    const source = DataTableTable.create(db, {
      columns: [
        title,
        { id: "rel", title: "关联", type: "relation", config: { targetTableId: target.id } },
      ],
      rows: [{ id: "s", rel: ["a"] }],
    });
    let release: () => void = () => undefined;
    let waiting = false;
    await mount(target.id, async () => {
      if (!waiting) return;
      waiting = false;
      await new Promise<void>(resolve => (release = resolve));
    });
    if (action === "limit")
      await act(async () => {
        for (let index = 0; index < 60; index++)
          state().updateCellValue("b", "title", `先前编辑 ${index}`);
        state().updateCellValue("b", "title", "原值");
      });
    await act(async () => state().deleteRows(["a"]));
    DataTableTable.applyChanges(db, {
      id: source.id,
      rows: { upsert: [{ id: "s", rel: ["b"] }], expected: [{ id: "s", rel: [] }], remove: [] },
    });
    waiting = true;
    await act(async () => state().undo());
    await act(async () => state().updateCellValue("b", "title", "独立编辑"));
    if (action === "undo" || action === "redo") await act(async () => state().undo());
    if (action === "redo") await act(async () => state().redo());
    await act(async () => release());
    if (action === "undo") {
      expect(read(target.id).rows).toEqual([{ id: "b", title: "原值" }]);
      await act(async () => state().redo());
    }
    expect(read(target.id).rows).toEqual([{ id: "b", title: "独立编辑" }]);
    await act(async () => state().undo());
    expect(read(target.id).rows).toEqual([{ id: "b", title: "原值" }]);
    await act(async () => state().redo());
    expect(read(target.id).rows).toEqual([{ id: "b", title: "独立编辑" }]);
  }
);

it.each(["new", "reuse"])("失败选项回退保留后续独立编辑及有效引用：%s", async action => {
  const options = ["A", "B", "C"].map(id => ({ id, name: id, color: "blue" }));
  const select = {
    id: "s",
    title: "选择",
    type: "select",
    config: { options: options.slice(0, 1) },
  };
  const target = DataTableTable.create(db, { columns: [title], rows: [{ id: "t" }] });
  const source = DataTableTable.create(db, {
    columns: [title, select],
    rows: [
      { id: "a", s: "A" },
      { id: "b", s: "A" },
    ],
  });
  DataTableTable.applyChanges(db, {
    id: source.id,
    columns: [
      title,
      select,
      {
        id: "rel",
        title: "关联",
        type: "relation",
        config: { targetTableId: target.id, reverseTitle: "反向" },
      },
    ],
    expectedColumns: source.columns,
    rows: { upsert: [{ id: "a", rel: ["t"] }], remove: [], expected: [{ id: "a", rel: null }] },
  });
  const back = read(target.id);
  DataTableTable.applyChanges(db, {
    id: target.id,
    columns: back.columns.map(column =>
      column.type === "relation"
        ? { ...column, config: { ...(column.config as Record<string, unknown>), limit: "one" } }
        : column
    ),
    expectedColumns: back.columns,
    rows: { upsert: [], remove: [] },
  });
  let release: () => void = () => undefined;
  let first = true;
  await mount(source.id, async () => {
    if (!first) return;
    first = false;
    await new Promise<void>(resolve => (release = resolve));
  });
  await act(async () => {
    state().applyCellChanges({
      addColumns: [],
      insertRows: [],
      columnConfigs: { s: { options: options.slice(0, 2) } },
      patches: [
        { rowId: "b", columnId: "s", value: "B" },
        { rowId: "b", columnId: "rel", value: ["t"] },
      ],
    });
    state().applyCellChanges(
      action === "new"
        ? {
            addColumns: [],
            insertRows: [],
            columnConfigs: { s: { options } },
            patches: [{ rowId: "b", columnId: "s", value: "C" }],
          }
        : {
            addColumns: [],
            insertRows: [{ id: "c", s: "B" }],
            columnConfigs: {},
            patches: [],
          }
    );
  });
  await act(async () => release());
  expect(read(source.id).rows.find(row => row.id === "b")?.s).toBe(action === "new" ? "C" : "A");
  if (action === "reuse") expect(read(source.id).rows.find(row => row.id === "c")?.s).toBe("B");
  const config = read(source.id).columns.find(column => column.id === "s")?.config as {
    options: { id: string }[];
  };
  expect(config.options.map(option => option.id)).toEqual(
    action === "new" ? ["A", "C"] : ["A", "B"]
  );
  await act(async () => state().undo());
  expect(read(source.id).rows.find(row => row.id === "b")?.s).toBe("A");
  expect(read(source.id).rows.some(row => row.id === "c")).toBe(false);
  await act(async () => state().redo());
  expect(read(source.id).rows.find(row => row.id === "b")?.s).toBe(action === "new" ? "C" : "A");
  if (action === "reuse") expect(read(source.id).rows.find(row => row.id === "c")?.s).toBe("B");
});

it.each(["edit", "undo", "undo-prior"])(
  "更早保存失败后再撤销冲突，不恢复已拒绝的值：%s",
  async action => {
    const target = DataTableTable.create(db, {
      columns: [title],
      rows: [{ id: "a", title: "原名" }, { id: "b", title: "原值" }, { id: "c" }],
    });
    const source = DataTableTable.create(db, {
      columns: [
        title,
        { id: "rel", title: "关联", type: "relation", config: { targetTableId: target.id } },
      ],
      rows: [{ id: "s", rel: ["c"] }],
    });
    let release: () => void = () => undefined;
    let requests = 0;
    await mount(target.id, async () => {
      requests++;
      if (requests === 1) {
        await new Promise<void>(resolve => (release = resolve));
        throw new Error("transport unavailable");
      }
      if (requests === 4)
        DataTableTable.applyChanges(db, {
          id: source.id,
          rows: { upsert: [{ id: "s", rel: ["a"] }], remove: [], expected: [{ id: "s", rel: [] }] },
        });
    });
    await act(async () => {
      state().updateCellValue("b", "title", "此前失败");
      state().updateCellValue("a", "title", "合法修改");
      state().deleteRows(["c"]);
      state().undo();
      state().updateCellValue("b", "title", "后续修改");
      if (action !== "edit") state().undo();
      if (action === "undo-prior") state().undo();
    });
    await act(async () => release());
    if (action === "undo-prior") {
      expect(read(target.id).rows.find(row => row.id === "a")?.title).toBe("原名");
      await act(async () => state().redo());
    }
    if (action !== "edit") {
      expect(read(target.id).rows.find(row => row.id === "b")?.title).toBe("原值");
      await act(async () => state().redo());
    }
    expect(read(target.id).rows.find(row => row.id === "b")?.title).toBe("后续修改");
    await act(async () => state().undo());
    expect(read(target.id).rows.find(row => row.id === "b")?.title).toBe("原值");
    expect(state().rows.find(row => row.id === "b")?.title).toBe("原值");
    expect(read(target.id).rows.some(row => row.id === "c")).toBe(false);
    expect(read(target.id).rows.find(row => row.id === "a")?.title).toBe("合法修改");
  }
);

it("重做保存失败后保留随后独立编辑的撤销与重做", async () => {
  const table = DataTableTable.create(db, {
    columns: [title],
    rows: [
      { id: "a", title: "原名" },
      { id: "b", title: "原值" },
    ],
  });
  let waiting = false;
  let release: () => void = () => undefined;
  await mount(table.id, async () => {
    if (!waiting) return;
    waiting = false;
    await new Promise<void>(resolve => (release = resolve));
    throw new Error("transport unavailable");
  });
  await act(async () => state().updateCellValue("b", "title", "已保存"));
  await act(async () => state().undo());
  waiting = true;
  await act(async () => state().redo());
  await act(async () => state().updateCellValue("a", "title", "独立编辑"));
  await act(async () => release());
  expect(read(table.id).rows).toEqual([
    { id: "a", title: "独立编辑" },
    { id: "b", title: "原值" },
  ]);
  await act(async () => state().undo());
  expect(read(table.id).rows).toEqual([
    { id: "a", title: "原名" },
    { id: "b", title: "原值" },
  ]);
  await act(async () => state().redo());
  expect(read(table.id).rows).toEqual([
    { id: "a", title: "独立编辑" },
    { id: "b", title: "原值" },
  ]);
});
