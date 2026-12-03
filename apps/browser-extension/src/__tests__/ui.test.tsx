import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ControllerContext } from "../content/ui/context";
import { SelectionToolbar } from "../content/ui/SelectionToolbar";
import { Panel } from "../content/ui/Panel";
import { NoteEditor } from "../content/ui/Annotations";
import { ImageOverlay } from "../content/ui/ImageOverlay";
import { actionsTranslator } from "../content/actions.i18n";
import { initialChat, useCompanion } from "../content/state/store";
import { extensionLocaleSource } from "../shared/i18n";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const controller = {
  highlight: vi.fn(),
  annotate: vi.fn(),
  quickAsk: vi.fn(),
  excerpt: vi.fn(),
  copySelection: vi.fn(),
  saveNoteOf: vi.fn(),
  annotations: { rangeOf: () => ({ getBoundingClientRect: () => rect }) },
  removeAnnotation: vi.fn(),
  clearSelection: vi.fn(() => useCompanion.setState({ selection: null })),
  closePanel: vi.fn(() => useCompanion.setState({ panelOpen: false })),
  setTab: vi.fn((tab: string) => useCompanion.setState({ tab: tab as never })),
  retryConnect: vi.fn(),
  openTau: vi.fn(),
  hideOnSite: vi.fn(),
  excerptImage: vi.fn(),
  askImage: vi.fn(),
  chat: { content: () => ({ blocks: [], length: 6100, title: "", url: "" }) },
} as never;

let container: HTMLDivElement;
let root: Root;
const render = (node: React.ReactNode) =>
  act(() =>
    root.render(<ControllerContext.Provider value={controller}>{node}</ControllerContext.Provider>)
  );
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    item => item.getAttribute("aria-label") === label || item.textContent === label
  );

beforeEach(() => {
  extensionLocaleSource.setLocale("zh-CN");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useCompanion.setState({
    selection: null,
    panelOpen: false,
    tab: "chat",
    status: { state: "unpaired" },
    annotations: [],
    editingNoteId: null,
    chat: initialChat("s"),
  });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

const rect = { top: 200, left: 100, bottom: 220, right: 300, width: 200, height: 20 };

it("图片胶囊点击后可再次出现，并在换页或图片移除时关闭", async () => {
  vi.useFakeTimers();
  const article = document.createElement("article");
  article.textContent = "正文".repeat(200);
  const image = document.createElement("img");
  image.src = "https://images.test/a.png";
  Object.defineProperties(image, {
    complete: { value: true },
    naturalWidth: { value: 400 },
    naturalHeight: { value: 300 },
  });
  image.getBoundingClientRect = () => ({
    ...rect,
    width: 400,
    height: 300,
    x: 100,
    y: 200,
    toJSON: () => ({}),
  });
  article.append(image);
  document.body.append(article);
  useCompanion.setState({
    hiddenOnSite: false,
    muteSelection: false,
    readingPrefs: { imageHoverPill: true, selectionShortcuts: true },
  });
  try {
    render(<ImageOverlay />);
    const hover = async () =>
      act(async () => {
        image.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
        vi.advanceTimersByTime(270);
      });
    await hover();
    const pill = container.querySelector('[role="toolbar"]');
    if (!pill) throw new Error("未显示图片胶囊");
    await act(async () =>
      pill.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: image }))
    );
    await act(async () => pill.querySelector("button")!.click());
    await hover();
    expect(container.querySelector('[role="toolbar"]')).not.toBeNull();
    await act(async () => useCompanion.setState({ pageUrl: "https://new.test/" }));
    expect(container.querySelector('[role="toolbar"]')).toBeNull();
    await hover();
    await act(async () => image.remove());
    expect(container.querySelector('[role="toolbar"]')).toBeNull();
  } finally {
    article.remove();
    vi.useRealTimers();
  }
});

