// @vitest-environment node
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import type { Pdf, PdfImportResult } from "@/types";

const host = vi.hoisted(() => ({
  root: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  messages: [[], []] as { channel: string; databaseName: string }[][],
}));
vi.mock("../../utils/PathUtil", () => ({
  default: { getAppDir: () => host.root, getHomeDir: () => host.root },
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => host.root,
    getVersion: () => "test",
    getAppPath: () => host.root,
    isPackaged: false,
    on: vi.fn(),
    whenReady: async () => undefined,
  },
  BrowserWindow: {
    getAllWindows: () =>
      host.messages.map(messages => ({
        isDestroyed: () => false,
        webContents: {
          send: (channel: string, payload: { databaseName: string }) =>
            messages.push({ channel, databaseName: payload.databaseName }),
        },
      })),
    getFocusedWindow: () => null,
    fromWebContents: (sender: { id: number }) => ({ id: sender.id }),
  },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      host.handlers.set(name, handler),
    on: vi.fn(),
  },
  protocol: {},
  shell: {},
  nativeTheme: {},
  session: {},
}));

let database: (typeof import("../database"))["default"];
let a: Database.Database;
let b: Database.Database;
const input = {
  tags: ["课程"],
  isLocal: true,
  category: "",
  fileName: "paper.pdf",
  filePath: "/tmp/paper.pdf",
  remoteUrl: "",
  contentHash: "same-content",
};
const invoke = async (channel: string, ...args: unknown[]) => {
  const handler = host.handlers.get(channel);
  if (!handler) throw new Error(`未注册 ${channel}`);
  return await handler({ sender: { id: 1 } }, ...args, {
    toolDatabaseName: "A.db",
    toolDatabaseConnection: database.commandConnection("A.db").connectionId,
  });
};

beforeAll(async () => {
  host.root = mkdtempSync(join(tmpdir(), "pdf-database-"));
  database = (await import("../database")).default;
  await database.init();
}, 60_000);
beforeEach(async () => {
  a = new Database(join(host.root, "A.db"));
  b = new Database(join(host.root, "B.db"));
  a.exec(schema);
  b.exec(schema);
  const { libraryRegistry } = await import("../../services/library-storage/host");
  await libraryRegistry.registerLegacy(["A.db", "B.db"]);
  database.databases.set("A.db", a);
  database.databases.set("B.db", b);
  database.windowToDatabase.set(1, "B.db");
  host.messages = [[], []];
});
afterEach(() => {
  a.close();
  b.close();
  database.databases.clear();
  database.windowToDatabase.clear();
  for (const name of ["A.db", "B.db"]) rmSync(join(host.root, name), { force: true });
});
afterAll(() => rmSync(host.root, { recursive: true, force: true }));

it("并发导入的最终裁决在绑定库内合并为一份 PDF，另一个库保持为空", async () => {
  const results = (await Promise.all([
    invoke("pdf:import", input),
    invoke("pdf:import", { ...input, tags: ["论文"], filePath: "/tmp/copy.pdf" }),
  ])) as PdfImportResult[];
  expect(results.map(result => result.created)).toEqual([true, false]);
  expect(results[1].pdf).toMatchObject({
    id: results[0].pdf.id,
    tags: ["课程", "论文"],
    updateTime: results[0].pdf.updateTime,
  });
  expect(a.prepare("SELECT id FROM pdfs").all()).toEqual([{ id: results[0].pdf.id }]);
  expect(b.prepare("SELECT id FROM pdfs").all()).toEqual([]);
});

it("自动打开、补页数和读到末页均通知全部窗口，保持文件版本不变", async () => {
  const pdf = (await invoke("create-pdf", input)) as Pdf;
  for (const [channel, args] of [
    ["pdf:record-open", [pdf.id]],
    ["pdf:save-thumbnail", [pdf.id, Uint8Array.of(1), 2]],
    ["pdf:record-page", [pdf.id, 2]],
  ] as const) {
    host.messages = [[], []];
    await invoke(channel, ...args);
    for (const messages of host.messages)
      expect(messages).toEqual([{ channel: "pdf:changed", databaseName: "A.db" }]);
  }
  expect(
    a
      .prepare("SELECT reading_status, page_count, last_page, update_time FROM pdfs WHERE id=?")
      .get(pdf.id)
  ).toEqual({ reading_status: "done", page_count: 2, last_page: 2, update_time: pdf.updateTime });
});
