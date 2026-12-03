import { PDF_UPLOAD_MAX_BYTES } from "@tau/shared/browser-companion";

const RESPONSE_TIMEOUT_MS = 25_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const tooLarge = () => new Error("PDF 文件超过 40 MB，建议改用「直接以链接打开」");

/** 按实际接收字节限流，响应体与 Base64 都只保留在后台，popup 关闭不影响交接。 */
export async function downloadPdfBase64(url: string): Promise<string> {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("PDF 链接必须是 http(s) 地址");
  const controller = new AbortController();
  let timedOut = false;
  const timeout = () => {
    timedOut = true;
    controller.abort();
  };
  let timer = setTimeout(timeout, RESPONSE_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(url, { credentials: "include", signal: controller.signal });
    clearTimeout(timer);
    timer = setTimeout(timeout, DOWNLOAD_TIMEOUT_MS);
    if (!response.ok) throw new Error(`下载 PDF 失败（HTTP ${response.status}）`);
    if (Number(response.headers.get("content-length")) > PDF_UPLOAD_MAX_BYTES) {
      await response.body?.cancel();
      throw tooLarge();
    }
    if (!response.body) throw new Error("下载到的 PDF 内容为空");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    let header = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > PDF_UPLOAD_MAX_BYTES) throw tooLarge();
      if (header.length < 1024)
        header += String.fromCharCode(...value.subarray(0, 1024 - header.length));
      if (header.length >= 1024 && !header.includes("%PDF-"))
        throw new Error("下载到的内容不是有效的 PDF 文件（可能需要登录或网站拦截）");
      chunks.push(value);
    }
    if (!length) throw new Error("下载到的 PDF 内容为空");
    if (!header.includes("%PDF-"))
      throw new Error("下载到的内容不是有效的 PDF 文件（可能需要登录或网站拦截）");
    // 每段长度是 3 的倍数，拼接编码后不产生段内 padding。
    const encoded: string[] = [];
    let remainder = new Uint8Array(0);
    for (const chunk of chunks) {
      const bytes = new Uint8Array(remainder.length + chunk.length);
      bytes.set(remainder);
      bytes.set(chunk, remainder.length);
      const end = bytes.length - (bytes.length % 3);
      for (let offset = 0; offset < end; offset += 0x6000) {
        encoded.push(
          btoa(String.fromCharCode(...bytes.subarray(offset, Math.min(end, offset + 0x6000))))
        );
      }
      remainder = bytes.slice(end);
    }
    if (remainder.length) encoded.push(btoa(String.fromCharCode(...remainder)));
    return encoded.join("");
  } catch (error) {
    controller.abort();
    if (timedOut) throw new Error("下载 PDF 超时，请重试或改用「直接以链接打开」");
    throw error;
  } finally {
    clearTimeout(timer);
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
  }
}
