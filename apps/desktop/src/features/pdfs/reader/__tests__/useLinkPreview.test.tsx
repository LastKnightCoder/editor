import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationToken } from "@embedpdf/react/annotation";
import { LinkToken } from "@embedpdf/react/link";
import { useLinkPreview } from "../useLinkPreview";
import { openLinkPdf } from "./pdfLinkFixture";

let fixture: Awaited<ReturnType<typeof openLinkPdf>>;
let root: Root;
let container: HTMLDivElement;
let preview: ReturnType<typeof useLinkPreview>;

function Harness({ tool = "pointer" }: { tool?: string }) {
  preview = useLinkPreview({
    link: fixture.kernel.capability(LinkToken),
    activeToolId: tool,
    pageIndexOf: page =>
      fixture.pages.find(item => item.ref.objectNumber === page.objectNumber)?.index,
    sectionTitle: () => undefined,
  });
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("Worker", undefined);
  fixture = await openLinkPdf();
  await fixture.kernel.capability(AnnotationToken).refresh();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
  vi.useFakeTimers();
});
afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  await fixture.close();
  vi.unstubAllGlobals();
});

function links() {
  const items = fixture.kernel.capability(LinkToken).listLinks(0);
  const internal = items.find(item => item.target.kind === "goto");
  const external = items.find(
    item => item.target.kind === "uri" && item.target.uri.startsWith("https:")
  );
  const blocked = items.find(
    item => item.target.kind === "uri" && item.target.uri.startsWith("javascript:")
  );
  if (!internal || !external || !blocked) throw new Error("Fixture links did not load");
  return { internal, external, blocked };
}

describe("链接悬停预读", () => {
  // 原实现进入外链取消了内链的关闭计时器，随后外链离开因 id 不同也无法关闭旧卡。
  it("移向外链或被拦截的协议时清掉未钉住的旧卡", () => {
    const { internal, external, blocked } = links();
    for (const next of [external, blocked]) {
      act(() => preview.enter(fixture.pages[0].ref, internal));
      act(() => vi.advanceTimersByTime(1000));
      expect(preview.preview?.linkId).toBe(internal.id);
      act(() => {
        preview.leave(internal.id);
        preview.enter(fixture.pages[0].ref, next);
      });
      expect(preview.preview).toBeNull();
      act(() => preview.leave(next.id));
      act(() => vi.advanceTimersByTime(1000));
      expect(preview.preview).toBeNull();
      expect(preview.externalHint).toBeNull();
    }
  });

  it("连续悬停以最后的目标为准，进入卡片取消关闭，钉住后保留对照", () => {
    const { internal, external } = links();
    act(() => {
      preview.enter(fixture.pages[0].ref, internal);
      preview.leave(internal.id);
      preview.enter(fixture.pages[0].ref, external);
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(preview.preview).toBeNull();
    expect(preview.externalHint?.host).toBe("example.com");
    act(() => preview.enter(fixture.pages[0].ref, internal));
    act(() => vi.advanceTimersByTime(1000));
    act(() => {
      preview.leave(internal.id);
      preview.clearTimers();
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(preview.preview?.linkId).toBe(internal.id);
    act(() => preview.setPreview(current => current && { ...current, pinned: true }));
    act(() => preview.enter(fixture.pages[0].ref, external));
    expect(preview.preview?.pinned).toBe(true);
    act(() => root.render(<Harness tool="pan" />));
    expect(preview.preview?.pinned).toBe(true);
    expect(preview.externalHint).toBeNull();
  });

  it("抓手切换和卸载会取消等待中的预读", () => {
    const { internal } = links();
    act(() => preview.enter(fixture.pages[0].ref, internal));
    act(() => root.render(<Harness tool="pan" />));
    act(() => vi.advanceTimersByTime(1000));
    expect(preview.preview).toBeNull();
    act(() => root.render(<Harness />));
    act(() => preview.enter(fixture.pages[0].ref, internal));
    act(() => root.render(null));
    act(() => vi.advanceTimersByTime(1000));
    act(() => root.render(<Harness />));
    expect(preview.preview).toBeNull();
  });
});
