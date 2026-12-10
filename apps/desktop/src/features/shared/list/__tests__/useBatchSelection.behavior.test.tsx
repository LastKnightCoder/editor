import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { definePage } from "@/page/definePage";
import { PageHost } from "@/page/PageHost";
import { PageProvider, usePage, type Navigator } from "@/page/PageProvider";
import { PageViewportContext } from "@/page/viewport";
import { useBatchSelection, type BatchSelectionController } from "../useBatchSelection";

let root: Root;
let host: HTMLDivElement;
let navigator: Navigator;
let selection: BatchSelectionController<number>;
let completeRestore: () => void;
let requests: number;
const keys = [1, 2];

function Library() {
  selection = useBatchSelection(keys, { onRequestDelete: () => requests++ });
  return <button>条目</button>;
}

function DocumentPage() {
  const viewport = useContext(PageViewportContext);
  if (!viewport) throw new Error("Missing page viewport");
  completeRestore = () => viewport.complete("body");
  useEffect(
    () =>
      viewport.register("body", {
        capture: () => ({ top: 20, left: 0 }),
        restore: () => undefined,
        ready: () => false,
      }),
    [viewport]
  );
  return null;
}

definePage({ key: "batch-test-library", label: "库", params: {}, component: Library });
definePage({ key: "batch-test-document", label: "文档", params: {}, component: DocumentPage });

function Host() {
  const page = usePage();
  navigator = page.navigator;
  return <PageHost state={page.state} />;
}

beforeEach(() => {
  requests = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function press(key: string, options: KeyboardEventInit = {}, target: EventTarget = window) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  act(() => target.dispatchEvent(event));
  return event;
}

// 回归：阅读位置恢复时旧页保持 visible Activity，DOM inert 并不会移除 window 监听。
it("恢复交接中的失活库页与交接后的隐藏页都不处理快捷键", async () => {
  await act(async () =>
    root.render(
      <PageProvider initialKey="batch-test-document">
        <Host />
      </PageProvider>
    )
  );
  await act(async () => navigator.push("batch-test-library"));
  act(() => selection.selectAll());
  await act(async () => navigator.back());
  expect(navigator.current()?.key).toBe("batch-test-document");
  press("Delete");
  expect(requests).toBe(0);
  expect(press("a", { metaKey: true }).defaultPrevented).toBe(false);
  await act(async () => completeRestore());
  press("Delete");
  expect(requests).toBe(0);
});

it("弹窗、菜单、输入与输入法组词期间均让位，浮层退出后恢复", async () => {
  await act(async () =>
    root.render(
      <PageProvider initialKey="batch-test-library">
        <Host />
      </PageProvider>
    )
  );
  act(() => selection.selectAll());
  for (const role of ["dialog", "menu", "listbox"]) {
    const overlay = document.createElement("div");
    overlay.setAttribute("role", role);
    const target = document.createElement("button");
    overlay.append(target);
    document.body.append(overlay);
    press("Delete", {}, target);
    expect(requests).toBe(0);
    expect(press("a", { ctrlKey: true }, target).defaultPrevented).toBe(false);
    overlay.remove();
  }
  const input = document.createElement("input");
  host.append(input);
  press("Backspace", {}, input);
  press("Delete", { isComposing: true });
  expect(requests).toBe(0);
  press("Delete");
  expect(requests).toBe(1);
});

it("常态全选进入多选，单条失败恢复勾选时排除当前已不可见的身份", async () => {
  await act(async () =>
    root.render(
      <PageProvider initialKey="batch-test-library">
        <Host />
      </PageProvider>
    )
  );
  press("a", { metaKey: true });
  expect(selection.selecting).toBe(true);
  expect([...selection.selected]).toEqual([1, 2]);
  act(() => selection.clear());
  act(() => selection.replaceSelected([2, 99], true));
  expect([...selection.selected]).toEqual([2]);
  expect(selection.selecting).toBe(true);
});
