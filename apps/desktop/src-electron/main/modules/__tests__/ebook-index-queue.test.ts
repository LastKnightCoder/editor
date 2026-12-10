import Database from "better-sqlite3";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mainSchema from "@tau/db-schema/schema/main.sql?raw";
import { simpleEpub } from "./epub-fixtures";

const boundary = vi.hoisted(() => ({
  db: undefined as Database.Database | undefined,
  directory: "",
  connectionId: "initial",
  model: "test-model",
  embed: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("../database", () => ({
  default: {
    getDatabase: () => boundary.db,
    commandConnection: () => ({ connectionId: boundary.connectionId }),
    onDatabaseChange: vi.fn(),
    onDatabaseClosing: vi.fn(),
  },
}));
vi.mock("../utils/index-db-storage", () => ({
  normalizeMainDbBase: (name: string) => name.replace(/\.db$/, ""),
  getIndexDbDir: () => boundary.directory,
  ensureIndexDbDir: () => mkdirSync(boundary.directory, { recursive: true }),
}));
vi.mock("../user-setting", () => ({
  default: {
    getSettingSnapshot: async () => ({
      embedding: { active: { provider: "local", model: boundary.model, dimensions: 2 } },
    }),
  },
}));
vi.mock("../embedding-service", () => ({ default: { embedTexts: boundary.embed } }));

import queue from "../ebook-index-queue";
import indexDB from "../ebook-index-db";
import EbookTable from "../tables/ebook";
import databaseModule from "../database";
import { ipcMain } from "electron";

let dir: string;
let bookId: number;
let oldFile: string;
let newFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ebook-index-race-"));
  boundary.directory = join(dir, "index");
  boundary.connectionId = "initial";
  boundary.model = "test-model";
  boundary.db = new Database(join(dir, "library.db"));
  boundary.db.exec(mainSchema);
  oldFile = join(dir, "old.epub");
  newFile = join(dir, "new.epub");
  writeFileSync(oldFile, simpleEpub("old source text"));
  writeFileSync(newFile, simpleEpub("new source text"));
  bookId = EbookTable.createEbook(boundary.db, {
    isLocal: true,
    fileName: "book.epub",
    filePath: oldFile,
    remoteUrl: "",
  }).id;
  boundary.embed
    .mockReset()
    .mockImplementation(async (_target, texts: string[]) => texts.map(() => [1, 0]));
});
afterEach(() => {
  indexDB.closeAllForMainDB("library.db");
  boundary.db?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("电子书索引异步提交契约", () => {
  it("普通关库重连保留 connectionId 时，新任务不等待旧连接上的未完成向量化", async () => {
    let finish!: (vectors: number[][]) => void;
    boundary.embed.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const previous = queue.ensureIndex({ mainDbName: "library.db", bookId }).catch(error => error);
    await vi.waitFor(() => expect(boundary.embed).toHaveBeenCalledTimes(1));
    boundary.db?.close();
    boundary.db = new Database(join(dir, "library.db"));
    expect((await queue.ensureIndex({ mainDbName: "library.db", bookId })).state).toBe("ready");
    finish([[1, 0]]);
    expect(await previous).toBeInstanceOf(Error);
    expect(indexDB.getIndexStatus("library.db", bookId).state).toBe("ready");
  });
  it("同名同编号书籍在不同存储位置使用独立索引连接", async () => {
    await queue.ensureIndex({ mainDbName: "library.db", bookId });
    const originalDirectory = boundary.directory;
    boundary.directory = join(dir, "another-location");
    EbookTable.updateEbookFile(boundary.db!, { id: bookId, filePath: newFile });
    expect((await queue.ensureIndex({ mainDbName: "library.db", bookId })).state).toBe("ready");
    expect(indexDB.readChapters("library.db", bookId, 0, 0)[0].content).toContain(
      "new source text"
    );
    boundary.directory = originalDirectory;
    expect(indexDB.readChapters("library.db", bookId, 0, 0)[0].content).toContain(
      "old source text"
    );
  });

  it("关库时释放索引连接，并拒绝来源库与参数库不一致的 IPC", async () => {
    await queue.init();
    await queue.ensureIndex({ mainDbName: "library.db", bookId });
    const connection = indexDB.getDatabase("library.db", bookId);
    const closing = vi.mocked(databaseModule.onDatabaseClosing).mock.calls.at(-1)?.[0];
    if (!closing) throw new Error("未注册关库清理");
    closing("library.db");
    expect(connection.open).toBe(false);
    const handler = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([name]) => name === "ebook-index:ensure")?.[1];
    if (!handler) throw new Error("未注册索引入口");
    await expect(
      handler(
        {} as Electron.IpcMainInvokeEvent,
        { mainDbName: "library.db", connectionId: "initial", bookId },
        { toolDatabaseName: "other.db", toolDatabaseConnection: "initial" }
      )
    ).rejects.toThrow("所属资料库不一致");
  });

  it("查询向量生成期间重建成另一模型时不混用两个模型的向量", async () => {
    await queue.ensureIndex({ mainDbName: "library.db", bookId });
    let finish!: (vectors: number[][]) => void;
    boundary.embed.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const query = queue.searchContent({
      mainDbName: "library.db",
      bookId,
      query: "unmatched gibberish",
    });
    await vi.waitFor(() => expect(boundary.embed).toHaveBeenCalledTimes(2));
    boundary.model = "different-model";
    await queue.ensureIndex({ mainDbName: "library.db", bookId, forceRebuild: true });
    finish([[1, 0]]);
    expect(await query).toEqual([]);
  });
  it("晚完成的旧重建不能覆盖已经完成的新文件索引", async () => {
    let finish!: (vectors: number[][]) => void;
    boundary.embed.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const old = queue.ensureIndex({ mainDbName: "library.db", bookId }).catch(error => error);
    await vi.waitFor(() => expect(boundary.embed).toHaveBeenCalledTimes(1));
    EbookTable.updateEbookFile(boundary.db!, { id: bookId, filePath: newFile });
    expect(
      (await queue.ensureIndex({ mainDbName: "library.db", bookId, forceRebuild: true })).state
    ).toBe("ready");
    finish([[1, 0]]);
    expect(await old).toBeInstanceOf(Error);
    expect(indexDB.readChapters("library.db", bookId, 0, 0)[0].content).toContain(
      "new source text"
    );
  });

  it("删除正在向量化的书籍后不重新生成已删除的索引", async () => {
    let finish!: (vectors: number[][]) => void;
    boundary.embed.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const task = queue.ensureIndex({ mainDbName: "library.db", bookId }).catch(error => error);
    await vi.waitFor(() => expect(boundary.embed).toHaveBeenCalledTimes(1));
    EbookTable.removeEbook(boundary.db!, bookId);
    finish([[1, 0]]);
    expect(await task).toBeInstanceOf(Error);
    expect(indexDB.hasDatabase("library.db", bookId)).toBe(false);
  });

  it("搜索 ready 索引前重新核验文件版本并读取替换后的正文", async () => {
    await queue.ensureIndex({ mainDbName: "library.db", bookId });
    EbookTable.updateEbookFile(boundary.db!, { id: bookId, filePath: newFile });
    const hits = await queue.searchContent({
      mainDbName: "library.db",
      bookId,
      query: "new source",
    });
    expect(hits.some(hit => hit.snippet.includes("new source text"))).toBe(true);
    expect(indexDB.readChapters("library.db", bookId, 0, 0)[0].content).not.toContain(
      "old source text"
    );
  });

  it("连接被覆盖后拒绝旧任务落盘", async () => {
    let finish!: (vectors: number[][]) => void;
    boundary.embed.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const task = queue.ensureIndex({ mainDbName: "library.db", bookId }).catch(error => error);
    await vi.waitFor(() => expect(boundary.embed).toHaveBeenCalledTimes(1));
    boundary.connectionId = "replacement";
    finish([[1, 0]]);
    expect(await task).toBeInstanceOf(Error);
    expect(indexDB.getSourceVersion("library.db", bookId)).toBeNull();
  });

  it("远程书已有同版本正文索引时，切换向量模型仍可通过全文检索读取", async () => {
    const db = boundary.db;
    if (!db) throw new Error("数据库未连接");
    const remote = EbookTable.createEbook(db, {
      isLocal: false,
      fileName: "remote.epub",
      filePath: "",
      remoteUrl: "https://example.com/book.epub",
    });
    await queue.ensureIndex({ mainDbName: "library.db", bookId: remote.id, resolvedPath: oldFile });
    boundary.model = "new-model";
    const hits = await queue.searchContent({
      mainDbName: "library.db",
      bookId: remote.id,
      query: "old source",
    });
    expect(hits.some(hit => hit.snippet.includes("old source text"))).toBe(true);
    expect(indexDB.getIndexStatus("library.db", remote.id).state).toBe("ready");
  });
});
