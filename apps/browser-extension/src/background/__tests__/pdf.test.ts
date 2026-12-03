import { afterEach, expect, it, vi } from "vitest";
import { PDF_UPLOAD_MAX_BYTES } from "@tau/shared/browser-companion";
import { downloadPdfBase64 } from "../pdf";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("分块边界不改变 PDF 字节，并使用浏览器登录态下载", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.7\n\u0000bytes\u00ff");
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    })
  );
  const fetcher = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetcher);
  const result = await downloadPdfBase64("https://paper.example/pdf");
  expect([...Uint8Array.from(atob(result), value => value.charCodeAt(0))]).toEqual([...bytes]);
  expect(fetcher).toHaveBeenCalledWith(
    "https://paper.example/pdf",
    expect.objectContaining({ credentials: "include" })
  );
});

it("没有可信长度头时按实际接收预算拒绝并取消剩余响应", async () => {
  const cancelled = vi.fn();
  const chunk = new Uint8Array(PDF_UPLOAD_MAX_BYTES);
  chunk.set(new TextEncoder().encode("%PDF-1.7"));
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(Uint8Array.of(0));
      },
      cancel: cancelled,
    }),
    { headers: { "content-length": "1" } }
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response)
  );
  await expect(downloadPdfBase64("https://paper.example/pdf")).rejects.toThrow("超过");
  expect(cancelled).toHaveBeenCalled();
});

it("登录 HTML 在传给 Tau 前被拒绝，剩余响应被取消", async () => {
  const cancelled = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<html>" + "x".repeat(1024)));
      },
      cancel: cancelled,
    })
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response)
  );
  await expect(downloadPdfBase64("https://paper.example/login")).rejects.toThrow("不是有效的 PDF");
  expect(cancelled).toHaveBeenCalled();
});

it("服务器不返回响应时会取消请求并给出可重试错误", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal = init.signal as AbortSignal;
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true }
          );
        })
    )
  );
  const result = expect(downloadPdfBase64("https://paper.example/pdf")).rejects.toThrow("超时");
  await vi.runAllTimersAsync();
  await result;
  expect(signal?.aborted).toBe(true);
});

it("响应头返回后正文停滞也受下载截止时间约束", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (_url: string, init: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("%PDF-1.7"));
              init.signal?.addEventListener(
                "abort",
                () => controller.error(new DOMException("aborted", "AbortError")),
                { once: true }
              );
            },
          })
        )
    )
  );
  const result = expect(downloadPdfBase64("https://paper.example/pdf")).rejects.toThrow("超时");
  await vi.runAllTimersAsync();
  await result;
});
