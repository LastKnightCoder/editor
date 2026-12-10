import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  roots: new Map<string, string>(),
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      host.handlers.set(name, handler),
  },
  BrowserWindow: { fromWebContents: () => ({ id: 1 }) },
  dialog: {},
  shell: {},
}));
vi.mock("../database", () => ({ default: { windowToDatabase: new Map([[1, "library"]]) } }));
vi.mock("../../utils/PathUtil", () => ({ default: {} }));
vi.mock("../../services/library-storage/request", () => ({
  libraryRequestHandler: (handler: unknown) => handler,
}));
vi.mock("../../services/library-storage/host", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const active = new AsyncLocalStorage<string>();
  const location = (name: string) => {
    const root = host.roots.get(name);
    if (!root) throw new Error("未登记的库");
    return { name, root, locationId: name };
  };
  return {
    libraryRegistry: { location },
    libraryExecution: {
      run: (name: string, _locationId: string, operation: () => unknown) =>
        active.run(name, operation),
      paths: () => ({ location: location(active.getStore() ?? "library") }),
    },
  };
});

import resource from "../resource";

let directory: string;
const filePath = "content-edit/proposals/legacy.json";
const libraryRoot = (name: string) => {
  const root = host.roots.get(name);
  if (!root) throw new Error(`缺少测试资料库：${name}`);
  return root;
};
const cacheFile = (name: string) => path.join(libraryRoot(name), "cache", filePath);

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(tmpdir(), "tau-review-cache-"));
  host.roots.clear();
  host.handlers.clear();
  for (const name of ["library", "other"]) {
    host.roots.set(name, path.join(directory, name));
    await fs.mkdir(path.dirname(cacheFile(name)), { recursive: true });
  }
  await resource.init();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

async function migrate(entries: unknown[]) {
  const handler = host.handlers.get("migrate-content-edit-caches");
  if (!handler) throw new Error("未注册缓存迁移入口");
  await handler({ sender: {} }, entries);
}

it("把旧正文和 diff 写入各自资料库的缓存，并保留修改后正文与基线，重复迁移不会覆盖它们", async () => {
  for (const name of ["library", "other"])
    await fs.writeFile(
      cacheFile(name),
      JSON.stringify({ markdown: `${name}修改后正文`, baseline: { documentId: name } })
    );
  const entries = ["library", "other"].map(databaseName => ({
    databaseName,
    proposalFilePath: filePath,
    beforeMarkdown: `${databaseName}原文`,
    patches: [{ beforeText: "原文", afterText: "修改后正文" }],
    feedbackHistory: ["修改意见"],
  }));
  await migrate(entries);
  for (const name of ["library", "other"]) {
    const saved = JSON.parse(await fs.readFile(cacheFile(name), "utf8"));
    saved.feedbackHistory.push("迁移后新增的意见");
    await fs.writeFile(cacheFile(name), JSON.stringify(saved));
  }
  await migrate(entries);
  for (const name of ["library", "other"]) {
    const saved = JSON.parse(await fs.readFile(cacheFile(name), "utf8"));
    expect(saved).toMatchObject({
      markdown: `${name}修改后正文`,
      beforeMarkdown: `${name}原文`,
      baseline: { documentId: name },
      feedbackHistory: ["修改意见", "迁移后新增的意见"],
    });
    expect(saved.patches).toEqual([{ beforeText: "原文", afterText: "修改后正文" }]);
  }
});

it("迁移落盘失败时保留原缓存且清理临时文件，随后可以安全重试", async () => {
  const original = JSON.stringify({ markdown: "原提案", baseline: { documentId: "document" } });
  await fs.writeFile(cacheFile("library"), original);
  const entries = [
    {
      databaseName: "library",
      proposalFilePath: filePath,
      beforeMarkdown: "旧文",
      patches: [],
      feedbackHistory: [],
    },
  ];
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("磁盘暂不可用"));
  await expect(migrate(entries)).rejects.toThrow("磁盘暂不可用");
  expect(await fs.readFile(cacheFile("library"), "utf8")).toBe(original);
  expect(
    (await fs.readdir(path.dirname(cacheFile("library")))).some(name => name.endsWith(".tmp"))
  ).toBe(false);
  await migrate(entries);
  expect(JSON.parse(await fs.readFile(cacheFile("library"), "utf8"))).toMatchObject({
    markdown: "原提案",
    beforeMarkdown: "旧文",
  });
});

it("旧提案路径越过提案缓存目录时拒绝迁移", async () => {
  const sentinel = path.join(directory, "protected.json");
  await fs.writeFile(sentinel, "保留原文件");
  await expect(
    migrate([
      {
        databaseName: "library",
        proposalFilePath: "../../../protected.json",
        beforeMarkdown: "旧文",
        patches: [],
        feedbackHistory: [],
      },
    ])
  ).rejects.toThrow("旧提案缓存无效");
  expect(await fs.readFile(sentinel, "utf8")).toBe("保留原文件");
});

it("旧磁盘缓存无法解码时先保全原始字节再迁移可恢复的正文", async () => {
  const original = "{broken-cache";
  await fs.writeFile(cacheFile("library"), original);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await migrate([
    {
      databaseName: "library",
      proposalFilePath: filePath,
      beforeMarkdown: "仍可恢复的旧文",
      patches: [],
      feedbackHistory: [],
    },
  ]);
  const discarded = path.join(libraryRoot("library"), "cache/content-edit/discarded");
  const backups = await fs.readdir(discarded);
  expect(backups.length).toBeGreaterThan(0);
  expect(await fs.readFile(path.join(discarded, backups[0]), "utf8")).toBe(original);
  expect(JSON.parse(await fs.readFile(cacheFile("library"), "utf8"))).toMatchObject({
    beforeMarkdown: "仍可恢复的旧文",
  });
});
