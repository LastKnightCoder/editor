import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import InlineColumnCreator from "../InlineColumnCreator";
import PluginManager from "../../../../PluginManager";
import { builtInPlugins } from "../../../../plugins";
import type { CellPlugin } from "../../../../types";

let root: Root | undefined;
let container: HTMLDivElement;
const plugins = new PluginManager();
plugins.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
});

async function mount() {
  const quick = vi.fn();
  const full = vi.fn();
  function Fixture() {
    const anchor = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    return (
      <>
        <button ref={anchor} onClick={() => setOpen(true)}>
          Create
        </button>
        <InlineColumnCreator
          open={open}
          onOpenChange={setOpen}
          anchor={anchor.current}
          columns={[
            { id: "t", title: "文本", type: "text" },
            { id: "f", title: "公式", type: "formula" },
          ]}
          pluginManager={plugins}
          onQuickCreate={quick}
          onOpenFullModal={full}
        />
      </>
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Fixture />));
  const anchor = container.querySelector("button");
  if (!anchor) throw new Error("缺少建列入口");
  await act(async () => anchor.click());
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input');
  if (!input) throw new Error("缺少建列输入框");
  return { anchor, input, quick, full };
}

const key = (input: HTMLElement, value: string, isComposing = false) =>
  act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, isComposing, bubbles: true, cancelable: true })
    );
  });

describe("内联建列会话", () => {
  it("输入法确认与取消不提交或关闭，普通 Esc 关闭后还焦入口", async () => {
    const { anchor, input, quick } = await mount();
    expect(document.activeElement).toBe(input);
    await key(input, "Enter", true);
    await key(input, "Escape", true);
    expect(input.isConnected).toBe(true);
    expect(quick).not.toHaveBeenCalled();
    await key(input, "Escape");
    expect(input.isConnected).toBe(false);
    expect(document.activeElement).toBe(anchor);
  });

  it("空名称回车使用避重后的类型名，并结束当前会话", async () => {
    const { input, quick } = await mount();
    await key(input, "Enter");
    expect(quick).toHaveBeenCalledWith({ title: "文本 2", type: "text" });
    expect(input.isConnected).toBe(false);
  });

  it.each(["", "My calculation"])("转入完整弹窗保留名称来源：%s", async title => {
    const { input, full, quick } = await mount();
    if (title)
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          title
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const formula = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find(button => button.textContent?.startsWith("公式"));
    if (!formula) throw new Error("缺少公式类型入口");
    await act(async () => formula.click());
    expect(full).toHaveBeenCalledWith({
      title: title || "公式 2",
      type: "formula",
      titleTouched: Boolean(title),
    });
    expect(quick).not.toHaveBeenCalled();
  });
});
