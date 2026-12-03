// @vitest-environment node
import Database from "better-sqlite3";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  current: null as Database.Database | null,
  root: "",
}));
vi.mock("electron");
vi.mock("../../video-note-index-queue");
vi.mock("../../database", () => ({
  default: {
    getCurrentDatabase: () => state.current,
    commandConnection: () => ({ connectionId: "batch-connection" }),
    notifyExternalWrite: vi.fn(),
  },
}));
vi.mock("../../database-notifications", () => ({ broadcastDatabaseChange: vi.fn() }));
vi.mock("../../../services/library-storage/host", async () => {
  const { LibraryExecutionContext } = await import("../../../services/library-storage/context");
  const registry = {
    location: () => ({ name: "batch.db", root: state.root, locationId: "batch-location" }),
  };
  return {
    libraryRegistry: registry,
    libraryExecution: new LibraryExecutionContext(registry as never),
  };
});
vi.mock("../../vibe-learning-index-queue/index.ts", () => ({ default: { addTask: vi.fn() } }));
vi.mock("../handoff-navigation", () => ({ enqueueHandoff: vi.fn() }));

import { batchImportToNotebook } from "../notebook-batch";

let db: Database.Database;
beforeEach(async () => {
  state.root = await fs.mkdtemp(join(tmpdir(), "tau-batch-test-"));
  db = new Database(join(state.root, "batch.db"));
  db.exec(schema);
  state.db = db;
  state.current = db;
});
afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await fs.rm(state.root, { recursive: true, force: true });
});

const request = () => ({
  connectionId: "batch-connection",
  newNotebookTitle: "调研",
  pages: [{ url: "https://example.com/a", title: "A" }],
  openInTau: false,
});
const resources = () => fs.readdir(join(state.root, "resources"));

it("磁盘写入部分内容后失败，也清理失败文件且不创建资源", async () => {
  const writeFile = fs.writeFile.bind(fs);
  vi.spyOn(fs, "writeFile").mockImplementation(async file => {
    await writeFile(file, "partial");
    throw new Error("ENOSPC");
  });
  await expect(batchImportToNotebook(request())).rejects.toThrow("ENOSPC");
  expect(await resources()).toEqual([]);
  expect(db.prepare("SELECT count(*) FROM vibe_learning_resources").pluck().get()).toBe(0);
});

it("数据库事务失败时一起回滚 Notebook 和资源，并清理已写文件", async () => {
  db.exec(
    "CREATE TRIGGER reject_resource BEFORE INSERT ON vibe_learning_resources BEGIN SELECT RAISE(ABORT, 'reject resource'); END;"
  );
  await expect(batchImportToNotebook(request())).rejects.toThrow("reject resource");
  expect(await resources()).toEqual([]);
  expect(db.prepare("SELECT count(*) FROM vibe_learning_project").pluck().get()).toBe(0);
});

it("写文件期间切库时取消提交并清理原库文件", async () => {
  const writeFile = fs.writeFile.bind(fs);
  vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
    await writeFile(...args);
    state.current = null;
  });
  await expect(batchImportToNotebook(request())).rejects.toThrow("资料库已切换");
  expect(await resources()).toEqual([]);
  expect(db.prepare("SELECT count(*) FROM vibe_learning_resources").pluck().get()).toBe(0);
});
