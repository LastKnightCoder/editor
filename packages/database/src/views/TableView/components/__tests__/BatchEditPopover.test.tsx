import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BatchEditPopover, { type BatchEditPopoverProps } from "../BatchEditPopover";
import PluginManager from "../../../../PluginManager";
import { builtInPlugins } from "../../../../plugins";
import { createDatabaseStore } from "../../../../DatabaseStore";
import { DatabaseContext } from "../../../../DatabaseContext";
import { RelationContext } from "../../../../RelationHostContext";
import type { CellPlugin, ColumnDef } from "../../../../types";
import type { DatabaseRelationHost } from "../../../../RelationHostContext";
import { planBatchEdit } from "../../../../core/batchEdit";
import { findElement, requireValue, ResizeObserverStub } from "../../__tests__/helpers";

const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
let host: HTMLDivElement;
let anchor: HTMLButtonElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  host = document.createElement("div");
  anchor = document.createElement("button");
  document.body.append(host, anchor);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  anchor.remove();
  vi.unstubAllGlobals();
});

async function mount(column: ColumnDef) {
  const store = createDatabaseStore(
    [column],
    [{ id: "a" }, { id: "b" }],
    undefined,
    undefined,
    undefined,
    plugins
  );
  const apply = vi.fn();
  const props: BatchEditPopoverProps = {
    open: true,
    onOpenChange: open => {
      props.open = open;
      render();
    },
    anchor,
    columns: [column],
    fixedColumn: column,
    pluginManager: plugins,
    theme: "light",
    targetCount: 2,
    targetKind: "cells",
    onApply: apply,
  };
  const render = () =>
    root.render(
      <DatabaseContext.Provider value={store}>
        <RelationContext.Provider value={{ host: null, pluginManager: plugins }}>
          <BatchEditPopover {...props} />
        </RelationContext.Provider>
      </DatabaseContext.Provider>
    );
  await act(async () => render());
  return { apply, props, render };
}

const inputValue = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    requireValue(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set).call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const key = async (element: HTMLElement, value: string, isComposing = false) =>
  act(async () => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, isComposing, bubbles: true, cancelable: true })
    );
  });
const submit = () =>
  requireValue([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-1));

it("输入法确认与取消候选词不会提交或关闭批量编辑，普通回车只提交一次", async () => {
  const { apply } = await mount({ id: "text", title: "文本", type: "text" });
  const input = findElement<HTMLInputElement>("input");
  await inputValue(input, "中文");
  await key(input, "Enter", true);
  await key(input, "Escape", true);
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      })
    )
  );
  expect(apply).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await key(input, "Enter");
  expect(apply.mock.calls.map(call => call[1])).toEqual([{ kind: "set", value: "中文" }]);
});

it("百分比输入按显示百分数转为存储小数", async () => {
  const { apply } = await mount({
    id: "n",
    title: "百分比",
    type: "number",
    config: { format: "percent" },
  });
  await inputValue(findElement<HTMLInputElement>("input"), "25");
  await act(async () => submit().click());
  expect(apply.mock.calls[0][1]).toEqual({ kind: "set", value: 0.25 });
});

it("进度保留合法的小数目标，空输入不能提交", async () => {
  const { apply } = await mount({ id: "p", title: "进度", type: "progress" });
  const inputs = document.querySelectorAll<HTMLInputElement>('input[type="number"]');
  await inputValue(inputs[0], "");
  expect(submit().disabled).toBe(true);
  await inputValue(inputs[0], "0.25");
  await inputValue(inputs[1], "0.5");
  await act(async () => submit().click());
  expect(apply.mock.calls[0][1]).toEqual({ kind: "set", value: { current: 0.25, target: 0.5 } });
});

it("评分初始提交值遵守列的上限", async () => {
  const { apply } = await mount({ id: "s", title: "评分", type: "star", config: { max: 2 } });
  await act(async () => submit().click());
  expect(apply.mock.calls[0][1]).toEqual({ kind: "set", value: 2 });
});

