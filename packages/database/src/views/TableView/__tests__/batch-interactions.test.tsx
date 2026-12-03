import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TableView from "..";
import { DatabaseContext } from "../../../DatabaseContext";
import { DatabaseHostContext, type DatabaseSlots } from "../../../DatabaseHostContext";
import { RelationContext } from "../../../RelationHostContext";
import { createDatabaseStore } from "../../../DatabaseStore";
import Database from "../../../Database";
import { defineDatabaseExtension } from "../../../extensions";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import { PasteResultBar } from "../../../components/PasteFeedback";
import type { CellPlugin, ColumnDef, RowData } from "../../../types";
import type { DatabaseViewComponentProps } from "../../types";
import { findElement, requireValue, ResizeObserverStub } from "./helpers";

// 虚拟列表的布局属于浏览器边界；只挂载前几项，仍可按完整虚拟坐标定位。
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    const items = Array.from({ length: count }, (_, index) => ({
      index,
      key: index,
      start: index * 40,
      size: 40,
      end: (index + 1) * 40,
    }));
    return {
      getVirtualItems: () => items.slice(0, 6),
      getTotalSize: () => count * 40,
      getVirtualItemForOffset: (offset: number) =>
        items[Math.max(0, Math.min(count - 1, Math.floor(offset / 40)))],
      scrollToIndex: () => undefined,
      measure: () => undefined,
    };
  },
}));

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/:/g, "\\:") });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(
  options: {
    rows?: RowData[];
    columns?: ColumnDef[];
    slots?: DatabaseSlots;
    props?: Partial<DatabaseViewComponentProps>;
  } = {}
) {
  const columns = options.columns ?? [{ id: "title", title: "名称", type: "text" }];
  const rows = options.rows ?? [
    { id: "a", title: "源" },
    { id: "b", title: "其他" },
  ];
  const config = {
    columnOrder: columns.map(col => col.id),
    rowOrder: rows.map(row => row.id),
    sorts: [],
    filters: null,
  };
  const store = createDatabaseStore(
    columns,
    rows,
    config,
    [
      { id: 1, name: "一", type: "table", order: 0, config },
      { id: 2, name: "二", type: "table", order: 1, config },
    ],
    1,
    plugins
  );
  await act(async () =>
    root.render(
      <div tabIndex={-1} data-owner>
        <DatabaseContext.Provider value={store}>
          <DatabaseHostContext.Provider value={options.slots ?? {}}>
            <RelationContext.Provider value={{ host: null, pluginManager: plugins }}>
              <DndProvider backend={HTML5Backend}>
                <PasteResultBar onShowMark={() => undefined} />
                <TableView
                  pluginManager={plugins}
                  theme="light"
                  readonly={false}
                  {...options.props}
                />
              </DndProvider>
            </RelationContext.Provider>
          </DatabaseHostContext.Provider>
        </DatabaseContext.Provider>
      </div>
    )
  );
  const owner = findElement("[data-owner]", host);
  return { store, owner };
}
const key = async (owner: HTMLElement, value: string, metaKey = false) =>
  act(async () => {
    owner.focus();
    owner.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, metaKey, bubbles: true, cancelable: true })
    );
  });
const button = (label: string, area: ParentNode = host) =>
  [...area.querySelectorAll<HTMLButtonElement>("button")].find(
    item => item.getAttribute("aria-label") === label || item.textContent?.trim() === label
  );
const confirm = () =>
  requireValue([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1));

it.each(["delete", "edit", "column", "view"])(
  "正文准备期间 %s 使旧复制请求失效，重复触发也不会创建第二份",
  async change => {
    let complete: (patch: Partial<RowData>) => void = () => undefined;
    const prepare = vi.fn(
      () =>
        new Promise<Partial<RowData>>(resolve => {
          complete = resolve;
        })
    );
    const { store, owner } = await mount({ slots: { prepareDuplicateRow: prepare } });
    await act(async () => store.getState().setCheckedRowIds(["a"]));
    await key(owner, "d", true);
    await key(owner, "d", true);
    expect(prepare).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (change === "delete") store.getState().deleteRow("a");
      if (change === "edit") store.getState().updateCellValue("a", "title", "已修改");
      if (change === "column") store.getState().editColumn("title", { title: "新列名" });
      if (change === "view") store.getState().setActiveViewId(2);
    });
    const before = store.getState().rows;
    await act(async () => complete({ bodyRef: 99 }));
    expect(store.getState().rows).toEqual(before);
  }
);

