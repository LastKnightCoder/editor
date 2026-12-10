// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import type { Pdf } from "@/types";
import type { DatabaseConnectReason } from "../database";

const fixture = vi.hoisted(() => ({
  connected: undefined as ((name: string, reason: DatabaseConnectReason) => void) | undefined,
  locations: new Map<string, LibraryLocation>(),
  rows: new Map<string, Pdf[]>(),
  indexed: [] as Array<{ database: string; pdfId: number; content: string }>,
}));

vi.mock("../database", () => ({
  default: {
    onDatabaseConnected: (callback: typeof fixture.connected) => {
      fixture.connected = callback;
    },
    getDatabase: (name: string) => ({ name }),
    getCurrentDatabaseName: () => "other.db",
  },
}));
vi.mock("../../services/library-storage/host", () => ({
  libraryRegistry: {
    location: (name: string) => {
      const location = fixture.locations.get(name);
      if (!location) throw new Error(`未登记测试资料库 ${name}`);
      return location;
    },
  },
}));
vi.mock("../tables/pdf", () => ({
  default: { getPdfList: (db: { name: string }) => fixture.rows.get(db.name) ?? [] },
}));
vi.mock("../pdf-index-queue", () => ({
  default: {
    ensureIndex: async (input: { mainDbName: string; pdfId: number; resolvedPath: string }) => {
      fixture.indexed.push({
        database: input.mainDbName,
        pdfId: input.pdfId,
        content: await readFile(input.resolvedPath, "utf8"),
      });
      return { state: "ready" };
    },
  },
}));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pdf-reconcile-"));
  fixture.locations.clear();
  fixture.rows.clear();
  fixture.indexed = [];
  vi.useFakeTimers();
  vi.resetModules();
  await (await import("../pdf-index-orchestrator")).default.init();
});
afterEach(async () => {
  vi.clearAllTimers();
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

const pdf = (id: number, filePath: string): Pdf => ({
  id,
  filePath,
  fileName: `${id}.pdf`,
  isLocal: true,
  remoteUrl: "",
  tags: [],
  category: "",
  createTime: 1,
  updateTime: 1,
});

async function library(name: string, rows: Pdf[], historicalRoots: string[] = []) {
  const directory = join(root, name);
  await mkdir(join(directory, "resources"), { recursive: true });
  fixture.locations.set(name, {
    id: name,
    name,
    root: directory,
    locationId: "fixture",
    layout: "directory",
    historicalRoots,
    modelDirectories: {},
  });
  fixture.rows.set(name, rows);
  return directory;
}

function reconcile(name: string) {
  if (!fixture.connected) throw new Error("未订阅资料库连接事件");
  fixture.connected(name, "sync_download_reconnect");
}

// 反馈日志中全部托管 PDF 都被误判丢失：fs.access 收到的是未展开的 ~/.editor 引用。
it.each(["~/.editor/resources/paper.pdf", "~\\.editor\\resources\\paper.pdf"])(
  "对账从所属资料库读取托管 PDF，跨库同名文件互不串用：%s",
  async reference => {
    const a = await library("A.db", [pdf(1, reference)]);
    const b = await library("B.db", [pdf(1, reference)]);
    await writeFile(join(a, "resources", "paper.pdf"), "A 的 PDF");
    await writeFile(join(b, "resources", "paper.pdf"), "B 的 PDF");
    reconcile("A.db");
    reconcile("B.db");
    await vi.waitFor(() =>
      expect(fixture.indexed).toEqual([
        { database: "A.db", pdfId: 1, content: "A 的 PDF" },
        { database: "B.db", pdfId: 1, content: "B 的 PDF" },
      ])
    );
  }
);

it("资料库迁移后展开旧 Windows 路径，外部文件仍从原位置读取", async () => {
  const external = join(root, "external.pdf");
  const directory = await library(
    "moved.db",
    [pdf(1, "c:\\users\\fixture\\.editor\\resources\\moved.pdf"), pdf(2, external)],
    ["C:/Users/fixture/.editor"]
  );
  await writeFile(join(directory, "resources", "moved.pdf"), "迁移后的 PDF");
  await writeFile(external, "外部 PDF");
  reconcile("moved.db");
  await vi.waitFor(() =>
    expect(fixture.indexed).toEqual([
      { database: "moved.db", pdfId: 1, content: "迁移后的 PDF" },
      { database: "moved.db", pdfId: 2, content: "外部 PDF" },
    ])
  );
});

it("丢失文件、无缓存的远程文件和无效路径不阻断其余 PDF 对账", async () => {
  const directory = await library("mixed.db", [
    pdf(1, "~/.editor/resources/missing.pdf"),
    { ...pdf(2, ""), isLocal: false, remoteUrl: "https://example.test/remote.pdf" },
    pdf(3, "~/.editor/../outside.pdf"),
    pdf(4, "~/.editor/resources/present.pdf"),
  ]);
  await writeFile(join(directory, "resources", "present.pdf"), "可读取 PDF");
  reconcile("mixed.db");
  await vi.waitFor(() =>
    expect(fixture.indexed).toEqual([{ database: "mixed.db", pdfId: 4, content: "可读取 PDF" }])
  );
});
