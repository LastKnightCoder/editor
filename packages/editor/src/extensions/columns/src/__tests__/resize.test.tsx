import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { Editor as SlateEditor, Transforms } from "slate";
import { describe, expect, it, vi } from "vitest";
import { Editor, createEditorKit, type EditorRef } from "@tau/editor";
import { columnsExtensions, type ColumnsElement } from "@tau/editor/extensions/columns";

describe("列宽手势", () => {
  it.each(["cancel", "blur", "readonly", "unmount", "replace-left", "commit"])(
    "%s 后释放两列引用，只有正常松手写入原列对",
    async stop => {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host),
        ref = createRef<EditorRef>();
      const kit = createEditorKit({ extensions: columnsExtensions });
      const group: ColumnsElement = {
        type: "columns",
        children: ["A", "B", "C"].map(text => ({
          type: "column",
          children: [{ type: "paragraph", children: [{ type: "formatted", text }] }],
        })),
      };
      const render = (readonly: boolean) =>
        root.render(<Editor ref={ref} kit={kit} readonly={readonly} initValue={[group]} />);
      const dispatch = (type: string, target: EventTarget, x: number) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          button: 0,
        });
        Object.defineProperty(event, "pointerId", { value: 7 });
        target.dispatchEvent(event);
      };
      let mounted = true;
      try {
        await act(async () => render(false));
        const editor = ref.current!.getEditor(),
          container = host.querySelector<HTMLElement>("[data-columns]")!;
        const gutter = container.querySelectorAll<HTMLElement>(".ed-column-gutter")[2];
        vi.spyOn(container, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 50));
        const refs = SlateEditor.pathRefs(editor).size;
        dispatch("pointerdown", gutter, 400);
        dispatch("pointermove", window, 460);
        expect(SlateEditor.pathRefs(editor).size).toBeGreaterThan(refs);
        if (stop === "readonly") await act(async () => render(true));
        else if (stop === "unmount") {
          await act(async () => root.unmount());
          mounted = false;
        } else if (stop === "replace-left")
          await act(async () => Transforms.removeNodes(editor, { at: [0, 1] }));
        else if (stop === "blur") window.dispatchEvent(new Event("blur"));
        else if (stop === "cancel") dispatch("pointercancel", window, 460);
        await act(async () => dispatch("pointerup", window, 460));
        expect(SlateEditor.pathRefs(editor).size).toBe(refs);
        const result = editor.children[0] as ColumnsElement;
        if (stop === "commit")
          expect(result.children.map(c => c.weight ?? 1)).toEqual([1, 1.3, 0.7]);
        else expect(result.children.every(c => c.weight === undefined)).toBe(true);
      } finally {
        if (mounted) await act(async () => root.unmount());
        host.remove();
      }
    }
  );
});