it("多行克隆中途失败不提交部分副本，成功复制仍可一步撤销和重做", async () => {
  let fail = true;
  const prepare = vi.fn(async (row: RowData) =>
    row.id === "b" && fail ? null : { bodyRef: row.id === "a" ? 101 : 102 }
  );
  const { store, owner } = await mount({ slots: { prepareDuplicateRow: prepare } });
  await act(async () => store.getState().setCheckedRowIds(["a", "b"]));
  await key(owner, "d", true);
  expect(store.getState().rows.map(row => row.id)).toEqual(["a", "b"]);
  fail = false;
  await key(owner, "d", true);
  expect(store.getState().projection.rows.map(row => row.bodyRef ?? null)).toEqual([
    null,
    null,
    101,
    102,
  ]);
  expect(store.getState().checkedRowIds).toEqual(
    store
      .getState()
      .rows.slice(2)
      .map(row => row.id)
  );
  await act(async () => store.getState().undo());
  expect(store.getState().rows.map(row => row.id)).toEqual(["a", "b"]);
  expect(store.getState().batchFeedback).toBeNull();
  await act(async () => store.getState().redo());
  expect(store.getState().projection.rows.map(row => row.bodyRef ?? null)).toEqual([
    null,
    null,
    101,
    102,
  ]);
});

it("复制准备期间卸载实例后，晚到的结果不会再修改旧 Store", async () => {
  let finish: (patch: Partial<RowData>) => void = () => undefined;
  const { store, owner } = await mount({
    slots: {
      prepareDuplicateRow: () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    },
  });
  await act(async () => store.getState().setCheckedRowIds(["a"]));
  await key(owner, "d", true);
  const before = store.getState().rows;
  await act(async () => root.render(null));
  await act(async () => finish({ bodyRef: 99 }));
  expect(store.getState().rows).toEqual(before);
});

it.each([{ readonly: true }, { config: { allowDeleteRow: false } }])(
  "禁止删除的实例没有行菜单删除入口，也不会响应删除快捷键：%j",
  async props => {
    const { store, owner } = await mount({ props });
    const row = requireValue(findElement('[data-cell="a:title"]', host).parentElement);
    await act(async () => findElement<HTMLButtonElement>("button", row).click());
    expect(
      document.querySelector(
        '[role="menu"][data-open="true"] [role="menuitem"][data-danger="true"]'
      )
    ).toBeNull();
    await act(async () => store.getState().setCheckedRowIds(["a"]));
    await key(owner, "Delete");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(store.getState().rows.map(row => row.id)).toEqual(["a", "b"]);
  }
);

