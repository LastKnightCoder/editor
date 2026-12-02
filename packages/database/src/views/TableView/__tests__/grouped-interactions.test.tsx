import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import type { Virtualizer, VirtualizerOptions } from "@tanstack/react-virtual";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TableView from "..";
import Database from "../../../Database";
import { DatabaseContext } from "../../../DatabaseContext";
import { RelationContext } from "../../../RelationHostContext";
import { createDatabaseStore } from "../../../DatabaseStore";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef, TableViewConfig } from "../../../types";
import type { DatabaseViewComponentProps } from "../../types";
import { findElement, requireValue, ResizeObserverStub } from "./helpers";

let virtualizer: Virtualizer<HTMLDivElement, Element>;
// 仅替换 jsdom 缺失的视口观测；索引、缓存和重测使用真实虚拟器。
vi.mock("@tanstack/react-virtual", async importOriginal => {
  const actual = await importOriginal<typeof import("@tanstack/react-virtual")>();
  return {
    ...actual,
    useVirtualizer: (options: VirtualizerOptions<HTMLDivElement, Element>) => {
      virtualizer = actual.useVirtualizer({
        ...options,
        initialRect: { width: 800, height: 600 },
        observeElementRect: (_instance, callback) => {
          callback({ width: 800, height: 600 });
        },
        observeElementOffset: (_instance, callback) => {
          callback(0, false);
        },
        scrollToFn: () => undefined,
      });
      return virtualizer;
    },
  };
});

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/:/g, "\\:") });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(
  props: Partial<DatabaseViewComponentProps> = {},
  extra: Partial<TableViewConfig> = {}
) {
  const columns: ColumnDef[] = [
    { id: "amount", title: "金额", type: "number", isPrimary: true },
    { id: "group", title: "分组", type: "text" },
  ];
  const rows = [
    { id: "a", amount: 10, group: "A" },
    { id: "b", amount: 20, group: "A" },
    { id: "c", amount: 5, group: "B" },
  ];
  const config: TableViewConfig = {
    columnOrder: ["amount", "group"],
    rowOrder: ["a", "b", "c"],
    groupBy: { id: "g", fieldId: "group" },
    sorts: [],
    filters: null,
    ...extra,
  };
  const store = createDatabaseStore(columns, rows, config, undefined, undefined, plugins);
  await act(async () =>
    root.render(
      <DatabaseContext.Provider value={store}>
        <RelationContext.Provider value={{ host: null, pluginManager: plugins }}>
          <DndProvider backend={HTML5Backend}>
            <TableView theme="light" readonly={false} pluginManager={plugins} {...props} />
          </DndProvider>
        </RelationContext.Provider>
      </DatabaseContext.Provider>
    )
  );
  return store;
}

async function rowAction(rowId: string, label: string) {
  await act(async () =>
    findElement(`[data-cell="${rowId}:amount"]`, container).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    )
  );
  const action = [
    ...document.querySelectorAll<HTMLElement>('[role="menu"][data-open="true"] [data-menu-item]'),
  ].find(item => item.dataset.label === label);
  if (!action) throw new Error(`缺少行操作 ${label}`);
  await act(async () => action.click());
}

it("组数和行数不变的重新分组会重建异构偏移，纯选择不重建列表", async () => {
  const store = await mount();
  expect(virtualizer.getVirtualItems().map(item => item.size)).toEqual([40, 40, 40, 56, 40]);
  const measurements = virtualizer.getVirtualItems();
  await act(async () => store.getState().selectCell("a", "amount"));
  expect(virtualizer.getVirtualItems()).toBe(measurements);
  await act(async () => store.getState().updateCellValue("b", "group", "B"));
  expect(virtualizer.getVirtualItems().map(item => [item.start, item.size])).toEqual([
    [0, 40],
    [40, 40],
    [80, 56],
    [136, 40],
    [176, 40],
  ]);
  await act(async () =>
    findElement<HTMLButtonElement>('button[title="A"][aria-expanded]', container).click()
  );
  expect(virtualizer.getVirtualItems().map(item => item.size)).toEqual([40, 40, 40, 40]);
  await act(async () => store.getState().requestCellReveal({ rowId: "a", columnId: "amount" }));
  expect(
    findElement<HTMLButtonElement>('button[title="A"][aria-expanded]', container).getAttribute(
      "aria-expanded"
    )
  ).toBe("true");
  expect(store.getState().selectedCell).toEqual({ rowId: "a", columnId: "amount" });
});