it("未配置步长的评分仍可批量设置半星", async () => {
  const { apply } = await mount({ id: "s", title: "评分", type: "star", config: { max: 2 } });
  const star = findElement<HTMLButtonElement>('[role="dialog"] button');
  const stars = requireValue(star.parentElement);
  vi.spyOn(stars, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 40, 20));
  await act(async () =>
    star.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10 }))
  );
  await act(async () => submit().click());
  expect(apply.mock.calls[0][1]).toEqual({ kind: "set", value: 0.5 });
});

it.each(["text", "relation"])("%s 编辑按 Esc 关闭并把焦点还给触发器", async type => {
  const { apply } = await mount({
    id: "v",
    title: "字段",
    type,
    config: type === "relation" ? { targetTableId: 2 } : undefined,
  });
  const input = findElement<HTMLInputElement>("input");
  input.focus();
  await key(input, "Escape");
  expect(apply).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(anchor);
});

it("从格子快捷改值切换到行勾选改值时不会沿用清空草稿", async () => {
  const { props, render, apply } = await mount({ id: "v", title: "文本", type: "text" });
  const clear = requireValue(
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].at(-3)
  );
  await act(async () => clear.click());
  props.targetKind = "rows";
  props.fixedColumn = null;
  await act(async () => render());
  await inputValue(findElement<HTMLInputElement>("input"), "新的值");
  await act(async () => submit().click());
  expect(apply.mock.calls[0][1]).toEqual({ kind: "set", value: "新的值" });
});

it("切换关联列后晚到的新建结果不会进入另一张表的草稿", async () => {
  const cols = [
    {
      id: "first",
      title: "First relation",
      type: "relation",
      config: { targetTableId: 1, limit: "one" },
    },
    {
      id: "second",
      title: "Second relation",
      type: "relation",
      config: { targetTableId: 2, limit: "one" },
    },
  ];
  const related = {
    tables: new Map([
      [1, { id: 1, title: "One", columns: [], rows: [] }],
      [2, { id: 2, title: "Two", columns: [], rows: [] }],
    ]),
    missing: new Set<number>(),
  };
  const store = createDatabaseStore(
    cols,
    [{ id: "a" }, { id: "b" }],
    undefined,
    undefined,
    undefined,
    plugins
  );
  store.getState().dispatch({ type: "related.receive", related }, "external");
  let finish: (id: string) => void = () => undefined;
  const relationHost = {
    related,
    createRow: () =>
      new Promise<string>(resolve => {
        finish = resolve;
      }),
  };
  const applied = vi.fn();
  await act(async () =>
    root.render(
      <DatabaseContext.Provider value={store}>
        <RelationContext.Provider value={{ host: relationHost as never, pluginManager: plugins }}>
          <BatchEditPopover
            open
            onOpenChange={() => undefined}
            anchor={anchor}
            columns={cols}
            pluginManager={plugins}
            theme="light"
            targetCount={2}
            targetKind="rows"
            onApply={applied}
          />
        </RelationContext.Provider>
      </DatabaseContext.Provider>
    )
  );
  await inputValue(findElement<HTMLInputElement>("input"), "new row");
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  const chooser = requireValue(
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b =>
      b.textContent?.includes("First relation")
    )
  );
  await act(async () => chooser.click());
  const second = requireValue(
    [
      ...document.querySelectorAll<HTMLElement>(
        '[role="menu"][data-open="true"] [role="menuitem"]'
      ),
    ].find(b => b.textContent?.includes("Second relation"))
  );
  await act(async () => second.click());
  await act(async () => finish("id-from-table-one"));
  expect(submit().disabled).toBe(true);
});