it("自定义删除失败保留未完成行，重试不会再次删除已成功的行", async () => {
  let fail = true;
  let applyRemoval: (id: string) => void = () => undefined;
  const remove = vi.fn(async (id: string) => {
    if (id === "b" && fail) throw new Error("transport unavailable");
    applyRemoval(id);
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { store } = await mount({
    rows: [{ id: "a" }, { id: "b" }, { id: "c" }],
    props: { onRowDelete: remove },
  });
  applyRemoval = id =>
    store
      .getState()
      .dispatch({ type: "rows.apply", changes: { upsert: [], remove: [id] } }, "external");
  await act(async () => store.getState().setCheckedRowIds(["a", "b", "c"]));
  await act(async () => requireValue(button("删除")).click());
  await act(async () => confirm().click());
  expect(store.getState().rows.map(row => row.id)).toEqual(["b", "c"]);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(store.getState().checkedRowIds).toEqual(["b", "c"]);
  fail = false;
  await act(async () => confirm().click());
  expect(store.getState().rows).toEqual([]);
  expect(remove.mock.calls.filter(([id]) => id === "a")).toHaveLength(1);
});

it("只勾选一行删除也会展示实际关联目标", async () => {
  const { store } = await mount({
    columns: [
      { id: "title", title: "名称", type: "text" },
      {
        id: "r",
        title: "关联",
        type: "relation",
        config: { targetTableId: 2, reverseColumnId: "back" },
      },
    ],
    rows: [{ id: "a", title: "源", r: ["target"] }],
    slots: { hasRowBody: () => true },
  });
  const targetTitle = "独立项目表";
  await act(async () => {
    store.getState().dispatch(
      {
        type: "related.receive",
        related: {
          tables: new Map([
            [
              2,
              {
                id: 2,
                title: targetTitle,
                columns: [{ id: "title", title: "名称", type: "text" }],
                rows: [{ id: "target", title: "目标" }],
              },
            ],
          ]),
          missing: new Set(),
        },
      },
      "external"
    );
    store.getState().setCheckedRowIds(["a"]);
  });
  await act(async () => requireValue(button("删除")).click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(targetTitle);
});

it("进入行勾选后粘贴撤销入口收起，不与批量操作条叠放", async () => {
  const { store } = await mount();
  await act(async () =>
    store.getState().setClipboardState({
      pasteResult: { written: 2, newRows: 0, newColumns: 0, invalid: 0, skipped: 0, nonce: 1 },
    })
  );
  expect(button("撤销")).toBeInstanceOf(HTMLButtonElement);
  await act(async () => store.getState().setCheckedRowIds(["a"]));
  expect(button("撤销")).toBeUndefined();
  await act(async () => store.getState().clearCheckedRows());
  expect(button("撤销")).toBeUndefined();
});

it.each([
  { columnId: "a", frozenColumnCount: 1, pointerX: 150, value: 5 },
  { columnId: "b", frozenColumnCount: 2, pointerX: 350, value: 6 },
])("横向滚动后向下填充冻结列 $columnId 不会覆盖源行的其他列", async options => {
  vi.useFakeTimers();
  const rows = [
    { id: "r0", a: 5, b: 6, c: 30, d: 40, e: 50 },
    { id: "r1", a: 0, b: 0, c: 0, d: 0, e: 0 },
  ];
  const { store } = await mount({
    rows,
    columns: ["a", "b", "c", "d", "e"].map(id => ({
      id,
      title: id,
      type: "number",
      width: 200,
    })),
  });
  await act(async () => {
    store.getState().setViewOptions("table", { frozenColumnCount: options.frozenColumnCount });
    store.getState().selectCell("r0", options.columnId);
  });
  const scroll = findElement("[data-table-scroll]", host);
  scroll.scrollLeft = 600;
  vi.spyOn(findElement("[data-table-body]", host), "getBoundingClientRect").mockImplementation(
    () => new DOMRect(-scroll.scrollLeft, 40, 1092, 80)
  );
  const cell = findElement(`[data-cell="r0:${options.columnId}"]`, host);
  // 冻结区仍在视口原位；旧命中逻辑会把这次纵向拖动误判为横向填充。
  await act(async () =>
    findElement('button[aria-label="fill-handle"]', cell).dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, clientX: options.pointerX, clientY: 79 })
    )
  );
  await act(async () =>
    window.dispatchEvent(
      new MouseEvent("mousemove", { buttons: 1, clientX: options.pointerX, clientY: 100 })
    )
  );
  await act(async () => window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
  expect(store.getState().rows).toEqual([
    rows[0],
    { ...rows[1], [options.columnId]: options.value },
  ]);
  await act(async () => store.getState().undo());
  expect(store.getState().rows).toEqual(rows);
});

it("定位被冻结区覆盖的单元格会滚回可见区域，定位冻结格保持横向位置", async () => {
  const { store } = await mount({
    columns: ["a", "b", "c", "d"].map(id => ({ id, title: id, type: "number", width: 200 })),
  });
  await act(async () => store.getState().setViewOptions("table", { frozenColumnCount: 1 }));
  const scroll = findElement("[data-table-scroll]", host);
  scroll.scrollLeft = 200;
  Object.defineProperty(scroll, "clientWidth", { value: 600 });
  vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 200));
  const covered = findElement('[data-cell="a:b"]', host);
  vi.spyOn(covered, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(252 - scroll.scrollLeft, 40, 200, 40)
  );
  await act(async () => store.getState().requestCellReveal({ rowId: "a", columnId: "b" }));
  expect(scroll.scrollLeft).toBe(0);

  scroll.scrollLeft = 200;
  const frozen = findElement('[data-cell="a:a"]', host);
  vi.spyOn(frozen, "scrollIntoView").mockImplementation(() => {
    scroll.scrollLeft = 0;
  });
  await act(async () => store.getState().requestCellReveal({ rowId: "a", columnId: "a" }));
  expect(scroll.scrollLeft).toBe(200);
});

