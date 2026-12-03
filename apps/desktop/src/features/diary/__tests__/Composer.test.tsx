import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import { Node, Transforms, type Descendant, type Editor as SlateEditor } from "slate";
import { ReactEditor } from "slate-react";
import { desktopI18n, desktopLocaleSource } from "@/app/i18n/runtime";
import { Composer } from "../components/Composer";
import { diaryMessages } from "../i18n";

const editorCapture = vi.hoisted(() => ({ current: null as SlateEditor | null }));

vi.mock("@/services/editorKit", async () => {
  const { createEditorKit } = await import("@tau/editor");
  const { standardExtensions } = await import("@tau/editor/presets/standard");
  const kit = createEditorKit({ extensions: [...standardExtensions] });
  return { getContentKit: () => kit };
});

vi.mock("@tau/editor", async importOriginal => {
  const actual = await importOriginal<typeof import("@tau/editor")>();
  const { forwardRef } = await import("react");
  const WrappedEditor = forwardRef<
    import("@tau/editor").EditorRef,
    import("@tau/editor").EditorProps
  >((props, ref) => (
    <actual.Editor
      {...props}
      ref={ref}
      onInit={(editor, content) => {
        editorCapture.current = editor;
        props.onInit?.(editor, content);
      }}
    />
  ));
  return { ...actual, Editor: WrappedEditor };
});

function capturedEditor(): SlateEditor {
  if (!editorCapture.current) throw new Error("输入条未挂载");
  return editorCapture.current;
}

function keydown(
  target: HTMLElement,
  key: string,
  init: KeyboardEventInit & { which?: number; keyCode?: number } = {}
) {
  // jsdom 未实现 isContentEditable，slate-react 的 hasEditableTarget 依赖该属性放行 onKeyDown
  if (target.getAttribute("contenteditable") === "true" && target.isContentEditable !== true) {
    Object.defineProperty(target, "isContentEditable", { value: true, configurable: true });
  }
  const code = key === "Enter" ? 13 : key === "Escape" ? 27 : undefined;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...(code ? { which: code, keyCode: code } : {}),
      ...init,
    })
  );
}

function renderComposer(
  host: HTMLDivElement,
  props: Partial<React.ComponentProps<typeof Composer>> = {}
) {
  const root = createRoot(host);
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const ui = (
    <I18nRuntimeProvider runtime={desktopI18n}>
      <DndProvider backend={HTML5Backend}>
        <Composer
          now={new Date(2026, 10, 26, 12).getTime()}
          tags={[{ name: "读书/原始标签", color: "blue", sort: 0 }]}
          counts={new Map()}
          scopeTag="读书/原始标签"
          onSubmit={onSubmit}
          onRecolor={vi.fn()}
          onClearTag={vi.fn()}
          {...props}
        />
      </DndProvider>
    </I18nRuntimeProvider>
  );
  return { root, ui, onSubmit };
}

describe("diary Composer", () => {
  it("切换语言保留输入条正文、标签、焦点和选区，不发布草稿", async () => {
    const initialLocale = desktopLocaleSource.getSnapshot();
    desktopLocaleSource.setLocale("zh-CN");
    const host = document.createElement("div");
    document.body.append(host);
    editorCapture.current = null;
    const { root, ui, onSubmit } = renderComposer(host);
    try {
      await act(async () => root.render(ui));
      const editable = host.querySelector<HTMLElement>('[data-slate-editor="true"]');
      const editor = capturedEditor();
      if (!editable) throw new Error("输入条未挂载");

      await act(async () => {
        Transforms.select(editor, { path: [0, 0], offset: 0 });
        editor.insertText("尚未发布的繁體 diary draft");
        Transforms.select(editor, {
          anchor: { path: [0, 0], offset: 2 },
          focus: { path: [0, 0], offset: 6 },
        });
        ReactEditor.focus(editor);
      });

      for (const locale of ["zh-TW", "en-US"]) {
        await act(async () => desktopLocaleSource.setLocale(locale));
        expect(host.querySelector('[data-slate-editor="true"]')).toBe(editable);
        expect(Node.string(editor)).toBe("尚未发布的繁體 diary draft");
        expect(editor.selection).toEqual({
          anchor: { path: [0, 0], offset: 2 },
          focus: { path: [0, 0], offset: 6 },
        });
        expect(editable.getAttribute("aria-label")).toBe(
          desktopI18n.get(diaryMessages).t("composer.input")
        );
        expect(host.textContent).toContain("读书/原始标签");
        expect(onSubmit).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
      desktopLocaleSource.setLocale(initialLocale);
    }
  });

  it("隐藏块拖拽手柄，Shift+Enter 硬换行，Enter 发送富文本并抽取行内标签", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    editorCapture.current = null;
    const { root, ui, onSubmit } = renderComposer(host, {
      scopeTag: null,
      tags: [{ name: "生活", color: "green", sort: 0 }],
    });
    try {
      await act(async () => root.render(ui));
      const editable = host.querySelector<HTMLElement>('[data-slate-editor="true"]');
      const editor = capturedEditor();
      if (!editable) throw new Error("输入条未挂载");

      // showDragHandle={false}：即使装配 standardExtensions 也不渲染块拖拽手柄
      expect(host.querySelector("[data-block-reveal]")).toBeNull();

      await act(async () => {
        Transforms.select(editor, { path: [0, 0], offset: 0 });
        editor.insertText("第一段");
      });

      // Shift+Enter -> 硬换行（拆出新段落，不发送）
      await act(async () => {
        keydown(editable, "Enter", { shiftKey: true });
      });
      expect(onSubmit).not.toHaveBeenCalled();
      expect(editor.children).toHaveLength(2);

      await act(async () => {
        editor.insertText("第二段 #散步");
      });

      // 关闭 # 联想浮层后按 Enter 发送
      await act(async () => {
        keydown(editable, "Escape");
      });
      await act(async () => {
        keydown(editable, "Enter");
      });

      expect(onSubmit).toHaveBeenCalledTimes(1);
      const payload = onSubmit.mock.calls[0][0] as { content: Descendant[]; tags: string[] };
      expect(payload.tags).toEqual(["散步"]);
      expect(payload.content).toHaveLength(2);
      expect(Node.string(payload.content[0])).toBe("第一段");
      expect(Node.string(payload.content[1])).toBe("第二段");

      // 发送后编辑器重建并清空
      const nextEditor = capturedEditor();
      expect(nextEditor).not.toBe(editor);
      expect(Node.string(nextEditor)).toBe("");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("# 标签联想打开时 Enter 选中标签且不触发发送", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    editorCapture.current = null;
    const { root, ui, onSubmit } = renderComposer(host, {
      scopeTag: null,
      tags: [{ name: "读书", color: "blue", sort: 0 }],
    });
    try {
      await act(async () => root.render(ui));
      const editable = host.querySelector<HTMLElement>('[data-slate-editor="true"]');
      const editor = capturedEditor();
      if (!editable) throw new Error("输入条未挂载");

      await act(async () => {
        Transforms.select(editor, { path: [0, 0], offset: 0 });
        editor.insertText("看完了 #读");
      });

      expect(host.querySelector('[role="listbox"]')).not.toBeNull();

      await act(async () => {
        keydown(editable, "Enter");
      });

      expect(onSubmit).not.toHaveBeenCalled();
      expect(Node.string(editor)).toBe("看完了 ");
      expect(host.textContent).toContain("读书");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
