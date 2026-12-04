import { describe, expect, it, vi } from "vitest";
import { ipcMain } from "electron";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PdfIndexStatus } from "@/types";
import type { ExtractPdfResult } from "../pdf-extract-protocol";
import { shouldReusePdfIndex } from "../pdf-index-reuse";

vi.mock("electron", () => ({
  ipcMain: {
    handle: vi.fn(),
  },
  app: {
    getPath: vi.fn(() => "/tmp"),
  },
}));

const mockFns = vi.hoisted(() => ({
  onDatabaseChange: vi.fn(),
  getCurrentDatabaseName: vi.fn(() => "alpha.db"),
  closeAllForMainDB: vi.fn(),
  getIndexStatus: vi.fn(),
  setIndexState: vi.fn(),
  persistIndex: vi.fn(),
  extract: vi.fn(),
}));

vi.mock("../database", () => ({
  default: {
    onDatabaseChange: mockFns.onDatabaseChange,
    getCurrentDatabaseName: mockFns.getCurrentDatabaseName,
    getDatabase: vi.fn(),
  },
}));

vi.mock("../user-setting", () => ({
  default: {
    getSettingSnapshot: vi.fn(),
  },
}));

vi.mock("../local-inference", () => ({
  default: {
    embedTexts: vi.fn(),
    embeddingHealth: vi.fn(),
  },
}));

vi.mock("../pdf-index-db", () => ({
  default: {
    closeAllForMainDB: mockFns.closeAllForMainDB,
    getIndexStatus: mockFns.getIndexStatus,
    setIndexState: mockFns.setIndexState,
    persistIndex: mockFns.persistIndex,
    getEmbeddingFingerprint: () => null,
  },
}));

vi.mock("../pdf-extract-client", () => ({ extractPdfInWorker: mockFns.extract }));

vi.mock("./../search-core/pipeline", () => ({
  runSearchPipeline: vi.fn(),
}));

vi.mock("./../search-core/pdf-search-adapter", () => ({
  createPdfSearchAdapter: vi.fn(),
}));

vi.mock("../tables/pdf", () => ({
  default: {
    getPdfById: vi.fn(),
  },
}));

import pdfIndexQueue from "../pdf-index-queue";