it.each([false, true])("填充拖出可视区时自动滚动并越过分组头，Option=%s", async altKey => {
  vi.useFakeTimers();
  const rows = Array.from({ length: 24 }, (_, index) => ({
    id: `r${index}`,
    n: index === 0 ? 5 : null,
    group: index < 4 ? "A" : "B",
  }));
  const { store } = await mount({
    rows,
    columns: [
      { id: "n", title: "数字", type: "number" },
      { id: "group", title: "分组", type: "text", readonly: true },
    ],
  });
  await act(async () => {
    store.getState().setGroupBy({ id: "g", fieldId: "group" });
    store.getState().selectCell("r0", "n");
  });
  const cell = findElement('[data-cell="r0:n"]', host);
  const body = requireValue(cell.closest<HTMLElement>("[data-table-body]"));
  const scroll = requireValue(body.closest<HTMLElement>("[data-table-scroll]"));
  Object.defineProperties(scroll, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1040 },
    clientWidth: { value: 600 },
    scrollWidth: { value: 600 },
  });
  vi.spyOn(scroll, "getBoundingClientRect").mockImplementation(() => ({
    top: 0,
    bottom: 200,
    left: 0,
    right: 600,
    width: 600,
    height: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }));
  vi.spyOn(body, "getBoundingClientRect").mockImplementation(() => ({
    top: 40 - scroll.scrollTop,
    bottom: 1080 - scroll.scrollTop,
    left: 0,
    right: 600,
    width: 600,
    height: 1040,
    x: 0,
    y: 40 - scroll.scrollTop,
    toJSON: () => ({}),
  }));
  await act(async () =>
    findElement('button[aria-label="fill-handle"]', cell).dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, clientX: 200, clientY: 100 })
    )
  );
  await act(async () =>
    window.dispatchEvent(new MouseEvent("mousemove", { buttons: 1, clientX: 200, clientY: 205 }))
  );
  if (altKey)
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true }))
    );
  await act(async () => vi.advanceTimersByTime(16 * 16));
  await act(async () => window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
  expect(scroll.scrollTop).toBeGreaterThan(0);
  expect(host.querySelector('[data-cell="r6:n"]')).toBeNull();
  expect(store.getState().rows.find(row => row.id === "r6")?.n).toBe(altKey ? 11 : 5);
  expect(store.getState().rows.find(row => row.id === "r6")?.group).toBe("B");
  await act(async () => store.getState().undo());
  expect(store.getState().rows.find(row => row.id === "r6")?.n).toBeNull();
});

it("从选区按回车打开改值面板后，取消会还焦到真实单元格", async () => {
  const { store, owner } = await mount();
  await act(async () =>
    store
      .getState()
      .selectRange({ rowId: "a", columnId: "title" }, { rowId: "b", columnId: "title" })
  );
  await key(owner, "Enter");
  const input = findElement<HTMLInputElement>('[role="dialog"] input');
  input.focus();
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    )
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(findElement('[data-cell="b:title"]', host));
});

