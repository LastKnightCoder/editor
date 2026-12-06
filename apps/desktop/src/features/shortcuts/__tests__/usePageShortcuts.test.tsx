import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Popover } from "@tau/ui";
import { usePageShortcuts } from "../usePageShortcuts";

const page = vi.hoisted(() => ({ key: "todos" }));
vi.mock("@/page/PageProvider", () => ({ usePage: () => ({ navigator: { current: () => page } }) }));
let root: Root;
let host: HTMLDivElement;
const dispatch = vi.fn();
function Probe({ open = false }: { open?: boolean }) {
  usePageShortcuts("todos", dispatch);
  return (
    <Popover open={open} trigger={<button>trigger</button>}>
      <button>action</button>
    </Popover>
  );
}
beforeEach(() => {
  page.key = "todos";
  dispatch.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("普通浮层打开时让位，退出中的 inert 浮层不再阻止页面按键", async () => {
  await act(async () => root.render(<Probe open />));
  const overlay = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!overlay) throw new Error("浮层未打开");
  await act(async () =>
    overlay.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }))
  );
  expect(dispatch).not.toHaveBeenCalled();
  await act(async () => root.render(<Probe />));
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" })));
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ key: "t" }));
});

it("不拦截输入态、组合输入、带修饰键或其他栈顶页面的按键", async () => {
  await act(async () => root.render(<Probe />));
  const input = document.createElement("input");
  host.append(input);
  const editable = document.createElement("div");
  editable.setAttribute("contenteditable", "true");
  host.append(editable);
  for (const target of [input, editable])
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }));
  for (const options of [
    { isComposing: true },
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
  ]) {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", ...options }));
  }
  page.key = "schedule";
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
  expect(dispatch).not.toHaveBeenCalled();
  page.key = "todos";
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ key: "t" }));
});
