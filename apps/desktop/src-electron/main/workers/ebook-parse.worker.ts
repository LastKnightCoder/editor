import { parentPort, workerData } from "node:worker_threads";
import { readFile, stat } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { parseMobiBuffer } from "@tau/epub-engine/mobi";
import { splitTxtBytes } from "@tau/epub-engine/txt";
import type { EbookParserReply, EbookParserRequest } from "../modules/ebook-parser-client";

const request = workerData as EbookParserRequest;
const port = parentPort;
if (!port) throw new Error("电子书解析必须在工作线程内运行");
void (async () => {
  const limit = (request.format === "txt" ? 128 : 256) * 1024 * 1024;
  if ((await stat(request.filePath)).size > limit) throw new Error("电子书文件超过体积上限");
  const bytes = await readFile(request.filePath);
  if (bytes.byteLength > limit) throw new Error("电子书文件超过体积上限");
  if (request.format === "txt") {
    const result = splitTxtBytes(bytes, request.options);
    if (result.regexError) throw new Error(result.regexError);
    port.postMessage({ format: "txt", result } satisfies EbookParserReply);
  } else {
    const result = await parseMobiBuffer(
      bytes,
      data => new Uint8Array(inflateSync(data, { maxOutputLength: 16 * 1024 * 1024 }))
    );
    port.postMessage({ format: "mobi", result } satisfies EbookParserReply);
  }
})().catch((error: unknown) => {
  port.postMessage({
    error: error instanceof Error ? error.message : String(error),
  } satisfies EbookParserReply);
});
