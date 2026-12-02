import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { Editor as SlateEditor, Node, Transforms, type Descendant } from "slate";
import { ReactEditor } from "slate-react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { expect, it, vi } from "vitest";
import { Editor, createEditorKit, type EditorRef } from "@tau/editor";
import { IOverlayBackDismiss, type OverlayBackDismissProps } from "@tau/editor/api";
import { listExtensions, type ListItemElement } from "../index";

vi.mock("@emoji-mart/react", () => ({
  default: () => <div data-emoji-picker />,
}));

const paragraph = (text: string) => ({
  type: "paragraph" as const,
  children: [{ type: "formatted" as const, text }],
});

function isVisible(element: HTMLElement) {
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (getComputedStyle(current).display === "none") return false;
  }
  return true;
}

async function mount(value: Descendant[], readonly = false) {
  const dismissals = new Set<() => void>();
  function Layer({ onDismiss }: OverlayBackDismissProps) {
    useEffect(() => {
      dismissals.add(onDismiss);
      return () => {
        dismissals.delete(onDismiss);
      };
    }, [onDismiss]);
    return null;
  }
  const kit = createEditorKit({
    extensions: listExtensions,
    services: [register => register(IOverlayBackDismiss, { Layer })],
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host),
    ref = createRef<EditorRef>();
  await act(async () =>
    root.render(
      <DndProvider backend={HTML5Backend}>
        <Editor ref={ref} kit={kit} initValue={value} readonly={readonly} />
      </DndProvider>
    )
  );
  const editor = ref.current?.getEditor();
  if (!editor) throw new Error("编辑器未挂载");
  return {
    editor,
    host,
    dismissals,
    dispose: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

it("仅安装列表即可输入快捷语法和缩进，不需要上传服务", async () => {
  const view = await mount([paragraph("-")]);
  try {
    await act(async () => {
      Transforms.select(view.editor, { path: [0, 0], offset: 1 });
      view.editor.insertText(" ");
    });
    expect(view.editor.children[0].type).toBe("bulleted-list");
    await act(async () => view.editor.insertText("第一项"));
    await act(async () => view.editor.insertBreak());
    await act(async () => view.editor.insertText("第二项"));
    await act(async () =>
      Transforms.select(view.editor, SlateEditor.start(view.editor, [0, 1, 0]))
    );
    await act(async () => view.editor.commands?.execute("tau.list-item.indent"));
    expect(Node.string(view.editor)).toBe("第一项第二项");
    expect(view.editor.children[0]).toMatchObject({
      children: [{ children: [{ type: "paragraph" }, { type: "bulleted-list" }] }],
    });
  } finally {
    await view.dispose();
  }
});

it("空列表回车退出为段落，图标浮层经宿主返回关闭", async () => {
  const view = await mount([
    {
      type: "bulleted-list",
      children: [
        {
          type: "list-item",
          children: [paragraph("")],
        },
      ],
    },
  ]);
  try {
    const bullet = view.host.querySelector(".ed-list-item > div.absolute") as HTMLElement;
    expect(bullet).toBeTruthy();
    expect(document.querySelector("[data-emoji-picker]")).toBeNull();
    await act(async () => bullet.click());
    expect(view.dismissals.size).toBe(1);
    expect(document.querySelector("[data-emoji-picker]")).toBeTruthy();
    await act(async () => [...view.dismissals][0]());
    expect(view.dismissals.size).toBe(0);
    expect(document.querySelector("[data-emoji-picker]")).toBeNull();
    await act(async () => {
      Transforms.select(view.editor, SlateEditor.start(view.editor, [0, 0, 0]));
      view.editor.insertBreak();
    });
    expect(view.editor.children).toEqual([paragraph("")]);
  } finally {
    await view.dispose();
  }
});

it("列表折叠保留图标与内容，Slate DOM 引用有效，只读不改文档", async () => {
  const value: Descendant[] = [
    {
      type: "bulleted-list",
      children: [
        {
          type: "list-item",
          icon: "⭐",
          iconType: "emoji",
          children: [paragraph("正文"), paragraph("详情")],
        },
      ],
    },
  ];
  const view = await mount(value);
  try {
    const item = Node.get(view.editor, [0, 0]) as ListItemElement;
    expect(ReactEditor.toDOMNode(view.editor, item).tagName).toBe("LI");
    await act(async () =>
      (view.host.querySelector("[data-list-fold-reveal]") as HTMLElement).click()
    );
    expect(view.host.querySelector("li")?.getAttribute("data-fold")).toBe("fold");
    expect(Node.get(view.editor, [0, 0])).toBe(item);
    expect(Node.get(view.editor, [0, 0])).toMatchObject({
      icon: "⭐",
      children: item.children,
    });
    await act(async () =>
      (view.host.querySelector("[data-list-fold-reveal]") as HTMLElement).click()
    );
    expect(Node.get(view.editor, [0, 0])).toMatchObject({
      icon: "⭐",
      children: item.children,
    });
  } finally {
    await view.dispose();
  }
  const reader = await mount(value, true);
  try {
    const before = JSON.stringify(reader.editor.children);
    await act(async () =>
      (reader.host.querySelector("[data-list-fold-reveal]") as HTMLElement).click()
    );
    expect(JSON.stringify(reader.editor.children)).toBe(before);
  } finally {
    await reader.dispose();
  }
});

it.each(["bulleted-list", "numbered-list"] as const)(
  "%s 点击折叠区隐藏下级内容，展开恢复内容且不把光标放进控件",
  async type => {
    // 段落有拖拽外框，旧规则只匹配直属 Slate 节点，导致状态改变后内容仍可见。
    const style = document.createElement("style");
    style.textContent = readFileSync(resolve(__dirname, "../../styles.css"), "utf8");
    document.head.appendChild(style);
    const value: Descendant[] = [
      {
        type,
        children: [
          {
            type: "list-item",
            children: [
              paragraph("正文"),
              paragraph("详情"),
              {
                type,
                children: [{ type: "list-item", children: [paragraph("下级内容")] }],
              },
            ],
          },
        ],
      },
    ];
    try {
      for (const readonly of [false, true]) {
        const view = await mount(structuredClone(value), readonly);
        try {
          const firstLine = ReactEditor.toDOMNode(view.editor, Node.get(view.editor, [0, 0, 0]));
          const detail = ReactEditor.toDOMNode(view.editor, Node.get(view.editor, [0, 0, 1]));
          const nested = ReactEditor.toDOMNode(view.editor, Node.get(view.editor, [0, 0, 2, 0, 0]));
          const control = view.host.querySelector("[data-list-fold-reveal]")?.parentElement;
          if (!control) throw new Error("列表折叠控件未挂载");
          expect(control.closest("[contenteditable]")?.getAttribute("contenteditable")).toBe(
            "false"
          );
          if (!readonly) {
            await act(async () =>
              Transforms.select(view.editor, SlateEditor.end(view.editor, [0, 0, 1]))
            );
          }
          const selection = view.editor.selection;
          const before = JSON.stringify(view.editor.children);
          const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
          await act(async () => {
            control.dispatchEvent(down);
          });
          expect(down.defaultPrevented).toBe(true);
          expect(view.editor.selection).toEqual(selection);
          expect([firstLine, detail, nested].map(isVisible)).toEqual([true, true, true]);
          await act(async () => control.click());
          expect([firstLine, detail, nested].map(isVisible)).toEqual([true, false, false]);
          if (!readonly) {
            expect(view.editor.selection).toEqual({
              anchor: SlateEditor.end(view.editor, [0, 0, 0]),
              focus: SlateEditor.end(view.editor, [0, 0, 0]),
            });
          }
          await act(async () => control.click());
          expect([firstLine, detail, nested].map(isVisible)).toEqual([true, true, true]);
          expect(JSON.stringify(view.editor.children)).toBe(before);
        } finally {
          await view.dispose();
        }
      }
    } finally {
      style.remove();
    }
  }
);

it("任务勾选可编辑时写入，只读时不改数据或显示勾选标记", async () => {
  const value: Descendant[] = [
    {
      type: "check-list",
      children: [
        {
          type: "check-list-item",
          checked: false,
          children: [paragraph("任务")],
        },
      ],
    },
  ];
  for (const readonly of [false, true]) {
    const view = await mount(value, readonly);
    try {
      const checkbox = view.host.querySelector("[data-check-list-item] svg")?.parentElement;
      expect(checkbox).toBeTruthy();
      await act(async () => checkbox?.click());
      expect(Node.get(view.editor, [0, 0])).toMatchObject({ checked: !readonly });
      expect(checkbox?.querySelector("path") !== null).toBe(!readonly);
    } finally {
      await view.dispose();
    }
  }
});
