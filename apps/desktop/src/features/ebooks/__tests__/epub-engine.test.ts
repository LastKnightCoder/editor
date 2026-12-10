import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import {
  sanitizeEpubDocument,
  isSafeEbookExternalUrl,
  type FoliateViewElement,
} from "@tau/epub-engine";
import { validateEpubArchiveEntries } from "@tau/epub-engine/archive-limits";
import { makeZipLoader } from "../../../../../../packages/epub-engine/vendor/foliate/zip-loader.js";
import { FixedLayout } from "../../../../../../packages/epub-engine/vendor/foliate/fixed-layout.js";
import { Paginator } from "../../../../../../packages/epub-engine/vendor/foliate/paginator.js";
import { createEbookImageAction, readEbookImage } from "../reader/ebookImage";
import useSettingStore from "@/stores/useSettingStore";
import { rememberDatabaseConnection } from "@/services/command-context";
import { View, makeBook } from "../../../../../../packages/epub-engine/vendor/foliate/view.js";
import {
  createStoreZip,
  simpleEpub,
} from "../../../../src-electron/main/modules/__tests__/epub-fixtures";
import { syncEbookAnnotationOverlays } from "../reader/annotationOverlay";
import { EHighlightColor, type EbookAnnotation } from "@/types";

if (!CSSStyleSheet.prototype.replaceSync) CSSStyleSheet.prototype.replaceSync = () => {};

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("EPUB 不受信任内容与资源边界", () => {
  it.each(["database", "reader", "connection"])(
    "插图等待期间 %s 变化后不继续写入、复制或启动 AI",
    async reason => {
      const state = useSettingStore.getState();
      let active = "source.db";
      vi.spyOn(useSettingStore, "getState").mockImplementation(() => ({
        ...state,
        setting: { ...state.setting, database: { ...state.setting.database, active } },
      }));
      rememberDatabaseConnection({ databaseName: active, connectionId: "source-connection" });
      let isCurrent = true;
      let complete!: (response: Response) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          () =>
            new Promise<Response>(resolve => {
              complete = resolve;
            })
        )
      );
      const action = createEbookImageAction(active, new AbortController().signal, () => isCurrent);
      const next = vi.fn();
      const task = action.read("https://example.com/figure").then(next);
      if (reason === "database") active = "other.db";
      else if (reason === "reader") isCurrent = false;
      else rememberDatabaseConnection({ databaseName: active, connectionId: "replacement" });
      complete(new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/png" } }));
      await expect(task).rejects.toThrow();
      expect(next).not.toHaveBeenCalled();
    }
  );
  it("清除主动内容和混淆的危险协议，并保留正文与书内锚点", () => {
    const doc = new DOMParser().parseFromString(
      '<html><body onload="attack()"><script>attack()</script><iframe srcdoc="bad"></iframe><p>正文<a href="#note">注释</a></p><a href="java&#x09;script:attack()">bad</a></body></html>',
      "text/html"
    );
    sanitizeEpubDocument(doc);
    expect(doc.body.textContent).toContain("正文");
    expect(doc.querySelector("script,iframe,[onload]")).toBeNull();
    expect(doc.querySelectorAll("a")[0].getAttribute("href")).toBe("#note");
    expect(doc.querySelectorAll("a")[1].hasAttribute("href")).toBe(false);
    expect(isSafeEbookExternalUrl("https://example.com")).toBe(true);
    expect(isSafeEbookExternalUrl("file:///tmp/command")).toBe(false);
  });

  it("预算同时限制单项、累计字节、条目数及穿越路径", () => {
    const limits = { maxEntryBytes: 8, maxTotalBytes: 10, maxEntries: 2 };
    const entry = (filename: string, uncompressedSize: number) => ({ filename, uncompressedSize });
    expect(() => validateEpubArchiveEntries([entry("a", 8), entry("b", 2)], limits)).not.toThrow();
    for (const entries of [
      [entry("a", 9)],
      [entry("a", 8), entry("b", 3)],
      [entry("a", 1), entry("b", 1), entry("c", 1)],
      [entry("../a", 1)],
    ]) {
      expect(() => validateEpubArchiveEntries(entries, limits)).toThrow();
    }
  });

  it("受限 ZIP 加载器仍可读取真实章节与图片字节", async () => {
    const zip = createStoreZip([
      { name: "chapter.xhtml", content: "正文" },
      { name: "image.png", content: Buffer.from([1, 2, 3]) },
    ]);
    const loader = await makeZipLoader(new Blob([new Uint8Array(zip).buffer]));
    try {
      expect(await loader.loadText("chapter.xhtml")).toBe("正文");
      const blob = await loader.loadBlob("image.png", "image/png");
      if (!blob) throw new Error("missing image");
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      await loader.close();
    }
  });

  it("插图读取拒绝本地协议和非图片响应，并在超过预算时取消流", async () => {
    const fetchImage = vi.fn();
    vi.stubGlobal("fetch", fetchImage);
    const signal = new AbortController().signal;
    await expect(readEbookImage("file:///private/book.png", signal)).rejects.toThrow();
    expect(fetchImage).not.toHaveBeenCalled();
    fetchImage.mockResolvedValue(
      new Response("<script>bad</script>", { headers: { "content-type": "text/html" } })
    );
    await expect(readEbookImage("https://example.com/figure", signal)).rejects.toThrow();
    const cancel = vi.fn();
    fetchImage.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3]));
          },
          cancel,
        }),
        { headers: { "content-type": "image/png" } }
      )
    );
    await expect(readEbookImage("https://example.com/figure", signal, 2)).rejects.toThrow(
      "超过限制"
    );
    expect(cancel).toHaveBeenCalled();
  });
});

