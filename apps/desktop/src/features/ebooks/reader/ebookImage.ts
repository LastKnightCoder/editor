import { EPUB_ARCHIVE_LIMITS } from "@tau/epub-engine/archive-limits";
import {
  assertMaterialActionActive,
  captureMaterialActionScope,
} from "@/services/material-action-scope";

export function createEbookImageAction(
  databaseName: string,
  signal: AbortSignal,
  isReaderCurrent: () => boolean
) {
  const scope = captureMaterialActionScope({ databaseName, signal });
  const assertActive = () => {
    assertMaterialActionActive(scope);
    if (!isReaderCurrent()) throw new Error("电子书阅读器已切换");
  };
  assertActive();
  return {
    scope,
    signal,
    assertActive,
    read: async (src: string) => {
      assertActive();
      const blob = await readEbookImage(src, signal);
      assertActive();
      return blob;
    },
  };
}

export async function readEbookImage(
  src: string,
  signal: AbortSignal,
  maxBytes = EPUB_ARCHIVE_LIMITS.maxEntryBytes
): Promise<Blob> {
  const url = new URL(src);
  if (!["blob:", "data:", "http:", "https:"].includes(url.protocol))
    throw new Error("不支持的电子书插图地址");
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 15_000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(src, { signal: controller.signal });
    const type = response.headers.get("content-type")?.split(";")[0].trim() ?? "";
    if (!response.ok || !/^image\//i.test(type)) throw new Error("无法读取电子书插图");
    if (Number(response.headers.get("content-length")) > maxBytes)
      throw new Error("电子书插图大小超过限制");
    if (!response.body) throw new Error("电子书插图内容为空");
    reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      controller.signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("电子书插图大小超过限制");
      chunks.push(new Uint8Array(value));
    }
    return new Blob(chunks, { type });
  } finally {
    controller.abort();
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
    signal.removeEventListener("abort", abort);
    window.clearTimeout(timer);
  }
}
