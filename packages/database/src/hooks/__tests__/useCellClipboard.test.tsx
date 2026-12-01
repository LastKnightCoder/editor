import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { useCellClipboard } from "../useCellClipboard";
import { createDatabaseStore } from "../../DatabaseStore";
import PluginManager from "../../PluginManager";
import { builtInPlugins } from "../../plugins";
import type { CellPlugin, ColumnDef, RowData } from "../../types";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
plugins.registerPlugin({
  type: "rich-test",
  name: "富文本",
  Renderer: () => null,
  model: { type: "rich-test", toText: value => String(value ?? "") },
});
const columns: ColumnDef[] = [{ id: "value", title: "内容", type: "text" }];
const storeWith = (rows: RowData[], cols = columns) => {
  const store = createDatabaseStore(cols, rows, undefined, undefined, undefined, plugins);
  store.getState().selectCell(rows[0].id, cols[0].id);
  return store;
};
function Probe({
  store,
  id,
  readonly = false,
}: {
  store: ReturnType<typeof storeWith>;
  id: string;
  readonly?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useCellClipboard({ store, plugins, rootRef: ref, readonly });
  return (
    <div ref={ref} data-owner={id} tabIndex={-1}>
      <input />
    </div>
  );
}
function clipboardEvent(type: string, text = "") {
  const values = new Map([["text/plain", text]]);
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (key: string) => values.get(key) ?? "",
      setData: (key: string, value: string) => values.set(key, value),
    },
  });
  return { event, values };
}

it("剪贴板只读写聚焦的数据库，输入框保留原生处理", async () => {
  const a = storeWith([{ id: "r", value: "A" }]);
  const b = storeWith([{ id: "r", value: "B" }]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <>
          <Probe store={a} id="a" />
          <Probe store={b} id="b" />
        </>
      )
    );
    const owner = host.querySelector<HTMLElement>('[data-owner="a"]')!;
    owner.focus();
    const copy = clipboardEvent("copy");
    owner.dispatchEvent(copy.event);
    expect(copy.values.get("text/plain")).toBe("A");
    const paste = clipboardEvent("paste", "改后");
    await act(async () => owner.dispatchEvent(paste.event));
    expect(a.getState().rows[0].value).toBe("改后");
    expect(b.getState().rows[0].value).toBe("B");
    const input = owner.querySelector("input")!;
    input.focus();
    for (const type of ["copy", "cut", "paste"]) {
      const { event } = clipboardEvent(type, "输入框内容");
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(a.getState().rows[0].value).toBe("改后");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("剪切可清空不支持文本导入的字段，保留只读、派生及未知字段，一次撤销恢复", async () => {
  const cols: ColumnDef[] = [
    columns[0],
    { id: "rich", title: "富文本", type: "rich-test" },
    { id: "readonly", title: "只读", type: "text", readonly: true },
    { id: "formula", title: "公式", type: "formula" },
    { id: "unknown", title: "未知", type: "missing-field" },
  ];
  const rows = [
    {
      id: "r",
      value: "文字",
      rich: "富文本",
      readonly: "保留",
      formula: null,
      unknown: "保留未知数据",
    },
  ];
  const store = storeWith(rows, cols);
  store
    .getState()
    .selectRange({ rowId: "r", columnId: "value" }, { rowId: "r", columnId: "unknown" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Probe store={store} id="cut" />));
    const owner = host.firstElementChild as HTMLElement;
    owner.focus();
    await act(async () => owner.dispatchEvent(clipboardEvent("cut").event));
    expect(store.getState().rows).toEqual([{ ...rows[0], value: null, rich: null }]);
    store.getState().undo();
    expect(store.getState().rows).toEqual(rows);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("只读实例可复制，剪切和粘贴不改变数据", async () => {
  const rows = [{ id: "r", value: "原值" }];
  const store = storeWith(rows);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Probe store={store} id="readonly" readonly />));
    const owner = host.firstElementChild as HTMLElement;
    owner.focus();
    const cut = clipboardEvent("cut");
    await act(async () => owner.dispatchEvent(cut.event));
    expect(cut.values.get("text/plain")).toBe("原值");
    await act(async () => owner.dispatchEvent(clipboardEvent("paste", "覆盖").event));
    expect(store.getState().rows).toEqual(rows);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