describe("shouldReusePdfIndex", () => {
  it("解锁发生在无密码抽取完成前时，等待旧任务退出后恢复索引", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tau-pdf-index-"));
    try {
      const file = path.join(dir, "encrypted.pdf");
      await writeFile(file, "fixture");
      let status: PdfIndexStatus = { pdfId: 17, state: "pending", pageCount: 0, updatedAt: null };
      let indexedPages: Array<{ content: string }> = [];
      mockFns.getIndexStatus.mockImplementation(() => status);
      mockFns.setIndexState.mockImplementation((_db, _id, state, values) => {
        status = { ...status, ...values, state };
        return status;
      });
      mockFns.persistIndex.mockImplementation((_db, _id, values) => {
        indexedPages = values.pages;
        status = { ...status, state: "ready", pageCount: values.pageCount };
        return status;
      });
      let rejectLocked: (error: Error) => void = () => {
        throw new Error("旧抽取尚未开始");
      };
      mockFns.extract.mockImplementation((_path, _progress, password) => {
        if (password !== " session password ")
          return new Promise<ExtractPdfResult>((_resolve, reject) => {
            rejectLocked = reject;
          });
        return Promise.resolve({
          pageCount: 1,
          pages: [{ pageNumber: 1, content: "restored index content", charCount: 22 }],
          outline: [],
        });
      });
      const params = {
        pdfId: 17,
        resolvedPath: file,
        fileName: "encrypted.pdf",
        mainDbName: "unlock.db",
      };
      const first = pdfIndexQueue.ensureIndex(params);
      await vi.waitFor(() => expect(status.state).toBe("building"));
      const unlocked = pdfIndexQueue.ensureIndex({ ...params, password: " session password " });
      rejectLocked(new Error("password required"));
      expect((await first).state).toBe("failed");
      expect((await unlocked).state).toBe("ready");
      expect(indexedPages.map(page => page.content)).toEqual(["restored index content"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("文件版本变化时，新请求等待旧任务结束后重新抽取当前文件", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "tau-pdf-version-"));
    try {
      const file = path.join(dir, "document.pdf");
      await writeFile(file, "first file");
      let status: PdfIndexStatus = { pdfId: 18, state: "pending", pageCount: 0, updatedAt: null };
      let indexedPages: Array<{ content: string }> = [];
      mockFns.getIndexStatus.mockImplementation(() => status);
      mockFns.setIndexState.mockImplementation((_db, _id, state, values) => {
        status = { ...status, ...values, state };
        return status;
      });
      mockFns.persistIndex.mockImplementation((_db, _id, values) => {
        indexedPages = values.pages;
        status = {
          ...status,
          state: "ready",
          pageCount: values.pageCount,
          fingerprint: values.fingerprint,
        };
        return status;
      });
      let finishFirst: (result: ExtractPdfResult) => void = () => {
        throw new Error("旧任务尚未开始");
      };
      const extracted = (content: string): ExtractPdfResult => ({
        pageCount: 1,
        pages: [{ pageNumber: 1, content, charCount: content.length }],
        outline: [],
      });
      mockFns.extract.mockReset();
      mockFns.extract.mockImplementationOnce(
        () =>
          new Promise<ExtractPdfResult>(resolve => {
            finishFirst = resolve;
          })
      );
      mockFns.extract.mockResolvedValue(extracted("replacement content"));
      const params = {
        pdfId: 18,
        resolvedPath: file,
        fileName: "document.pdf",
        mainDbName: "version.db",
        sourceVersion: 1,
      };
      const first = pdfIndexQueue.ensureIndex(params);
      await vi.waitFor(() => expect(status.state).toBe("building"));
      await writeFile(file, "replacement content");
      const replacement = pdfIndexQueue.ensureIndex({ ...params, sourceVersion: 2 });
      finishFirst(extracted("first file"));
      await Promise.all([first, replacement]);
      expect(indexedPages.map(page => page.content)).toEqual(["replacement content"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("数据库切换时关闭上一个主库的 PDF sidecar 连接", async () => {
    vi.mocked(ipcMain.handle).mockClear();
    mockFns.onDatabaseChange.mockClear();
    mockFns.closeAllForMainDB.mockClear();
    mockFns.getCurrentDatabaseName.mockReturnValue("alpha.db");

    await pdfIndexQueue.init();

    const registeredChannels = vi.mocked(ipcMain.handle).mock.calls.map(call => call[0]);
    expect(registeredChannels).not.toContain("pdf-index:section-summary");
    expect(registeredChannels).not.toContain("pdf-index:section-search");

    const changeHandler = mockFns.onDatabaseChange.mock.calls.at(-1)?.[0] as
      | ((dbName: string) => void)
      | undefined;
    expect(changeHandler).toBeTypeOf("function");

    changeHandler?.("beta.db");

    expect(mockFns.closeAllForMainDB).toHaveBeenCalledWith("alpha.db");
  });

  it("文件与 embedding 指纹都一致时复用索引", () => {
    expect(
      shouldReusePdfIndex({
        currentState: "ready",
        currentFingerprint: "pdf-fingerprint",
        nextFingerprint: "pdf-fingerprint",
        currentEmbeddingFingerprint: "embed-a",
        nextEmbeddingFingerprint: "embed-a",
      })
    ).toBe(true);
  });

  it("embedding 指纹变化时不复用索引", () => {
    expect(
      shouldReusePdfIndex({
        currentState: "ready",
        currentFingerprint: "pdf-fingerprint",
        nextFingerprint: "pdf-fingerprint",
        currentEmbeddingFingerprint: "embed-a",
        nextEmbeddingFingerprint: "embed-b",
      })
    ).toBe(false);
  });

  it("从向量索引切回纯 FTS 时不复用索引", () => {
    expect(
      shouldReusePdfIndex({
        currentState: "ready",
        currentFingerprint: "pdf-fingerprint",
        nextFingerprint: "pdf-fingerprint",
        currentEmbeddingFingerprint: "embed-a",
        nextEmbeddingFingerprint: null,
      })
    ).toBe(false);
  });
});