describe("章节与标注生命周期", () => {
  it("同章并发加载共享资源地址，释放其中一个引用不撤销另一个仍在使用的地址", async () => {
    let counter = 0;
    const create = vi.fn(() => `blob:chapter-${++counter}`);
    const revoke = vi.fn();
    vi.stubGlobal(
      "URL",
      Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke })
    );
    const book = await makeBook(new Blob([new Uint8Array(simpleEpub("chapter content")).buffer]));
    try {
      const section = book.sections?.[0];
      if (!section?.load) throw new Error("missing section");
      const [first, second] = await Promise.all([section.load(), section.load()]);
      expect(first).toBe(second);
      expect(create).toHaveBeenCalledTimes(1);
      const content = await (
        section as typeof section & { loadContent(): Promise<string> }
      ).loadContent();
      expect(content).toContain("chapter content");
      const unload = (section as typeof section & { unload(): void }).unload;
      unload();
      expect(revoke).not.toHaveBeenCalled();
      unload();
      expect(revoke).toHaveBeenCalledWith(first);
    } finally {
      book.destroy?.();
    }
  });
  it.each(["source", "iframe"])(
    "流式分页在 %s 加载期间销毁后不复活 iframe 或触发 load",
    async phase => {
      let complete!: (src: string) => void;
      const source = new Promise<string>(resolve => {
        complete = resolve;
      });
      const load = vi.fn(() => source);
      const renderer = new Paginator();
      document.body.append(renderer);
      const loaded = vi.fn();
      renderer.addEventListener("load", loaded);
      renderer.open({ sections: [{ id: "one", size: 10, load }] });
      const navigation = renderer.goTo({ index: 0 });
      await vi.waitFor(() => expect(load).toHaveBeenCalled());
      let iframe: HTMLIFrameElement | null = null;
      if (phase === "iframe") {
        complete("about:blank");
        await vi.waitFor(() => expect(renderer.shadowRoot?.querySelector("iframe")).not.toBeNull());
        iframe = renderer.shadowRoot?.querySelector("iframe") ?? null;
      }
      const repeated = phase === "iframe" ? renderer.goTo({ index: 0 }) : Promise.resolve();
      const completed = Promise.all([navigation, repeated]);
      await Promise.resolve();
      await Promise.resolve();
      renderer.destroy();
      complete("about:blank");
      iframe?.dispatchEvent(new Event("load"));
      await completed;
      expect(renderer.getContents()).toEqual([]);
      expect(renderer.shadowRoot?.querySelector("iframe")).toBeNull();
      expect(loaded).not.toHaveBeenCalled();
    }
  );
  it("CFI 失效后的原文回退只绘制一次，后续换色与删除不残留", async () => {
    const doc = new DOMParser().parseFromString(
      "<body><p>recover this quote</p></body>",
      "text/html"
    );
    const marks = new Map<string, { text: string; color: unknown }>();
    const layer = {
      add: (key: string, range: Range, _draw: unknown, options: { color: unknown }) =>
        marks.set(key, { text: range.toString(), color: options.color }),
      remove: (key: string) => marks.delete(key),
    };
    const view = {
      renderer: { getContents: () => [{ index: 2, doc, overlayer: layer }] },
      resolveCFI: () => {
        throw new Error("old CFI");
      },
    } as unknown as FoliateViewElement;
    const ann = {
      id: 1,
      cfi: "epubcfi(/6/6!/4/2/1:999)",
      spineIndex: 2,
      quoteText: "this quote",
      quoteContext: {},
      color: EHighlightColor.Yellow,
      style: "highlight",
    } as EbookAnnotation;
    syncEbookAnnotationOverlays(view, [ann]);
    await Promise.resolve();
    expect([...marks.values()].map(m => m.text)).toEqual(["this quote"]);
    const previousColor = marks.get(ann.cfi)?.color;
    syncEbookAnnotationOverlays(view, [
      { ...ann, color: EHighlightColor.Blue, style: "underline" },
    ]);
    expect(marks.size).toBe(1);
    expect(marks.get(ann.cfi)?.color).not.toBe(previousColor);
    syncEbookAnnotationOverlays(view, []);
    expect(marks.size).toBe(0);
  });

  it("固定版式章节挂载后暴露章节身份和标注图层", async () => {
    vi.spyOn(CSSStyleSheet.prototype, "replaceSync").mockImplementation(() => {});
    const book = {
      rendition: { spread: "none" },
      sections: [{ id: "one", size: 10, load: async () => "about:blank" }],
    };
    const renderer = new FixedLayout();
    document.body.append(renderer);
    renderer.open(book);
    renderer.addEventListener("create-overlayer", (event: Event) => {
      const { detail } = event as CustomEvent;
      detail.attach({ element: document.createElement("div"), redraw() {} });
    });
    const navigation = renderer.goTo({ index: 0 });
    await vi.waitFor(() => expect(renderer.shadowRoot?.querySelector("iframe")).not.toBeNull());
    const iframe = renderer.shadowRoot?.querySelector("iframe");
    if (!iframe) throw new Error("章节 iframe 未挂载");
    expect(
      iframe.sandbox?.contains("allow-scripts") ??
        iframe.getAttribute("sandbox")?.includes("allow-scripts")
    ).not.toBe(true);
    const doc = document.implementation.createHTMLDocument();
    doc.head.innerHTML = '<meta name="viewport" content="width=800,height=1200">';
    Object.defineProperty(iframe, "contentDocument", { value: doc });
    iframe.dispatchEvent(new Event("load"));
    await navigation;
    expect(renderer.getContents()).toMatchObject([
      { index: 0, doc: expect.any(Document), overlayer: expect.any(Object) },
    ]);
    renderer.destroy();
    expect(renderer.getContents()).toEqual([]);
  });

  it("relocate 使用同一 spine 序号，只有最后线性章节末尾报告结束", async () => {
    vi.spyOn(CSSStyleSheet.prototype, "replaceSync").mockImplementation(() => {});
    const book = {
      metadata: {},
      rendition: { layout: "pre-paginated", spread: "none" },
      sections: [
        { id: "cover", size: 1, linear: "no" },
        { id: "one", size: 100 },
        { id: "two", size: 1 },
      ],
      splitTOCHref: (href: string) => [href],
      getTOCFragment: () => null,
      toc: [],
      pageList: [],
    };
    const view = new View();
    await view.open(book);
    const locations: Array<{ index: number; atEnd: boolean; linearSectionCount: number }> = [];
    view.addEventListener("relocate", (event: Event) =>
      locations.push((event as CustomEvent).detail)
    );
    const renderer = view.renderer;
    if (!renderer) throw new Error("阅读器未初始化");
    for (const [index, fraction, size] of [
      [1, 0.99, 0.01],
      [2, 0.1, 0.1],
      [2, 0.9, 0.1],
    ])
      renderer.dispatchEvent(
        new CustomEvent("relocate", { detail: { index, fraction, size, range: null } })
      );
    for (const index of [1, 2])
      renderer.dispatchEvent(
        new CustomEvent("relocate", {
          detail: { index, fraction: 0.8, size: 0.1995, sectionAtEnd: true, range: null },
        })
      );
    expect(locations.map(l => [l.index, l.atEnd, l.linearSectionCount])).toEqual([
      [1, false, 2],
      [2, false, 2],
      [2, true, 2],
      [1, false, 2],
      [2, true, 2],
    ]);
    view.close();
  });
  it("打开尚未完成时关闭视图，后续完成不能重新挂载 renderer", async () => {
    const destroy = vi.fn();
    const book = {
      metadata: {},
      rendition: { layout: "pre-paginated" },
      sections: [{ id: "one", size: 10 }],
      splitTOCHref: (href: string) => [href],
      getTOCFragment: () => null,
      toc: [],
      destroy,
    };
    const view = new View();
    const opening = view.open(book);
    view.close();
    await opening;
    expect(view.renderer).toBeNull();
    expect(view.book).toBeNull();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it.each(["source", "iframe"])(
    "固定版式在 %s 加载期间销毁后不复活 iframe 或标注层",
    async phase => {
      let completeSource!: (src: string) => void;
      const source = new Promise<string>(resolve => {
        completeSource = resolve;
      });
      const renderer = new FixedLayout();
      const loaded = vi.fn();
      renderer.addEventListener("load", loaded);
      document.body.append(renderer);
      renderer.open({
        rendition: { spread: "none" },
        sections: [{ id: "one", size: 10, load: () => source }],
      });
      const navigation = renderer.goTo({ index: 0 });
      let iframe: HTMLIFrameElement | null = null;
      if (phase === "iframe") {
        completeSource("about:blank");
        await vi.waitFor(() => expect(renderer.shadowRoot?.querySelector("iframe")).not.toBeNull());
        iframe = renderer.shadowRoot?.querySelector("iframe") ?? null;
      }
      renderer.destroy();
      completeSource("about:blank");
      iframe?.dispatchEvent(new Event("load"));
      await navigation;
      expect(renderer.shadowRoot?.querySelector("iframe")).toBeNull();
      expect(renderer.getContents()).toEqual([]);
      expect(loaded).not.toHaveBeenCalled();
    }
  );
});
