import type { TxtParseOptions, TxtSplitResult } from "@tau/epub-engine/txt";

export async function splitTxtInWorker(
  text: string,
  options: TxtParseOptions,
  encoding: string,
  signal: AbortSignal
): Promise<TxtSplitResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./txtSplitPreview.worker.ts", import.meta.url), {
      type: "module",
    });
    let settled = false;
    const finish = (error?: Error, result?: TxtSplitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      worker.terminate();
      if (result) resolve(result);
      else reject(error ?? new Error("TXT 分章未返回结果"));
    };
    const abort = () => finish(new Error("TXT 预览已取消"));
    const timer = setTimeout(() => finish(new Error("TXT 分章超时，请简化规则")), 10_000);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = (event: MessageEvent<{ result?: TxtSplitResult; error?: string }>) => {
      finish(event.data.error ? new Error(event.data.error) : undefined, event.data.result);
    };
    worker.onerror = () => finish(new Error("TXT 预览线程执行失败"));
    if (signal.aborted) abort();
    else {
      try {
        worker.postMessage({ text, options, encoding });
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    }
  });
}