describe("选区工具条", () => {
  it("没有选区时不渲染；新选区给五色、批注、问 AI、摘录、复制", async () => {
    render(<SelectionToolbar />);
    expect(container.querySelector('[role="toolbar"]')).toBeNull();
    await act(async () =>
      useCompanion.setState({ selection: { rect, text: "原文", annotationId: null, block: 2 } })
    );
    expect(container.querySelectorAll('[aria-label$="色高亮"]')).toHaveLength(5);
    expect(button("摘录")).toBeTruthy();
    await act(async () => button("绿色高亮")!.click());
    expect((controller as any).highlight).toHaveBeenCalledWith("green");
  });

  it("问 AI 展开四项，Esc 先收菜单再清选区", async () => {
    render(<SelectionToolbar />);
    await act(async () =>
      useCompanion.setState({ selection: { rect, text: "原文", annotationId: null, block: null } })
    );
    const ai = [...container.querySelectorAll("button")].find(item =>
      item.textContent?.includes("问 AI")
    )!;
    await act(async () => ai.click());
    const menu = container.querySelector('[role="menu"]');
    const selection = useCompanion.getState().selection;
    for (const locale of ["zh-TW", "en-US"] as const) {
      await act(async () => extensionLocaleSource.setLocale(locale));
      expect(container.querySelector('[role="menu"]')).toBe(menu);
      expect(useCompanion.getState().selection).toBe(selection);
      expect((controller as any).quickAsk).not.toHaveBeenCalled();
      expect((controller as any).highlight).not.toHaveBeenCalled();
      expect((controller as any).excerpt).not.toHaveBeenCalled();
    }
    await act(async () => dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(container.querySelector('[role="menu"]')).toBeNull();
    await act(async () => dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect((controller as any).clearSelection).toHaveBeenCalled();
  });

  it("点中已有标注时换成删除", async () => {
    render(<SelectionToolbar />);
    await act(async () =>
      useCompanion.setState({
        annotations: [
          { id: "a1", color: "blue", text: "原文", note: "", anchor: null, createdAt: 0 },
        ],
        selection: { rect, text: "原文", annotationId: "a1", block: null },
      })
    );
    expect(button("摘录")).toBeUndefined();
    await act(async () =>
      [...container.querySelectorAll("button")].find(item => item.textContent === "删除")!.click()
    );
    expect((controller as any).removeAnnotation).toHaveBeenCalledWith("a1");
  });
});

describe("面板", () => {
  it("未连接时可唤起 Tau；启动等待与超时分别给出真实提示", async () => {
    useCompanion.setState({ panelOpen: true, status: { state: "offline" } });
    render(<Panel />);
    await act(async () => button("打开 Tau 并连接")!.click());
    expect((controller as any).openTau).toHaveBeenCalledOnce();
    await act(async () => button("已打开 Tau？重新检测")!.click());
    expect((controller as any).retryConnect).toHaveBeenCalledOnce();
    await act(async () => useCompanion.setState({ status: { state: "launching" } }));
    expect(container.textContent).toContain("正在等待 Tau");
    expect(button("打开 Tau 并连接")).toBeUndefined();
    await act(async () =>
      useCompanion.setState({ status: { state: "offline", launchTimedOut: true } })
    );
    expect(container.textContent).toContain("还没有连上 Tau");
    expect(button("再次打开 Tau")).toBeTruthy();
  });

  it("等待授权时对话页签显示校验码", async () => {
    useCompanion.setState({ panelOpen: true, status: { state: "pairing", code: "4827" } });
    render(<Panel />);
    expect(container.querySelector('[aria-label="校验码 4827"]')?.textContent).toBe("4827");
    expect(container.textContent).toContain("等待授权");
  });

  it("已连接时显示上下文与建议问题；切页签；Esc 关闭", async () => {
    useCompanion.setState({
      panelOpen: true,
      status: { state: "ready", scopes: ["chat", "annotations", "notes"] },
    });
    render(<Panel />);
    expect(container.textContent).toContain("本页 · 6.1k 字");
    expect(container.textContent).toContain("总结本页");
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>("nav button")]
        .find(item => item.textContent?.startsWith("标注"))!
        .click()
    );
    expect(container.textContent).toContain("选中页面文字即可高亮或批注");
    await act(async () => dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect((controller as any).closePanel).toHaveBeenCalled();
  });
});

describe("页面笔记", () => {
  it("笔记页签嵌入扩展自己的笔记页，带上当前网页（去掉 hash）", async () => {
    const { NoteTab } = await import("../content/ui/NoteTab");
    const noteController = {
      ...(controller as object),
      noteUrl: (pageUrl: string) =>
        `chrome-extension://x/note.html?url=${encodeURIComponent(pageUrl.split("#")[0])}`,
    } as never;
    useCompanion.setState({ pageUrl: "https://a.com/post#top" });
    await act(async () =>
      root.render(
        <ControllerContext.Provider value={noteController}>
          <NoteTab />
        </ControllerContext.Provider>
      )
    );
    const frame = container.querySelector("iframe")!;

    expect(frame.getAttribute("src")).toBe(
      "chrome-extension://x/note.html?url=https%3A%2F%2Fa.com%2Fpost"
    );
    const src = frame.getAttribute("src");
    for (const locale of ["zh-TW", "en-US"] as const) {
      await act(async () => extensionLocaleSource.setLocale(locale));
      expect(container.querySelector("iframe")).toBe(frame);
      expect(frame.getAttribute("src")).toBe(src);
    }
  });
});

describe("批注草稿", () => {
  it("切换语言保留编辑对象与未保存内容，确认仍写入原标注", async () => {
    const item = {
      id: "annotation-original",
      color: "blue" as const,
      text: "原文",
      note: "已有批注",
      anchor: null,
      createdAt: 0,
    };
    useCompanion.setState({ annotations: [item], editingNoteId: item.id });
    render(<NoteEditor />);
    const input = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        input,
        "未保存的内容"
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const locale of ["zh-TW", "en-US"] as const) {
      await act(async () => extensionLocaleSource.setLocale(locale));
      expect(container.querySelector("textarea")).toBe(input);
      expect(input.value).toBe("未保存的内容");
      expect(useCompanion.getState().annotations[0]).toBe(item);
      expect(useCompanion.getState().editingNoteId).toBe(item.id);
      expect((controller as any).saveNoteOf).not.toHaveBeenCalled();
    }
    await act(async () => button(actionsTranslator.t("save"))!.click());
    expect((controller as any).saveNoteOf).toHaveBeenCalledExactlyOnceWith(item.id, "未保存的内容");
  });
});

