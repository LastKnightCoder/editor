/**
 * 主进程 PDF 抽取工作线程客户端：
 * - 按需拉起 `pdf-extract-worker.js`，连续建索引复用同一 WASM 实例；
 * - 全部请求完成后空闲 30 秒自动销毁线程，释放 PDFium 内存；
 * - 线程异常退出时拒绝所有挂起请求并重置实例。
 */

import path from "node:path";
import { Worker } from "node:worker_threads";
import type {
  ExtractPdfResult,
  PdfExtractProgress,
  PdfExtractWorkerMessage,
  PdfExtractWorkerRequest,
} from "./pdf-extract-protocol";

const IDLE_TERMINATE_MS = 30_000;

interface PendingRequest {
  resolve: (result: ExtractPdfResult) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: PdfExtractProgress) => void;
}

class PdfExtractClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private idleTimer: NodeJS.Timeout | null = null;

  private clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleTerminate() {
    this.clearIdleTimer();
    if (this.pending.size > 0 || !this.worker) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0 && this.worker) {
        const closing = this.worker;
        this.worker = null;
        void closing.terminate();
      }
    }, IDLE_TERMINATE_MS);
    this.idleTimer.unref?.();
  }

  private rejectAll(error: Error) {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const workerPath = path.join(__dirname, "pdf-extract-worker.js");
    const worker = new Worker(workerPath);
    worker.on("message", (msg: PdfExtractWorkerMessage) => {
      if (this.worker !== worker) return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      if (msg.kind === "progress") {
        entry.onProgress?.(msg.progress);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.kind === "result") {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.message));
      }
      this.scheduleIdleTerminate();
    });
    worker.on("error", error => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.clearIdleTimer();
      this.rejectAll(error instanceof Error ? error : new Error(String(error)));
    });
    worker.on("exit", code => {
      if (this.worker !== worker) return;
      this.worker = null;
      this.clearIdleTimer();
      if (this.pending.size > 0) {
        this.rejectAll(new Error(`PDF 抽取工作线程异常退出（code=${code}）`));
      }
    });
    this.worker = worker;
    return worker;
  }

  extract(
    resolvedPath: string,
    onProgress?: (progress: PdfExtractProgress) => void,
    password?: string
  ): Promise<ExtractPdfResult> {
    this.clearIdleTimer();
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<ExtractPdfResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      const request: PdfExtractWorkerRequest = { id, resolvedPath, password };
      worker.postMessage(request);
    });
  }

  async dispose(): Promise<void> {
    this.clearIdleTimer();
    const closing = this.worker;
    this.worker = null;
    this.rejectAll(new Error("PDF 抽取工作线程已关闭"));
    if (closing) {
      await closing.terminate();
    }
  }
}

const pdfExtractClient = new PdfExtractClient();

export function extractPdfInWorker(
  resolvedPath: string,
  onProgress?: (progress: PdfExtractProgress) => void,
  password?: string
): Promise<ExtractPdfResult> {
  return pdfExtractClient.extract(resolvedPath, onProgress, password);
}

export function disposePdfExtractWorker(): Promise<void> {
  return pdfExtractClient.dispose();
}