async function mountRelation(createRow: NonNullable<DatabaseRelationHost["createRow"]>) {
  const column: ColumnDef = {
    id: "rel",
    title: "关联",
    type: "relation",
    config: { targetTableId: 2, limit: "many" },
  };
  const related = {
    tables: new Map([
      [
        2,
        {
          id: 2,
          title: "目标",
          columns: [{ id: "title", title: "名称", type: "text", isPrimary: true }],
          rows: [{ id: "existing", title: "已有" }],
        },
      ],
    ]),
    missing: new Set<number>(),
  };
  const store = createDatabaseStore(
    [column],
    [{ id: "a" }],
    undefined,
    undefined,
    undefined,
    plugins
  );
  store.getState().dispatch({ type: "related.receive", related }, "external");
  await act(async () =>
    root.render(
      <DatabaseContext.Provider value={store}>
        <RelationContext.Provider
          value={{
            host: { related, createRow, listTargets: async () => [] },
            pluginManager: plugins,
          }}
        >
          <BatchEditPopover
            open
            onOpenChange={() => undefined}
            anchor={anchor}
            columns={[column]}
            fixedColumn={column}
            pluginManager={plugins}
            theme="light"
            targetCount={1}
            targetKind="rows"
            onApply={(col, action) =>
              store
                .getState()
                .applyCellChanges(
                  planBatchEdit({ rows: store.getState().rows, plugins }, ["a"], col, action)
                )
            }
          />
        </RelationContext.Provider>
      </DatabaseContext.Provider>
    )
  );
  return store;
}

it("关联新建等待期间更改选择后，旧结果不能覆盖新草稿", async () => {
  let finish: (id: string) => void = () => undefined;
  const store = await mountRelation(() => new Promise(resolve => (finish = resolve)));
  const input = findElement<HTMLInputElement>("input");
  await inputValue(input, "新建");
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  await inputValue(input, "");
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  await act(async () => finish("created"));
  await act(async () => submit().click());
  expect(store.getState().rows[0].rel).toEqual(["existing"]);
});

it("关联新建失败保留已选草稿，可重试且不会产生未处理拒绝", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  let requests = 0;
  const store = await mountRelation(async () => {
    if (++requests === 1) throw new Error("transport unavailable");
    return "created";
  });
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  await inputValue(findElement<HTMLInputElement>("input"), "新建");
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  await act(async () => submit().click());
  expect(store.getState().rows[0].rel).toEqual(["existing", "created"]);
});

it("关联新建在同一批次重复回车与点击也只创建一次", async () => {
  let finish: (id: string) => void = () => undefined;
  const createRow = vi.fn(() => new Promise<string>(resolve => (finish = resolve)));
  const store = await mountRelation(createRow);
  const input = findElement<HTMLInputElement>("input");
  await inputValue(input, "新建");
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
    findElement<HTMLButtonElement>('button[data-index="0"]').click();
  });
  expect(createRow).toHaveBeenCalledTimes(1);
  await act(async () => finish("created"));
  await act(async () => submit().click());
  expect(store.getState().rows[0].rel).toEqual(["created"]);
});

it("失效新建请求的 finally 不会解除后来请求的忙态", async () => {
  const completions: Array<(id: string) => void> = [];
  const store = await mountRelation(() => new Promise(resolve => completions.push(resolve)));
  const input = findElement<HTMLInputElement>("input");
  await inputValue(input, "第一次");
  await key(input, "Enter");
  await inputValue(input, "");
  await act(async () => findElement<HTMLButtonElement>('button[data-index="0"]').click());
  await inputValue(input, "第二次");
  await key(input, "Enter");
  await act(async () => requireValue(completions[0])("stale"));
  expect(findElement("[aria-busy]").getAttribute("aria-busy")).toBe("true");
  await key(input, "Enter");
  expect(completions).toHaveLength(2);
  await act(async () => requireValue(completions[1])("created"));
  await act(async () => submit().click());
  expect(store.getState().rows[0].rel).toEqual(["existing", "created"]);
});
