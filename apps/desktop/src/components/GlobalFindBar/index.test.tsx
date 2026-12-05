import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GlobalFindBar from ".";
import { createDomFindSource } from "./domFind";
import {
  type FindSource,
  useFindOwner,
  useFindSource,
  openOwnedFind,
  getFindSource,
} from "./findOwner";

function FindOwner({ open, active = true }: { open: () => void; active?: boolean }) {
  useFindOwner(open, active);
  return null;
}

function ModelFindSource({
  source,
  active = true,
  layer = "page",
}: {
  source: FindSource;
  active?: boolean;
  layer?: "page" | "overlay";
}) {
  useFindSource(source, active, layer);
  return null;
}

const setInputValue = (input: HTMLInputElement, value: string) => {
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  valueSetter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

const openFindBar = () => {
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
};

function getSearchInput() {
  const input = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索当前窗口"]');
  if (!input) throw new Error("查找框尚未打开");
  return input;
}

describe("GlobalFindBar", () => {
  let container: HTMLDivElement;
  let root: Root;
  let highlights: Map<string, unknown>;

  beforeEach(() => {
    highlights = new Map();
    Object.defineProperty(window, "CSS", {
      configurable: true,
      value: { highlights },
    });
    (window as any).Highlight = class Highlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    };
    container = document.createElement("div");
    container.innerHTML = "<p>第一个世界，主世界设置。</p><p>这里再次出现主世界。</p>";
    document.body.appendChild(container);
    const appContainer = document.createElement("div");
    document.body.appendChild(appContainer);
    root = createRoot(appContainer);
    act(() => root.render(<GlobalFindBar />));
  });

  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it.each([{ shiftKey: true }, { isComposing: true }])(
    "为其他快捷键和输入法组合态让出事件：%o",
    options => {
      const next = vi.fn();
      window.addEventListener("keydown", next);
      try {
        act(() =>
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "f",
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
              ...options,
            })
          )
        );
        expect(next).toHaveBeenCalledOnce();
        expect(document.body.querySelector('input[aria-label="搜索当前窗口"]')).toBeNull();
      } finally {
        window.removeEventListener("keydown", next);
      }
    }
  );

  it("有区域接管查找时 Ctrl+F 交给最后注册的接管者，接管者撤销后回到页内查找", () => {
    const ownerRoot = createRoot(document.createElement("div"));
    const page = vi.fn();
    const dialog = vi.fn();
    act(() =>
      ownerRoot.render(
        <>
          <FindOwner open={page} />
          <FindOwner open={dialog} />
        </>
      )
    );
    const query = () => document.body.querySelector('input[aria-label="搜索当前窗口"]');

    act(openFindBar);
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveBeenCalled();
    expect(query()).toBeNull();

    act(() =>
      ownerRoot.render(
        <>
          <FindOwner open={page} />
          <FindOwner open={dialog} active={false} />
        </>
      )
    );
    act(openFindBar);
    expect(page).toHaveBeenCalledTimes(1);

    act(() => ownerRoot.unmount());
    act(openFindBar);
    expect(query()).not.toBeNull();
  });

  it("通过 Ctrl+F 搜索当前窗口内多个编辑器的文本并高亮", async () => {
    act(openFindBar);
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="搜索当前窗口"]');
    expect(input).not.toBeNull();

    act(() => setInputValue(input!, "主世界"));
    await act(async () => Promise.resolve());

    expect(document.body.textContent).toContain("1 / 2");
    expect(highlights.has("tau-global-find")).toBe(true);
    expect(highlights.has("tau-global-find-current")).toBe(true);
  });

  it("支持 Enter 与 Shift+Enter 在结果间循环", async () => {
    act(openFindBar);
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="搜索当前窗口"]'
    )!;
    act(() => setInputValue(input, "主世界"));
    await act(async () => Promise.resolve());

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.body.textContent).toContain("2 / 2");

    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
        })
      );
    });
    expect(document.body.textContent).toContain("1 / 2");
  });

  it("按 Escape 关闭搜索栏并清除高亮", () => {
    act(openFindBar);
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    expect(document.body.querySelector('input[aria-label="搜索当前窗口"]')).toBeNull();
    expect(highlights.size).toBe(0);
  });

  it("全文源只在查找期间响应内容变更，DOM 挂载不会触发重新匹配", async () => {
    vi.useFakeTimers();
    let changed: (() => void) | undefined;
    const release = vi.fn();
    const reveal = vi.fn(() => release);
    const subscribe = vi.fn((listener: () => void) => {
      changed = listener;
      return () => {
        changed = undefined;
      };
    });
    const search = vi.fn(() => ({ count: 3, reveal }));
    try {
      act(() =>
        root.render(
          <>
            <GlobalFindBar />
            <ModelFindSource source={{ search, subscribe }} />
          </>
        )
      );
      expect(search).not.toHaveBeenCalled();
      expect(subscribe).not.toHaveBeenCalled();
      act(openFindBar);
      const input = document.body.querySelector<HTMLInputElement>(
        'input[aria-label="搜索当前窗口"]'
      );
      if (!input) throw new Error("未打开查找栏");
      act(() => setInputValue(input, "主世界"));
      await act(async () => vi.advanceTimersByTimeAsync(32));
      expect(document.body.textContent).toContain("1 / 3");
      expect(search).toHaveBeenCalledTimes(1);
      expect(reveal).toHaveBeenLastCalledWith(0, true);

      await act(async () => {
        container.appendChild(document.createElement("p")).textContent = "屏幕刚挂载的主世界";
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(search).toHaveBeenCalledTimes(1);
      await act(async () => {
        changed?.();
        changed?.();
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(search).toHaveBeenCalledTimes(2);
      expect(reveal).toHaveBeenLastCalledWith(0, false);
      act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
      expect(changed).toBeUndefined();
      expect(release).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("支持区分大小写切换，关闭时将当前命中序号通知给 onClose", async () => {
    const onClose = vi.fn();
    const reveal = vi.fn();
    const search = vi.fn((query: string, options?: { caseSensitive?: boolean }) => ({
      count: options?.caseSensitive && query === "abc" ? 1 : 2,
      reveal,
      onClose,
    }));
    act(() =>
      root.render(
        <>
          <GlobalFindBar />
          <ModelFindSource source={{ search, subscribe: () => () => undefined }} />
        </>
      )
    );
    act(openFindBar);
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="搜索当前窗口"]'
    )!;
    act(() => setInputValue(input, "abc"));
    await act(async () => Promise.resolve());
    expect(search).toHaveBeenLastCalledWith("abc", { caseSensitive: false });
    expect(document.body.textContent).toContain("1 / 2");

    const caseBtn = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="区分大小写"]'
    )!;
    act(() => caseBtn.click());
    await act(async () => Promise.resolve());
    expect(caseBtn.getAttribute("aria-pressed")).toBe("true");
    expect(search).toHaveBeenLastCalledWith("abc", { caseSensitive: true });
    expect(document.body.textContent).toContain("1 / 1");

    act(() =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    );
    expect(onClose).toHaveBeenCalledWith(0);
  });

  it("文章阅读浮层只搜索自身正文，关闭后恢复白板源", async () => {
    const paper = document.createElement("section");
    paper.innerHTML = "<p>主世界</p>";
    document.body.appendChild(paper);
    const board = {
      search: () => ({ count: 3, reveal: () => undefined }),
      subscribe: () => () => undefined,
    };
    const reader = createDomFindSource(() => paper);
    const render = (reading: boolean) => (
      <>
        <GlobalFindBar />
        <ModelFindSource source={board} />
        <ModelFindSource source={reader} active={reading} layer="overlay" />
      </>
    );
    act(() => root.render(render(false)));
    act(openFindBar);
    const input = getSearchInput();
    act(() => setInputValue(input, "主世界"));
    expect(document.body.textContent).toContain("1 / 3");
    act(() => root.render(render(true)));
    const result = getFindSource()?.search("主世界");
    expect(result?.count).toBe(1);
    result?.reveal(0, false);
    const current = highlights.get("tau-global-find-current") as { ranges: Range[] };
    expect(paper.contains(current.ranges[0].startContainer)).toBe(true);
    act(() => root.render(render(false)));
    expect(getFindSource()).toBe(board);
  });

  it("PDF 与文章浮层在 Activity 恢复后保持接管顺序", async () => {
    const pdf = vi.fn();
    const board: FindSource = {
      search: () => ({ count: 0, reveal: () => undefined }),
      subscribe: () => () => undefined,
    };
    const article = createDomFindSource(() => container);
    const render = (mode: "visible" | "hidden", reading: boolean) => (
      <>
        <GlobalFindBar />
        <Activity mode={mode}>
          <div>
            <ModelFindSource source={article} active={reading} layer="overlay" />
            <FindOwner open={pdf} active={reading} />
            <ModelFindSource source={board} />
          </div>
        </Activity>
      </>
    );
    await act(async () => root.render(render("visible", false)));
    await act(async () => root.render(render("visible", true)));
    expect(openOwnedFind()).toBe(true);
    await act(async () => root.render(render("hidden", true)));
    expect(getFindSource()).toBeNull();
    await act(async () => root.render(render("visible", true)));
    expect(openOwnedFind()).toBe(true);
    expect(getFindSource()).toBeNull();
    await act(async () => root.render(render("visible", false)));
    expect(getFindSource()).toBe(board);
  });

  it("PDF 接管时释放已有白板查找，不触发关闭落选或恢复旧焦点", async () => {
    const onClose = vi.fn();
    const board: FindSource = {
      search: () => ({ count: 1, reveal: () => undefined, onClose }),
      subscribe: () => () => undefined,
    };
    const render = (reading: boolean) => (
      <>
        <GlobalFindBar />
        <ModelFindSource source={board} />
        <FindOwner open={() => undefined} active={reading} />
      </>
    );
    act(() => root.render(render(false)));
    act(openFindBar);
    const input = getSearchInput();
    act(() => setInputValue(input, "主世界"));
    act(() => root.render(render(true)));
    expect(document.body.querySelector('input[aria-label="搜索当前窗口"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(highlights.size).toBe(0);
  });

  it("异步结果首次到达时定位，重新排序后仍停在同一个命中身份", async () => {
    vi.useFakeTimers();
    let listener: (() => void) | undefined;
    let keys: string[] = [];
    const shown: { key: string; scroll: boolean }[] = [];
    const board: FindSource = {
      search: () => {
        const current = [...keys];
        return {
          count: current.length,
          getMatchKey: index => current[index],
          reveal: (index, scroll) => {
            shown.push({ key: current[index], scroll });
          },
        };
      },
      subscribe: next => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    };
    act(() =>
      root.render(
        <>
          <GlobalFindBar />
          <ModelFindSource source={board} />
        </>
      )
    );
    act(openFindBar);
    const input = getSearchInput();
    act(() => setInputValue(input, "主世界"));
    await act(async () => vi.advanceTimersByTimeAsync(32));
    expect(shown).toEqual([]);
    keys = ["a", "b"];
    await act(async () => {
      listener?.();
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(shown.at(-1)).toEqual({ key: "a", scroll: true });
    keys = ["b", "a"];
    await act(async () => {
      listener?.();
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(shown.at(-1)).toEqual({ key: "a", scroll: false });
    expect(document.body.textContent).toContain("2 / 2");
    vi.useRealTimers();
  });
});