it("剪藏层中的 Select 先消费 Esc，第二次 Esc 才退出剪藏", async () => {
  const { Select, PortalScope } = await import("@tau/ui");
  const { useEscLayer } = await import("../content/ui/context");
  const close = vi.fn();
  function ClipLayer() {
    useEscLayer(true, close);
    return (
      <PortalScope>
        <Select options={[{ value: "root", label: "Root" }]} />
      </PortalScope>
    );
  }
  const host = document.createElement("tau-companion");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "closed" });
  const mount = document.createElement("div");
  shadow.append(mount);
  const scopedRoot = createRoot(mount);
  try {
    await act(async () => scopedRoot.render(<ClipLayer />));
    const trigger = shadow.querySelector('[role="combobox"]');
    if (!trigger) throw new Error("missing select trigger");
    await act(async () =>
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }))
    );
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          composed: true,
          cancelable: true,
        })
      )
    );
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(close).not.toHaveBeenCalled();
    await act(async () =>
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          composed: true,
          cancelable: true,
        })
      )
    );
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => scopedRoot.unmount());
    host.remove();
  }
});

it("选区模式拦截页面控件激活，退出后完整归还事件", async () => {
  const { RegionPickerOverlay } = await import("../content/ui/RegionPickerOverlay");
  const { initialClip } = await import("../content/state/store");
  const selected = vi.fn(),
    activated = vi.fn();
  const pageButton = document.createElement("button");
  pageButton.addEventListener("mousedown", activated);
  document.body.append(pageButton);
  const pickingController = { clip: { selectRegion: selected, cancelPicking: vi.fn() } } as never;
  try {
    useCompanion.setState({ clip: { ...initialClip(), picking: true } });
    await act(async () =>
      root.render(
        <ControllerContext.Provider value={pickingController}>
          <RegionPickerOverlay />
        </ControllerContext.Provider>
      )
    );
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    pageButton.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(activated).not.toHaveBeenCalled();
    await act(async () =>
      pageButton.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
    );
    expect(selected).toHaveBeenCalledWith(pageButton);
    await act(async () => useCompanion.setState({ clip: initialClip() }));
    pageButton.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(activated).toHaveBeenCalledTimes(1);
  } finally {
    pageButton.remove();
  }
});
