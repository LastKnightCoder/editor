import { afterEach, expect, it, vi } from "vitest";
import { extractClipSource, extractQuickMarkdown, uploadClipImages } from "../clip-dom";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("局部段落、图片与直属文本均保留内容和根节点语义", () => {
  document.body.innerHTML =
    '<article><h1>Title</h1><p>First <strong>important</strong> paragraph.</p><img src="https://images.test/a.png"></article>';
  const paragraph = document.querySelector("p");
  if (!paragraph) throw new Error("missing selected paragraph");
  expect(extractClipSource(document, paragraph).html).toContain("<p>");
  expect(extractQuickMarkdown(document, paragraph)).toContain("First **important** paragraph.");
  const image = extractClipSource(document, document.querySelector("img"));
  expect(image.imageUrls).toEqual(["https://images.test/a.png"]);
  expect(image.html).toContain('<img src="https://images.test/a.png">');
});

it("表单与事件属性不进入剪藏正文，非网页链接移除激活地址", () => {
  document.body.innerHTML =
    '<article onclick="alert(1)"><p>正文</p><form><input value="private"></form><a href="javascript:alert(1)">link</a></article>';
  const source = extractClipSource(document);
  const container = document.createElement("div");
  container.innerHTML = source.html;
  expect(container.querySelector("form,input,[onclick]")).toBeNull();
  expect(container.querySelector("a")?.hasAttribute("href")).toBe(false);
  expect(container.textContent).toContain("正文");
});

it("图片请求超时降级原链，取消时停止继续取图", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) =>
          options.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          )
        )
    )
  );
  vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const upload = vi.fn();
  const pending = uploadClipImages(["https://images.test/a.png"], upload);
  await vi.advanceTimersByTimeAsync(30_001);
  expect(await pending).toEqual({});
  expect(upload).not.toHaveBeenCalled();
  const controller = new AbortController();
  controller.abort();
  vi.mocked(fetch).mockClear();
  expect(
    await uploadClipImages(["https://images.test/b.png"], upload, undefined, controller.signal)
  ).toEqual({});
  expect(fetch).not.toHaveBeenCalled();
});
