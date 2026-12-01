import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useRelatedRowFrame } from "../RelatedRowFrame";
import { DatabaseContext } from "../../../DatabaseContext";
import { RelationContext, type DatabaseRelationHost } from "../../../RelationHostContext";
import { createDatabaseStore } from "../../../DatabaseStore";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef } from "../../../types";
import RowDetailModal from "../index";

const manager = new PluginManager();
manager.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
const text = manager.getPlugin("text");
if (!text) throw new Error("缺少文本字段");
manager.replacePlugin({
  ...text,
  Editor: ({ value, onCellValueChange, onFinishEdit }) => (
    <input
      value={value ?? ""}
      onInput={event => onCellValueChange(event.currentTarget.value)}
      onBlur={() => onFinishEdit()}
    />
  ),
});
const columns: ColumnDef[] = [
  { id: "title", title: "标题", type: "text", isPrimary: true },
  { id: "note", title: "备注", type: "text" },
];
const noop = () => undefined;
let root: Root;
let element: HTMLDivElement;
let store: ReturnType<typeof createDatabaseStore>;
let host: DatabaseRelationHost;
let targetValue: string;
let receivedExpected: unknown;
const frame = { targetId: 2, rowId: "target" };
function Frame() {
  const view = useRelatedRowFrame({
    frame,
    backTitle: "父行",
    theme: "light",
    readonly: false,
    pluginManager: manager,
    onBack: noop,
    onClose: noop,
    commitSelf: noop,
  });
  return view?.body;
}
function receive(note: string) {
  targetValue = note;
  store.getState().dispatch(
    {
      type: "related.receive",
      related: {
        selfId: 1,
        tables: new Map([
          [2, { id: 2, title: "目标", columns, rows: [{ id: "target", title: "目标行", note }] }],
        ]),
        missing: new Set(),
      },
    },
    "external"
  );
}
async function render(child: React.ReactNode) {
  await act(async () =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <DatabaseContext.Provider value={store}>
          <RelationContext.Provider value={{ host, pluginManager: manager }}>
            {child}
          </RelationContext.Provider>
        </DatabaseContext.Provider>
      </DndProvider>
    )
  );
}
beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  store = createDatabaseStore(
    columns,
    [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta" },
    ],
    undefined,
    undefined,
    undefined,
    manager
  );
  host = {
    related: { selfId: 1, tables: new Map(), missing: new Set() },
    listTargets: async () => [],
    patchRow: async (_tableId, _rowId, patch, expected) => {
      receivedExpected = expected.note;
      if (expected.note !== targetValue) return false;
      targetValue = patch.note as string;
      return true;
    },
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
});

it("编辑期间目标变化时提交原始预期值，拒绝覆盖并保留草稿", async () => {
  receive("原值");
  await render(<Frame />);
  await act(async () =>
    [...element.querySelectorAll("div")].find(item => item.textContent === "原值")?.click()
  );
  const editor = element.querySelector("input");
  if (!editor) throw new Error("编辑器未打开");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      editor,
      "本地草稿"
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => receive("其他操作的新值"));
  await act(async () => editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(receivedExpected).toBe("原值");
  expect(targetValue).toBe("其他操作的新值");
  expect(element.querySelector("input")?.value).toBe("本地草稿");
});

it("目标变化时未修改的编辑器关闭不会覆盖新值", async () => {
  receive("原值");
  await render(<Frame />);
  await act(async () =>
    [...element.querySelectorAll("div")].find(item => item.textContent === "原值")?.click()
  );
  const editor = element.querySelector("input");
  if (!editor) throw new Error("编辑器未打开");
  await act(async () => receive("其他操作的新值"));
  await act(async () => editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(targetValue).toBe("其他操作的新值");
  expect(element.querySelector("input")).toBeNull();
});

it("已打开的详情消费另一行请求后切换行身份", async () => {
  const detail = (rowId: string) => (
    <RowDetailModal
      rowId={rowId}
      columns={columns}
      pluginManager={manager}
      theme="light"
      onClose={noop}
    />
  );
  await render(detail("a"));
  await render(detail("b"));
  expect(document.querySelector("textarea")?.value).toBe("Beta");
});

it("连续叠开关联行后 Esc 逐层返回，最后一次才关闭根详情", async () => {
  const rootColumns: ColumnDef[] = [
    columns[0],
    { id: "relation", title: "关联", type: "relation", config: { targetTableId: 2 } },
  ];
  const targetColumns: ColumnDef[] = [
    columns[0],
    { id: "next", title: "后续", type: "relation", config: { targetTableId: 3 } },
  ];
  store.getState().dispatch(
    {
      type: "dataset.receive",
      columns: rootColumns,
      rows: [{ id: "a", title: "Alpha", relation: ["target"] }],
    },
    "external"
  );
  store.getState().dispatch(
    {
      type: "related.receive",
      related: {
        selfId: 1,
        tables: new Map([
          [
            2,
            {
              id: 2,
              title: "第二表",
              columns: targetColumns,
              rows: [{ id: "target", title: "Beta", next: ["third"] }],
            },
          ],
          [
            3,
            {
              id: 3,
              title: "第三表",
              columns: [columns[0]],
              rows: [{ id: "third", title: "Gamma" }],
            },
          ],
        ]),
        missing: new Set(),
      },
    },
    "external"
  );
  let closed = false;
  await render(
    <RowDetailModal
      rowId="a"
      columns={rootColumns}
      pluginManager={manager}
      theme="light"
      readonly
      onClose={() => {
        closed = true;
      }}
    />
  );
  const open = async (title: string) => {
    const row = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
      item => item.textContent === title
    );
    if (!row) throw new Error("关联行未出现");
    await act(async () => row.click());
  };
  const escape = async () => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
    if (!dialog) throw new Error("详情未打开");
    await act(async () =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      )
    );
  };
  await open("Beta");
  await open("Gamma");
  await escape();
  expect(document.querySelector("h2")?.textContent).toBe("Beta");
  expect(closed).toBe(false);
  await escape();
  expect(document.querySelector("textarea")?.value).toBe("Alpha");
  expect(closed).toBe(false);
  await escape();
  expect(closed).toBe(true);
});