it.each(["row", "column", "virtual"])(
  "快捷改值的锚点因 %s 消失后回退到数据库根节点",
  async cause => {
    let captured: ReturnType<typeof createDatabaseStore> | null = null;
    const config = { columnOrder: ["title"], rowOrder: ["a", "b"], sorts: [], filters: null };
    const extensions = [
      defineDatabaseExtension({
        id: "test.focus",
        create: () => ({
          views: [
            {
              type: "test.focus",
              name: "Focus",
              icon: () => null,
              Component: props => {
                captured = useContext(DatabaseContext);
                return <TableView {...props} />;
              },
            },
          ],
        }),
      }),
    ];
    await act(async () =>
      root.render(
        <DndProvider backend={HTML5Backend}>
          <Database
            columns={[{ id: "title", title: "名称", type: "text" }]}
            data={[{ id: "a" }, { id: "b" }]}
            views={[{ id: 1, name: "Table", type: "test.focus", order: 0, config }]}
            viewConfig={config}
            activeViewId={1}
            extensions={extensions}
          />
        </DndProvider>
      )
    );
    const store = requireValue<ReturnType<typeof createDatabaseStore>>(captured);
    const owner = findElement<HTMLElement>('[tabindex="-1"]', host);
    await act(async () =>
      store
        .getState()
        .selectRange({ rowId: "a", columnId: "title" }, { rowId: "b", columnId: "title" })
    );
    await key(owner, "Enter");
    const input = findElement<HTMLInputElement>('[role="dialog"][data-open="true"] input');
    input.focus();
    await act(async () => {
      if (cause === "row")
        store
          .getState()
          .dispatch({ type: "rows.apply", changes: { upsert: [], remove: ["b"] } }, "external");
      else if (cause === "column") store.getState().deleteColumn("title");
      else findElement('[data-cell="b:title"]', host).remove();
    });
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      )
    );
    expect(document.querySelector('[role="dialog"][data-open="true"]')).toBeNull();
    expect(document.activeElement === owner).toBe(true);
  }
);

it.each(["move", "alt", "alt-release", "escape", "blur"])(
  "%s 与释放合并渲染时按最新指针、按键和取消状态填充",
  async action => {
    vi.useFakeTimers();
    const { store } = await mount({
      columns: [{ id: "n", title: "数字", type: "number" }],
      rows: [
        { id: "a", n: 5 },
        { id: "b", n: null },
      ],
    });
    await act(async () => store.getState().selectCell("a", "n"));
    const cell = findElement('[data-cell="a:n"]', host);
    const body = requireValue(cell.parentElement?.parentElement?.parentElement);
    vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 80));
    await act(async () =>
      findElement('button[aria-label="fill-handle"]', cell).dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          clientX: 200,
          clientY: 39,
          altKey: action === "alt-release",
        })
      )
    );
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          buttons: 1,
          clientX: 200,
          clientY: 65,
          altKey: action === "alt-release",
        })
      );
      if (action === "alt")
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", altKey: true }));
      if (action === "alt-release")
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", altKey: false }));
      if (action === "escape")
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      if (action === "blur") window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 200, clientY: 65 }));
    });
    expect(store.getState().rows.find(r => r.id === "b")?.n).toBe(
      action === "escape" || action === "blur" ? null : action === "alt" ? 6 : 5
    );
  }
);

