import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationToken } from "@embedpdf/react/annotation";
import { InteractionToken } from "@embedpdf/react/interaction";
import { LinkToken, type Link } from "@embedpdf/react/link";
import { DocumentScope, KernelProvider } from "@embedpdf/react/runtime";
import { SelectionToken } from "@embedpdf/react/selection";
import { Stage, StageToken } from "@embedpdf/react/stage";
import { PdfLinkLayer } from "../PdfLinkLayer";
import { openLinkPdf } from "../../__tests__/pdfLinkFixture";

const boundary = vi.hoisted(() => ({ openExternal: vi.fn(async () => undefined) }));
vi.mock("@/commands", () => ({ openExternal: boundary.openExternal }));

import { useExternalWebLinkClick } from "@/features/web/openInDock";

let fixture: Awaited<ReturnType<typeof openLinkPdf>>;
let root: Root;
let container: HTMLDivElement;
let activated: Array<{ link: Link; external: boolean }>;

function Links() {
  useExternalWebLinkClick();
  return (
    <Stage>
      {() => (
        <PdfLinkLayer
          onLinkActivate={(_page, link, modifiers) => activated.push({ link, ...modifiers })}
          onLinkHoverEnter={() => undefined}
          onLinkHoverLeave={() => undefined}
        />
      )}
    </Stage>
  );
}

beforeEach(async () => {
  vi.stubGlobal("Worker", undefined);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = () => undefined;
      disconnect = () => undefined;
    }
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(816);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 816,
    bottom: 600,
    width: 816,
    height: 600,
    toJSON: () => ({}),
  });
  fixture = await openLinkPdf();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  activated = [];
  boundary.openExternal.mockClear();
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  await fixture.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  act(() =>
    root.render(
      <KernelProvider kernel={fixture.kernel}>
        <DocumentScope id={fixture.documentId}>
          <Links />
        </DocumentScope>
      </KernelProvider>
    )
  );
}

async function loadLinks() {
  mount();
  await act(async () => {
    await fixture.kernel.capability(AnnotationToken).refresh();
  });
}

function anchor(link: Link) {
  const label = fixture.kernel.capability(LinkToken).getLabel(link);
  const element = [...container.querySelectorAll<HTMLAnchorElement>("[role=link]")].find(
    node => node.getAttribute("aria-label") === label
  );
  if (!element) throw new Error("Link anchor did not load");
  return element;
}

function links() {
  const items = fixture.kernel.capability(LinkToken).listLinks(0);
  const web = items.find(
    link => link.target.kind === "uri" && link.target.uri.startsWith("https:")
  );
  const internal = items.find(link => link.target.kind === "goto");
  if (!web || !internal) throw new Error("Fixture links did not load");
  return { web, internal };
}

function event(element: Element, type: string, x: number, y: number, options: MouseEventInit = {}) {
  const evt = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    ...options,
  });
  Object.defineProperties(evt, { pointerId: { value: 1 }, pointerType: { value: "mouse" } });
  act(() => {
    element.dispatchEvent(evt);
  });
}

function point(link: Link) {
  const stage = fixture.kernel.capability(StageToken);
  const at = stage.pageToViewport(fixture.pages[0].ref, {
    x: link.bounds.x + 3,
    y: link.bounds.y + 10,
  });
  if (!at) throw new Error("Page is not placed");
  return at;
}

function click(link: Link, options: MouseEventInit = {}) {
  const element = anchor(link);
  const { x, y } = point(link);
  event(element, "pointerdown", x, y, { buttons: 1, ...options });
  event(element, "pointerup", x, y, options);
  event(element, "click", x, y, { detail: 1, ...options });
}

describe("PDF 链接与阅读手势", () => {
  // annotationPlugin 持有链接时不发 link.onLoaded；首次空列表必须随着真实模型加载更新。
  it("标注异步加载完成后出现可激活的链接", async () => {
    await loadLinks();
    vi.useFakeTimers();
    const { web } = links();
    click(web);
    act(() => vi.advanceTimersByTime(1000));
    expect(activated.map(item => item.link.target)).toEqual([web.target]);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])(
    "修饰键点击只由链接层打开一次 %o",
    async modifiers => {
      await loadLinks();
      vi.useFakeTimers();
      const { web } = links();
      click(web, modifiers);
      act(() => vi.advanceTimersByTime(1000));
      expect(activated.map(item => item.external)).toEqual([true]);
      expect(boundary.openExternal).not.toHaveBeenCalled();
    }
  );

  it("Ctrl 拖拽后即使产生 click 也不打开外链", async () => {
    await loadLinks();
    vi.useFakeTimers();
    const { web } = links();
    const element = anchor(web),
      { x, y } = point(web);
    event(element, "pointerdown", x, y, { buttons: 1, ctrlKey: true });
    event(element, "pointermove", x + 20, y, { buttons: 1, ctrlKey: true });
    event(element, "pointerup", x + 20, y, { ctrlKey: true });
    event(element, "click", x + 20, y, { detail: 1, ctrlKey: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(activated).toEqual([]);
    expect(boundary.openExternal).not.toHaveBeenCalled();
  });

  it("Ctrl 主键同时产生 contextmenu 和 click 时仍只激活一次", async () => {
    await loadLinks();
    vi.useFakeTimers();
    const { web } = links();
    const element = anchor(web),
      { x, y } = point(web);
    event(element, "pointerdown", x, y, { buttons: 1, ctrlKey: true });
    event(element, "contextmenu", x, y, { ctrlKey: true });
    event(element, "pointerup", x, y, { ctrlKey: true });
    event(element, "click", x, y, { detail: 1, ctrlKey: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(activated.map(item => item.external)).toEqual([true]);
    expect(boundary.openExternal).not.toHaveBeenCalled();
  });

  it("重叠高亮消费点击后不会继续跳转链接", async () => {
    await loadLinks();
    vi.useFakeTimers();
    click(links().internal);
    act(() => vi.advanceTimersByTime(1000));
    expect(
      fixture.kernel
        .capability(AnnotationToken)
        .selection.getSelected()
        .map(item => item.subtype)
    ).toEqual(["highlight"]);
    expect(activated).toEqual([]);
  });

  it("双击选中链接文字时取消第一次点击的待跳转动作", async () => {
    await loadLinks();
    const selection = fixture.kernel.capability(SelectionToken);
    act(() => selection.selectPage(0));
    await vi.waitFor(() =>
      expect(selection.getSnapshot().pages[0]?.segments.length).toBeGreaterThan(0)
    );
    act(() => selection.clear());
    vi.useFakeTimers();
    const { web } = links();
    click(web);
    act(() => vi.advanceTimersByTime(100));
    click(web, { detail: 2 });
    act(() => vi.advanceTimersByTime(1000));
    expect(selection.hasSelection()).toBe(true);
    expect((await selection.readText()).trim()).toBe("alpha");
    expect(activated).toEqual([]);
  });

  it("工具切换和卸载会取消未执行的跳转，键盘激活仍立即执行", async () => {
    await loadLinks();
    vi.useFakeTimers();
    const { web } = links();
    click(web);
    act(() => fixture.kernel.capability(InteractionToken).activateTool("pan"));
    act(() => vi.advanceTimersByTime(1000));
    expect(activated).toEqual([]);
    act(() => fixture.kernel.capability(InteractionToken).activateTool("pointer"));
    act(() =>
      anchor(web).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
      )
    );
    expect(activated.map(item => item.external)).toEqual([false]);
    click(web);
    act(() => root.render(null));
    act(() => vi.advanceTimersByTime(1000));
    expect(activated.map(item => item.external)).toEqual([false]);
  });
});
