import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database, { type DatabaseRef } from "../../../Database";
import ColumnHeader from "../components/ColumnHeader";
import type { TableViewConfig } from "../../../types";
import { findElement, requireValue, ResizeObserverStub } from "./helpers";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function click(element: HTMLElement) {
  await act(async () => {
    element.focus();
    element.click();
  });
}

const columns = [
  { id: "title", title: "标题", type: "text", isPrimary: true },
  { id: "extra", title: "备注", type: "text" },
];

async function mount() {
  const ref = createRef<DatabaseRef>();
  const config: TableViewConfig = {
    columnOrder: ["title", "extra"],
    rowOrder: [],
    sorts: [],
    filters: null,
    groupBy: null,
  };
  await act(async () =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <Database
          ref={ref}
          columns={columns}
          data={[]}
          views={[{ id: 1, name: "表格", type: "table", order: 0, config }]}
          activeViewId={1}
          viewConfig={config}
        />
      </DndProvider>
    )
  );
  return { ref, owner: findElement<HTMLElement>('[tabindex="-1"]', container) };
}

it.each([
  ["edit", "cancel"],
  ["edit", "escape"],
  ["edit", "save"],
  ["create", "cancel"],
  ["create", "save"],
] as const)("字段面板的 %s 弹窗经 %s 关闭后焦点回到数据库", async (action, close) => {
  const { owner } = await mount();
  await click(findElement('button[aria-label="字段"]', container));
  await act(async () => vi.advanceTimersByTimeAsync(32));
  const panel = findElement('[role="dialog"][data-open="true"]');
  await click(
    action === "edit"
      ? findElement('button[aria-label="编辑字段 备注"]', panel)
      : requireValue(
          [...panel.querySelectorAll("button")].find(button => button.textContent === "新建字段")
        )
  );
  const dialog = findElement('[role="dialog"][aria-modal="true"]');
  expect(dialog.contains(document.activeElement)).toBe(true);
  if (action === "create" && close === "save") {
    const input = findElement<HTMLInputElement>("input", dialog);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "新增"
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  if (close === "escape") {
    await act(async () =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      )
    );
  } else {
    await click(
      requireValue(
        [...dialog.querySelectorAll("button")].find(
          button => button.textContent === (close === "save" ? "保存" : "取消")
        )
      )
    );
  }
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull();
  expect(document.activeElement).toBe(owner);
});

it("暂缺列的隐藏偏好不计入角标，列恢复后重新计数", async () => {
  const { ref } = await mount();
  const fields = findElement<HTMLButtonElement>('button[aria-label="字段"]', container);
  await click(fields);
  await act(async () => vi.advanceTimersByTimeAsync(32));
  await click(findElement('button[aria-label="隐藏字段 备注"]'));
  expect(fields.getAttribute("aria-pressed")).toBe("true");
  expect(fields.textContent).toContain("1");
  await act(async () =>
    ref.current?.dispatch({ type: "dataset.receive", columns: [columns[0]], rows: [] }, "external")
  );
  expect(fields.getAttribute("aria-pressed")).toBe("false");
  expect(fields.textContent).not.toMatch(/\d/);
  await act(async () =>
    ref.current?.dispatch({ type: "dataset.receive", columns, rows: [] }, "external")
  );
  expect(fields.getAttribute("aria-pressed")).toBe("true");
  expect(fields.textContent).toContain("1");
});

it.each([
  { readonly: true, allowEditColumn: true, fieldReadonly: false },
  { readonly: false, allowEditColumn: false, fieldReadonly: false },
  { readonly: false, allowEditColumn: true, fieldReadonly: true },
  { readonly: false, allowEditColumn: true, fieldReadonly: false },
])("双击表头遵循编辑权限：%j", async ({ readonly, allowEditColumn, fieldReadonly }) => {
  const edit = vi.fn();
  await act(async () =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <ColumnHeader
          column={{ id: "extra", title: "备注", type: "text", readonly: fieldReadonly }}
          width={200}
          theme="light"
          readonly={readonly}
          allowEditColumn={allowEditColumn}
          onEdit={edit}
          onResizeStart={() => undefined}
          moveColumn={() => undefined}
        />
      </DndProvider>
    )
  );
  await act(async () =>
    findElement("div", container).dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true })
    )
  );
  if (!readonly && allowEditColumn && !fieldReadonly) expect(edit).toHaveBeenCalledWith("extra");
  else expect(edit).not.toHaveBeenCalled();
});