it("全部折叠仍保留首列小计与总计数据", async () => {
  const store = await mount({}, { footer: { amount: { kind: "aggregate", op: "sum" } } });
  expect(
    [...container.querySelectorAll('[data-group-subtotal="amount"]')].map(cell => cell.textContent)
  ).toEqual([expect.stringContaining("30"), expect.stringContaining("5")]);
  await act(async () =>
    store.getState().setViewOptions("table", {
      collapsedGroups: store.getState().projection.groups.map(group => group.key),
    })
  );
  expect(store.getState().projection.rows).toEqual([]);
  expect(
    [...container.querySelectorAll('[data-group-subtotal="amount"]')].map(cell => cell.textContent)
  ).toEqual([expect.stringContaining("30"), expect.stringContaining("5")]);
  expect(store.getState().projection.allRows.map(row => row.amount)).toEqual([10, 20, 5]);
});

it("同一拍折叠再定位也会滚动到目标字段，不被重复定位序号跳过", async () => {
  const store = await mount();
  await act(async () => store.getState().requestCellReveal({ rowId: "a", columnId: "amount" }));
  const target = findElement('[data-cell="a:group"]', container);
  const scroll = vi.spyOn(target, "scrollIntoView");
  const group = requireValue(store.getState().projection.groups.find(item => item.label === "A"));
  await act(async () => {
    store.getState().setViewOptions("table", { collapsedGroups: [group.key] });
    store.getState().requestCellReveal({ rowId: "a", columnId: "group" });
  });
  expect(scroll).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  expect(store.getState().selectedCell).toEqual({ rowId: "a", columnId: "group" });
});

it("焦点位于分组按钮时，回车交给按钮而不编辑另一行的选中格", async () => {
  const columns: ColumnDef[] = [
    { id: "amount", title: "金额", type: "number" },
    { id: "group", title: "分组", type: "text" },
  ];
  const config: TableViewConfig = {
    columnOrder: ["amount", "group"],
    rowOrder: ["a", "b"],
    groupBy: { id: "g", fieldId: "group" },
    sorts: [],
    filters: null,
  };
  await act(async () =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <Database
          columns={columns}
          data={[
            { id: "a", amount: 10, group: "A" },
            { id: "b", amount: 20, group: "B" },
          ]}
          viewConfig={config}
          views={[{ id: 1, type: "table", name: "Table", order: 0, config }]}
          activeViewId={1}
        />
      </DndProvider>
    )
  );
  await act(async () =>
    findElement('[data-cell="b:amount"]', container).dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    )
  );
  const toggle = findElement<HTMLButtonElement>('button[title="A"][aria-expanded]', container);
  await act(async () => {
    toggle.focus();
    toggle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
  });
  expect(container.querySelector('[contenteditable="true"]')).toBeNull();
  expect(container.querySelector('[data-cell="b:amount"]')).not.toBeNull();
});

it.each(["在上方插入行", "在下方插入行"])("分组内%s继承组值并可一步撤销重做", async action => {
  const store = await mount();
  await rowAction("b", action);
  const added = store.getState().rows.find(row => !["a", "b", "c"].includes(row.id));
  if (!added) throw new Error("未插入行");
  expect(added.group).toBe("A");
  expect(store.getState().projection.rowIds).toEqual(
    action === "在上方插入行" ? ["a", added.id, "b", "c"] : ["a", "b", added.id, "c"]
  );
  expect(store.getState().cellRevealRequest).toMatchObject({ rowId: added.id, columnId: "amount" });
  await act(async () => store.getState().undo());
  expect(store.getState().projection.rowIds).toEqual(["a", "b", "c"]);
  await act(async () => store.getState().redo());
  expect(store.getState().rows.find(row => row.id === added.id)?.group).toBe("A");
});

