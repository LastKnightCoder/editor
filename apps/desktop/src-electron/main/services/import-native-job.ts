import { Worker } from "node:worker_threads";
import { join } from "node:path";
import type { ImportFile } from "@tau/content-import";
import type {
  NativeImportEvent,
  NativeImportMessage,
  NativeImportReply,
} from "../../../shared/content-import-native";
import type { ImportWorkspace } from "./import-workspace";
import type { OnlineImportRequest } from "../../../shared/content-import-online";

export class NativeImportJob {
  private readonly cancel = new Int32Array(new SharedArrayBuffer(4));
  private readonly started: Promise<void>;
  private worker?: Worker;
  private pending?: { event: NativeImportEvent; sequence?: number };
  private waiting?: {
    resolve: (event: NativeImportEvent | null) => void;
    reject: (error: Error) => void;
  };
  private ended = false;
  private error?: Error;
  private closed = false;
  private closing?: Promise<void>;

  constructor(
    private readonly source: ImportWorkspace,
    importer: string,
    private readonly files: readonly ImportFile[],
    databases: readonly string[] = [],
    private readonly online?: OnlineImportRequest
  ) {
    this.started = this.start(importer, files, new Set(databases)).catch(error =>
      this.fail(error instanceof Error ? error : new Error("来源解析失败"))
    );
  }
  private async start(
    importer: string,
    files: readonly ImportFile[],
    databases: ReadonlySet<string>
  ) {
    const outputDirectory = await this.source.parserDirectory(),
      inputs = [];
    for (const file of files) {
      if (this.closed) return;
      const disk = await (databases.has(file.path)
        ? this.source.parserDatabaseFile(file.path, file.version)
        : this.source.parserFile(file.path, file.version));
      inputs.push({ path: file.path, disk });
    }
    if (this.closed) return;
    const worker = (this.worker = new Worker(join(__dirname, "content-import-worker.js"), {
      workerData: {
        importer,
        inputs,
        outputDirectory,
        cancel: this.cancel.buffer,
        online: this.online,
      },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 },
    }));
    worker.on("message", (message: NativeImportMessage) => {
      if (this.closed) return;
      if (message.kind === "item")
        this.receive({ kind: "item", item: message.item }, message.sequence);
      else if (message.kind === "progress") {
        // Progress is advisory; a queued document always takes precedence.
        if (!this.pending)
          this.receive({ kind: "progress", done: message.done, total: message.total });
      } else if (message.kind === "asset") void this.asset(message);
      else if (message.kind === "locate") void this.locate(message);
      else if (message.kind === "failure") this.fail(new Error(message.message));
      else if (message.kind === "done") {
        this.ended = true;
        this.waiting?.resolve(null);
        this.waiting = undefined;
      } else this.fail(new Error("无效的来源解析消息"));
    });
    worker.once("error", error =>
      this.fail(
        (error as NodeJS.ErrnoException).code === "ERR_WORKER_OUT_OF_MEMORY"
          ? new Error("来源解析超过内存预算，请分批导出后重试")
          : error
      )
    );
    worker.once("exit", code => {
      if (!this.closed && (!this.ended || code !== 0))
        this.fail(new Error("来源解析线程未正常完成"));
    });
  }
  private send(reply: NativeImportReply) {
    if (!this.closed) this.worker?.postMessage(reply);
  }
  private receive(event: NativeImportEvent, sequence?: number) {
    if (this.waiting) {
      const waiting = this.waiting;
      this.waiting = undefined;
      waiting.resolve(event);
      if (sequence !== undefined) this.send({ kind: "ack", sequence });
    } else if (!this.pending || this.pending.event.kind === "progress")
      this.pending = { event, sequence };
    else if (event.kind === "item") this.fail(new Error("来源解析器未等待上一项确认"));
  }
  private async asset(message: Extract<NativeImportMessage, { kind: "asset" }>) {
    try {
      const resource = await this.source.registerParserAsset(message.path, message.fileName);
      this.send({ kind: "asset", sequence: message.sequence, resource });
    } catch (error) {
      this.send({
        kind: "asset",
        sequence: message.sequence,
        error: error instanceof Error ? error.message : "生成附件登记失败",
      });
    }
  }
  private async locate(message: Extract<NativeImportMessage, { kind: "locate" }>) {
    try {
      const resource = await this.source.locateParserResource(
        message.paths,
        message.suffixes,
        this.files.map(file => file.path)
      );
      this.send({ kind: "locate", sequence: message.sequence, resource });
    } catch (error) {
      this.send({
        kind: "locate",
        sequence: message.sequence,
        error: error instanceof Error ? error.message : "来源附件定位失败",
      });
    }
  }
  private fail(error: Error) {
    if (this.closed || this.error) return;
    this.error = error;
    this.pending = undefined;
    this.waiting?.reject(error);
    this.waiting = undefined;
  }
  async next(): Promise<NativeImportEvent | null> {
    if (this.closed) throw new Error("来源解析已关闭");
    if (this.error) throw this.error;
    if (this.pending) {
      const { event, sequence } = this.pending;
      this.pending = undefined;
      if (sequence !== undefined) this.send({ kind: "ack", sequence });
      return event;
    }
    if (this.ended) return null;
    if (this.waiting) throw new Error("来源解析不允许并行拉取");
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
    });
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    Atomics.store(this.cancel, 0, 1);
    this.pending = undefined;
    this.waiting?.reject(new Error("来源解析已关闭"));
    this.waiting = undefined;
    this.closing = (async () => {
      await this.started;
      await this.worker?.terminate();
    })();
    return this.closing;
  }
}
