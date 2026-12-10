import { Worker } from "node:worker_threads";
import { join } from "node:path";
import type { ParsedMobiBufferResult } from "@tau/epub-engine/mobi";
import type { TxtParseOptions, TxtSplitResult } from "@tau/epub-engine/txt";

export type EbookParserRequest = { filePath: string } & (
  | { format: "mobi" }
  | { format: "txt"; options?: TxtParseOptions }
);
type ParsedSource =
  | { format: "mobi"; result: ParsedMobiBufferResult }
  | { format: "txt"; result: TxtSplitResult };
export type EbookParserReply = ParsedSource | { error: string };

export class EbookParserClient {
  constructor(private readonly workerPath = join(__dirname, "ebook-parse-worker.js")) {}

  async parseMobi(filePath: string, signal?: AbortSignal): Promise<ParsedMobiBufferResult> {
    const reply = await this.parse({ format: "mobi", filePath }, signal);
    if (reply.format !== "mobi") throw new Error("电子书解析格式不匹配");
    return reply.result;
  }

  async parseTxt(
    filePath: string,
    options?: TxtParseOptions,
    signal?: AbortSignal
  ): Promise<TxtSplitResult> {
    const reply = await this.parse({ format: "txt", filePath, options }, signal);
    if (reply.format !== "txt") throw new Error("电子书解析格式不匹配");
    return reply.result;
  }

  private parse(request: EbookParserRequest, signal?: AbortSignal): Promise<ParsedSource> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.workerPath, {
        workerData: request,
        resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
      });
      let settled = false;
      const finish = (error?: Error, result?: ParsedSource) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        void worker.terminate();
        if (result) resolve(result);
        else reject(error ?? new Error("电子书解析未返回结果"));
      };
      const abort = () => finish(new Error("电子书解析已取消"));
      const timer = setTimeout(() => finish(new Error("电子书解析超时")), 30_000);
      signal?.addEventListener("abort", abort, { once: true });
      worker.once("message", (reply: EbookParserReply) => {
        if ("error" in reply) finish(new Error(reply.error));
        else finish(undefined, reply);
      });
      worker.once("error", error => finish(error));
      worker.once("exit", code => finish(new Error(`电子书解析线程已退出（${code}）`)));
      if (signal?.aborted) abort();
    });
  }
}

export default new EbookParserClient();
