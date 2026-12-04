// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disposePdfExtractWorker, extractPdfInWorker } from "../pdf-extract-client";
import type {
  ExtractPdfResult,
  PdfExtractProgress,
  PdfExtractWorkerRequest,
} from "../pdf-extract-protocol";

const { createWorker } = vi.hoisted(() => ({ createWorker: vi.fn() }));
vi.mock("node:worker_threads", () => ({
  Worker: vi.fn(function () {
    return createWorker();
  }),
}));

class FakeWorker extends EventEmitter {
  requests: PdfExtractWorkerRequest[] = [];
  terminated = false;

  postMessage(request: PdfExtractWorkerRequest) {
    this.requests.push(request);
  }

  async terminate() {
    this.terminated = true;
    return 1;
  }

  reply(
    index: number,
    message:
      | { kind: "result"; result: ExtractPdfResult }
      | { kind: "progress"; progress: PdfExtractProgress }
  ) {
    const request = this.requests[index];
    if (!request) throw new Error("没有对应的抽取请求");
    this.emit("message", { ...message, id: request.id });
  }
}

const result = (pageCount: number): ExtractPdfResult => ({ pageCount, pages: [], outline: [] });
const workers: FakeWorker[] = [];
const workerAt = (index: number) => {
  const worker = workers[index];
  if (!worker) throw new Error("抽取线程尚未创建");
  return worker;
};

beforeEach(() => {
  vi.useFakeTimers();
  workers.length = 0;
  createWorker.mockImplementation(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
});

afterEach(async () => {
  await disposePdfExtractWorker();
  vi.useRealTimers();
  createWorker.mockReset();
});

describe("PDF 抽取线程请求隔离", () => {
  it.each(["exit", "error"] as const)("空闲回收的旧线程迟到 %s 不影响新请求与回收", async event => {
    const first = extractPdfInWorker("/first.pdf");
    const old = workerAt(0);
    old.reply(0, { kind: "result", result: result(1) });
    await first;
    await vi.runOnlyPendingTimersAsync();
    expect(old.terminated).toBe(true);

    const next = extractPdfInWorker("/next.pdf");
    const settled = expect(next).resolves.toEqual(result(2));
    const current = workerAt(1);
    // terminate() 发起后，exit/error 可以晚于下一份 PDF 的请求到达。
    const lateEvent = () => old.emit(event, event === "exit" ? 1 : new Error("旧线程错误"));
    lateEvent();
    current.reply(0, { kind: "result", result: result(2) });
    await settled;

    lateEvent();
    await vi.runOnlyPendingTimersAsync();
    expect(current.terminated).toBe(true);
  });

  it.each(["exit", "error"] as const)(
    "线程 %s 拒绝全部请求，重建后不受旧线程事件影响",
    async event => {
      const first = extractPdfInWorker("/first.pdf");
      const second = extractPdfInWorker("/second.pdf");
      const settled = Promise.allSettled([first, second]);
      const old = workerAt(0);
      old.emit(event, event === "exit" ? 1 : new Error("线程崩溃"));
      expect((await settled).map(entry => entry.status)).toEqual(["rejected", "rejected"]);

      const next = extractPdfInWorker("/retry.pdf");
      const resolved = expect(next).resolves.toEqual(result(3));
      old.emit("exit", 1);
      old.emit("error", new Error("旧线程错误"));
      old.reply(0, { kind: "result", result: result(1) });
      workerAt(1).reply(0, { kind: "result", result: result(3) });
      await resolved;
    }
  );

  it("并发请求的进度与结果始终回到各自的调用方", async () => {
    const firstProgress: PdfExtractProgress[] = [];
    const secondProgress: PdfExtractProgress[] = [];
    const first = extractPdfInWorker("/first.pdf", progress => firstProgress.push(progress));
    const second = extractPdfInWorker("/second.pdf", progress => secondProgress.push(progress));
    const worker = workerAt(0);
    const firstUpdate: PdfExtractProgress = {
      currentStage: "extracting",
      progressCurrent: 1,
      progressTotal: 2,
    };
    const secondUpdate: PdfExtractProgress = {
      currentStage: "extracting",
      progressCurrent: 3,
      progressTotal: 4,
    };
    worker.reply(1, { kind: "progress", progress: secondUpdate });
    worker.reply(0, { kind: "progress", progress: firstUpdate });
    worker.reply(1, { kind: "result", result: result(4) });
    worker.reply(0, { kind: "result", result: result(2) });

    expect(await Promise.all([first, second])).toEqual([result(2), result(4)]);
    expect(firstProgress).toEqual([firstUpdate]);
    expect(secondProgress).toEqual([secondUpdate]);
  });
});
