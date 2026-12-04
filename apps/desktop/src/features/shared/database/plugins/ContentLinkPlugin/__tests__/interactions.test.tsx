import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ColumnDef } from "@tau/database";
import { ContentLinkHostContext, type ContentLinkHost } from "../../../ContentLinkHostContext";
import { ContentLinkPicker } from "../ContentLinkPicker";
import type { ContentLinkColumnConfig, ContentLinkItem } from "../types";
import RichTextRenderer from "../../RichTextPlugin/components/Renderer";
import { createPendingContent } from "@/commands/content";

vi.mock("@/commands/content", () => ({
  createPendingContent: vi.fn(),
}));
vi.mock("@/commands/card", () => ({
  buildCardFromContent: vi.fn(),
  isContentIsCard: vi.fn(async () => true),
}));
vi.mock("@/components/ContentEditDialog", () => ({
  ContentEditDialog: () => null,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(createPendingContent).mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const column: ColumnDef<ContentLinkColumnConfig> = {
  id: "links",
  title: "相关笔记",
  type: "content-link",
  config: { limit: "many" },
};

describe("review 回归：ContentLinkPicker 与 RichTextPlugin 并发/IME/键盘交互", () => {
  it("RichTextPlugin 连点 + 不会并发创建并覆盖前一条", async () => {
    let resolveFirst!: (id: number) => void;
    vi.mocked(createPendingContent).mockImplementationOnce(
      () => new Promise(resolve => (resolveFirst = resolve))
    );
    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <RichTextRenderer
          value={[]}
          column={{ id: "rt", title: "富文本", type: "rich-text" }}
          theme="light"
          readonly={false}
          onCellValueChange={onChange}
        />
      );
    });

    const addBtn = container.querySelector("button[aria-label]") as HTMLButtonElement;
    expect(addBtn).not.toBeNull();
    await act(async () => {
      addBtn.click();
      addBtn.click();
    });
    expect(createPendingContent).toHaveBeenCalledTimes(1);
    expect(addBtn.disabled).toBe(true);

    await act(async () => {
      resolveFirst(100);
      await Promise.resolve();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toHaveLength(1);
    expect(onChange.mock.calls[0][0][0].contentId).toBe(100);
  });

  it("ContentLinkPicker 快捷新建等待期间选区变化时丢弃迟到回调，不恢复已移除项", async () => {
    let resolveCreate!: (item: ContentLinkItem | null) => void;
    const host: ContentLinkHost = {
      resolved: new Map(),
      search: vi.fn(async () => []),
      open: vi.fn(async () => undefined),
      create: vi.fn(
        () => new Promise<ContentLinkItem | null>(resolve => (resolveCreate = resolve))
      ),
    };
    const onChange = vi.fn();
    const initial: ContentLinkItem[] = [{ kind: "card", id: 1, title: "旧卡片A" }];

    await act(async () => {
      root.render(
        <ContentLinkHostContext.Provider value={host}>
          <ContentLinkPicker
            column={column}
            value={initial}
            onChange={onChange}
            onClose={vi.fn()}
          />
        </ContentLinkHostContext.Provider>
      );
    });

    const input = container.querySelector("input") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "新卡片");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const createBtn = [...container.querySelectorAll("button")].find(b =>
      b.textContent?.includes("新卡片")
    ) as HTMLButtonElement;
    expect(createBtn).toBeDefined();

    await act(async () => {
      createBtn.click();
    });
    // 等待新建期间，用户移除了旧卡片 A
    const removeBtn = container.querySelector("button[aria-label]") as HTMLButtonElement;
    await act(async () => {
      removeBtn.click();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith([]);

    // 迟到的新建结果到达，不应把已移除的旧卡片 A 写回
    await act(async () => {
      resolveCreate({ kind: "card", id: 2, title: "新卡片" });
      await Promise.resolve();
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("IME keyCode=229 的 Escape 阻止冒泡，不关闭外层弹层", async () => {
    const onParentKeyDown = vi.fn();
    const onClose = vi.fn();
    const host: ContentLinkHost = {
      resolved: new Map(),
      search: vi.fn(async () => []),
      open: vi.fn(async () => undefined),
    };

    await act(async () => {
      root.render(
        <div onKeyDown={onParentKeyDown}>
          <ContentLinkHostContext.Provider value={host}>
            <ContentLinkPicker column={column} value={[]} onChange={vi.fn()} onClose={onClose} />
          </ContentLinkHostContext.Provider>
        </div>
      );
    });

    const input = container.querySelector("input") as HTMLInputElement;
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(event, "keyCode", { value: 229 });
    await act(async () => {
      input.dispatchEvent(event);
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(onParentKeyDown).not.toHaveBeenCalled();
  });

  it("鼠标点选候选项后仍可继续用方向键和回车操作", async () => {
    vi.useFakeTimers();
    try {
      const host: ContentLinkHost = {
        resolved: new Map(),
        search: vi.fn(async () => [
          {
            kind: "card" as const,
            id: 1,
            contentId: 10,
            title: "卡片一",
            excerpt: "",
            meta: "",
            time: 2,
          },
          {
            kind: "card" as const,
            id: 2,
            contentId: 20,
            title: "卡片二",
            excerpt: "",
            meta: "",
            time: 1,
          },
        ]),
        open: vi.fn(async () => undefined),
      };
      const onChange = vi.fn();

      await act(async () => {
        root.render(
          <ContentLinkHostContext.Provider value={host}>
            <ContentLinkPicker column={column} value={[]} onChange={onChange} onClose={vi.fn()} />
          </ContentLinkHostContext.Provider>
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });

      const firstOpt = container.querySelector('[data-option-index="0"]') as HTMLButtonElement;
      expect(firstOpt).not.toBeNull();
      const input = container.querySelector("input") as HTMLInputElement;
      input.focus();

      // 鼠标按下不应抢走焦点
      const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      await act(async () => {
        firstOpt.dispatchEvent(mouseDown);
        firstOpt.click();
      });
      expect(mouseDown.defaultPrevented).toBe(true);
      expect(onChange).toHaveBeenCalledWith([{ kind: "card", id: 1, title: "卡片一" }]);

      // 接着按 ArrowDown + Enter 选中第二项
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(onChange).toHaveBeenLastCalledWith([{ kind: "card", id: 2, title: "卡片二" }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
