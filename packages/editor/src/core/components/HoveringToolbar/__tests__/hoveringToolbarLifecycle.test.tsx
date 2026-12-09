import { act, Activity, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createEditor, Transforms, type Editor } from "slate";
import { Editable, ReactEditor, Slate, withReact } from "slate-react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import HoveringToolbar from "..";
import { useToolbarState } from "../../../api/toolbar";
import FloatingSubmenu from "../FloatingSubmenu";

function Tool({ owner }: { owner: string }) {
  const { isHoveringBarShow } = useToolbarState();
  const [open, setOpen] = useState(false);
  return (
    <FloatingSubmenu
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      isHoveringBarShow={isHoveringBarShow}
      content={<input data-toolbar-panel={owner} defaultValue="draft" />}
    >
      <button data-toolbar-owner={owner} aria-expanded={isHoveringBarShow}>
        format
      </button>
    </FloatingSubmenu>
  );
}

describe("HoveringToolbar lifecycle", () => {
  let host: HTMLDivElement;
  let root: Root;
  let editors: Editor[];

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    editors = [withReact(createEditor()), withReact(createEditor()), withReact(createEditor())];
    localStorage.clear();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    window.getSelection()?.removeAllRanges();
  });

  const render = async (active: number | null) => {
    await act(async () => {
      root.render(
        <>
          {editors.map((editor, index) => (
            <Activity key={index} mode={active === null || index === active ? "visible" : "hidden"}>
              <Slate
                editor={editor}
                initialValue={[
                  { type: "paragraph", children: [{ type: "formatted", text: "selected text" }] },
                ]}
              >
                <Editable />
                <HoveringToolbar
                  configs={[{ id: "format", order: 1, element: () => <Tool owner={`${index}`} /> }]}
                />
              </Slate>
            </Activity>
          ))}
        </>
      );
    });
  };

  const select = async (index: number) => {
    const editor = editors[index];
    const element = ReactEditor.toDOMNode(editor, editor);
    const text = element.querySelector("[data-slate-string]")?.firstChild;
    if (!text) throw new Error("编辑器正文未挂载");
    const range = document.createRange();
    range.getBoundingClientRect = () => new DOMRect(100, 100, 80, 20);
    range.setStart(text, 0);
    range.setEnd(text, 8);
    await act(async () => {
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      Transforms.select(editor, {
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 8 },
      });
      document.dispatchEvent(new Event("selectionchange"));
    });
  };

  const shownOwners = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button[data-toolbar-owner]")]
      .filter(button => button.getAttribute("aria-expanded") === "true")
      .filter(button => !button.closest('[aria-hidden="true"]'))
      .map(button => button.dataset.toolbarOwner);

  // 反馈中连续编辑文章后出现三条工具栏：隐藏页面的 body Portal 不能继续响应当前选区。
  it("连续切换三个保活编辑器时仅当前编辑器保留工具栏与子面板", async () => {
    await render(0);
    await select(0);
    expect(shownOwners()).toEqual(["0"]);
    // 测量副本不参与交互。
    const trigger = [
      ...document.querySelectorAll<HTMLButtonElement>('button[data-toolbar-owner="0"]'),
    ].find(button => !button.closest('[aria-hidden="true"]'));
    if (!trigger) throw new Error("工具栏入口未挂载");
    await act(async () => trigger.click());
    expect(document.querySelector('[data-toolbar-panel="0"]')).not.toBeNull();

    await render(1);
    await select(1);
    expect(shownOwners()).toEqual(["1"]);
    expect(document.querySelector('[data-toolbar-panel="0"]')).toBeNull();

    await render(2);
    await select(2);
    expect(shownOwners()).toEqual(["2"]);

    await render(0);
    expect(shownOwners()).toEqual([]);
    await select(0);
    await act(async () => window.dispatchEvent(new Event("scroll")));
    expect(shownOwners()).toEqual(["0"]);
  });

  it("选区移到另一编辑器或被清空时不使用旧 Slate 选区重新打开工具栏", async () => {
    await render(null);
    await select(0);
    await select(1);
    await select(2);
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(shownOwners()).toEqual(["2"]);

    await act(async () => document.body.click());
    expect(shownOwners()).toEqual([]);
    await select(2);
    expect(shownOwners()).toEqual(["2"]);

    await act(async () => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(shownOwners()).toEqual([]);
  });

  it("焦点进入工具栏子面板后仍保留当前编辑器的格式操作", async () => {
    await render(0);
    await select(0);
    const trigger = [
      ...document.querySelectorAll<HTMLButtonElement>('button[data-toolbar-owner="0"]'),
    ].find(button => !button.closest('[aria-hidden="true"]'));
    if (!trigger) throw new Error("工具栏入口未挂载");
    await act(async () => trigger.click());
    const field = document.querySelector<HTMLInputElement>('[data-toolbar-panel="0"]');
    if (!field) throw new Error("子面板未打开");
    await act(async () => {
      field.focus();
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(document.activeElement).toBe(field);
    expect(shownOwners()).toEqual(["0"]);
    expect(editors[0].selection).toEqual({
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 8 },
    });
  });
});