it("完成填充后切换只读会收起选项并保留原值", async () => {
  const config = { columnOrder: ["n"], rowOrder: ["a", "b"], sorts: [], filters: null };
  const store = createDatabaseStore(
    [{ id: "n", title: "Number", type: "number" }],
    [
      { id: "a", n: 5 },
      { id: "b", n: 5 },
    ],
    config,
    [{ id: 1, name: "Table", type: "table", order: 0, config }],
    1,
    plugins
  );
  const render = (readonly: boolean) =>
    root.render(
      <div tabIndex={-1} data-owner>
        <DatabaseContext.Provider value={store}>
          <DatabaseHostContext.Provider value={{}}>
            <RelationContext.Provider value={{ host: null, pluginManager: plugins }}>
              <DndProvider backend={HTML5Backend}>
                <TableView pluginManager={plugins} theme="light" readonly={readonly} />
              </DndProvider>
            </RelationContext.Provider>
          </DatabaseHostContext.Provider>
        </DatabaseContext.Provider>
      </div>
    );
  await act(async () => render(false));
  await act(async () => {
    store.getState().selectRange({ rowId: "a", columnId: "n" }, { rowId: "b", columnId: "n" });
    store.getState().commitHistory();
    store.getState().setLastFill({
      source: { rowIds: ["a"], columnIds: ["n"] },
      target: { direction: "down", range: { rowIds: ["b"], columnIds: ["n"] } },
      mode: "copy",
      modes: ["copy", "series"],
      sourceSnapshot: new Map([["a:n", 5]]),
      historyRevision: store.getState().historyRevision,
    });
  });
  const options = requireValue(button("填充选项"));
  await act(async () => options.click());
  expect(document.querySelector('[role="menu"][data-open="true"]')).not.toBeNull();
  await act(async () => render(true));
  expect(store.getState().lastFill).toBeNull();
  expect(options.isConnected).toBe(false);
  expect(document.querySelector('[role="menu"][data-open="true"]')).toBeNull();
  expect(host.querySelector('button[aria-label="fill-handle"]')).toBeNull();
  expect(store.getState().rows.find(row => row.id === "b")?.n).toBe(5);
});

it("跨列补建选项的填充预览与提交值一致", async () => {
  vi.useFakeTimers();
  const cols = [
    {
      id: "a",
      title: "A",
      type: "select",
      config: { options: [{ id: "done-a", name: "Done", color: "blue" }] },
    },
    {
      id: "b",
      title: "B",
      type: "select",
      config: { options: [{ id: "old", name: "Old", color: "blue" }] },
    },
  ];
  const { store } = await mount({ columns: cols, rows: [{ id: "r", a: "done-a", b: "old" }] });
  await act(async () => store.getState().selectCell("r", "a"));
  const cell = findElement('[data-cell="r:a"]', host);
  const body = requireValue(cell.parentElement?.parentElement?.parentElement);
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 40));
  await act(async () =>
    findElement('button[aria-label="fill-handle"]', cell).dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, clientX: 250, clientY: 20 })
    )
  );
  await act(async () =>
    window.dispatchEvent(new MouseEvent("mousemove", { buttons: 1, clientX: 352, clientY: 20 }))
  );
  const preview = findElement('[data-cell="r:b"]', host).textContent;
  await act(async () =>
    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 352, clientY: 20 }))
  );
  const committed = findElement('[data-cell="r:b"]', host).textContent;
  expect(preview).toBe(cols[0].config.options[0].name);
  expect(committed).toBe(cols[0].config.options[0].name);
});

it("删除影响读取等待时不能提交，读取失败后可重试再删除", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let reject!: (error: Error) => void;
  const readImpact = vi.fn(
    () =>
      new Promise<{ bodyCount: number; relationRowCount: number; relationTables: string[] }>(
        (_resolve, fail) => {
          reject = fail;
        }
      )
  );
  const { store } = await mount({ slots: { getRowDeleteImpact: readImpact } });
  await act(async () => store.getState().setCheckedRowIds(["a"]));
  await act(async () => requireValue(button("删除")).click());
  expect(confirm().disabled).toBe(true);
  await act(async () => {
    reject(new Error("读取失败"));
  });
  expect(confirm().disabled).toBe(true);
  expect(store.getState().rows.map(row => row.id)).toEqual(["a", "b"]);
  readImpact.mockImplementation(async () => ({
    bodyCount: 1,
    relationRowCount: 1,
    relationTables: ["来源表"],
  }));
  await act(async () => requireValue(button("重试", document)).click());
  expect(confirm().disabled).toBe(false);
  await act(async () => confirm().click());
  expect(store.getState().rows.map(row => row.id)).toEqual(["b"]);
});