it("插入结果被筛选隐藏时打开新行详情，不留下不可见的选中格", async () => {
  const onRowDetailOpen = vi.fn();
  const store = await mount(
    { onRowDetailOpen },
    {
      filters: {
        id: "filter",
        type: "group",
        logic: "and",
        children: [
          { id: "condition", type: "condition", fieldId: "amount", operator: "大于", value: 0 },
        ],
      },
    }
  );
  await rowAction("a", "在下方插入行");
  const added = store.getState().rows.find(row => !["a", "b", "c"].includes(row.id));
  if (!added) throw new Error("未插入行");
  expect(onRowDetailOpen).toHaveBeenCalledWith(expect.objectContaining({ id: added.id }));
  expect(store.getState().selectedCell).toBeNull();
  expect(store.getState().projection.rowIds).not.toContain(added.id);
});

it("不能消费分组默认值的宿主隐藏组内新增，普通新增仍交给宿主", async () => {
  const onRowAdd = vi.fn();
  const store = await mount({ onRowAdd, config: { allowAddRowInGroup: false } });
  expect(container.querySelector('button[aria-label="在此组添加行"]')).toBeNull();
  const add = requireValue(
    [...container.querySelectorAll("button")].find(
      button => button.textContent?.trim() === "添加行"
    )
  );
  await act(async () => add.click());
  expect(onRowAdd).toHaveBeenCalledWith();
  expect(store.getState().rows.map(row => row.id)).toEqual(["a", "b", "c"]);
});

it("折叠选区中间的组会取消在途填充，即使两端仍可见", async () => {
  const store = await mount();
  let targetId = "";
  await act(async () => {
    store.getState().updateCellValue("b", "group", "B");
    store.getState().updateCellValue("c", "group", "C");
    targetId = store.getState().addRow({ group: "C" });
    store
      .getState()
      .selectRange({ rowId: "a", columnId: "amount" }, { rowId: "c", columnId: "amount" });
  });
  const handle = findElement(
    'button[aria-label="fill-handle"]',
    findElement('[data-cell="c:amount"]', container)
  );
  await act(async () =>
    handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 80, clientY: 10 }))
  );
  await act(async () =>
    window.dispatchEvent(new MouseEvent("mousemove", { buttons: 1, clientX: 80, clientY: 1000 }))
  );
  await act(async () =>
    findElement<HTMLButtonElement>('button[title="B"][aria-expanded]', container).click()
  );
  expect(store.getState().selectedCell).toEqual({ rowId: "c", columnId: "amount" });
  await act(async () => window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
  expect(store.getState().rows.find(row => row.id === targetId)?.amount).toBeNull();
});

it.each(["readonly", "search"])("%s 条件禁止位置插行", async mode => {
  const store = await mount();
  await act(async () => {
    if (mode === "readonly") store.getState().editColumn("group", { readonly: true });
    else store.getState().setQuery({ text: "A" });
  });
  await act(async () =>
    findElement('[data-cell="a:amount"]', container).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    )
  );
  const action = requireValue(
    [
      ...document.querySelectorAll<HTMLElement>('[role="menu"][data-open="true"] [data-menu-item]'),
    ].find(item => item.dataset.label === "在下方插入行")
  );
  expect(action.getAttribute("data-disabled")).toBe("true");
  await act(async () => action.click());
  expect(store.getState().rows.map(row => row.id)).toEqual(["a", "b", "c"]);
});

it("内联建列转完整弹窗保留插列锚点，浮层内操作不清空单元格选区", async () => {
  const store = await mount();
  await act(async () => store.getState().selectCell("a", "amount"));
  const headerMenu = requireValue(
    [...container.querySelectorAll<HTMLButtonElement>('button[title="列操作"]')].at(-1)
  );
  await act(async () => headerMenu.click());
  const insert = requireValue(
    [
      ...document.querySelectorAll<HTMLElement>('[role="menu"][data-open="true"] [data-menu-item]'),
    ].find(item => item.dataset.label === "在左侧插入列")
  );
  await act(async () => insert.click());
  const input = findElement<HTMLInputElement>('[role="dialog"] input');
  await act(async () => input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  expect(store.getState().selectedCell).toEqual({ rowId: "a", columnId: "amount" });
  const configure = requireValue(
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button =>
      button.textContent?.includes("先配置格式或选项")
    )
  );
  await act(async () => configure.click());
  const save = requireValue(
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      button => button.textContent?.trim() === "保存"
    )
  );
  await act(async () => save.click());
  const added = store.getState().columns.find(column => !["amount", "group"].includes(column.id));
  if (!added) throw new Error("未建列");
  expect(store.getState().projection.columnIds).toEqual(["amount", added.id, "group"]);
});
