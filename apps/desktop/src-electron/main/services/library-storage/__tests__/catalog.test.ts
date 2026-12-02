// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LibraryRegistry } from "../registry";
import { LibraryCreation } from "../creation";
import { LibraryCatalog } from "../catalog";
import { libraryDatabaseFiles, probeLegacyLibrary } from "../database-files";
import { fingerprintLibraryTree, verifyLibraryTree } from "../tree";

let root: string;
let app: string;
let registry: LibraryRegistry;
let configured: string[];
function catalog() {
  return new LibraryCatalog({
    registry,
    creation: new LibraryCreation({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: () => path.join(root, "profile", "transactions"),
    }),
    database: libraryDatabaseFiles,
    appDirectory: () => app,
    probeLegacy: probeLegacyLibrary,
    configuredLegacyNames: async () => configured,
  });
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-catalog-")));
  app = path.join(root, ".editor");
  configured = [];
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => app,
  });
});
afterEach(async () => {
  expect(path.dirname(root)).toBe(await fs.realpath(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-catalog-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("首次启动与旧库识别的真实文件边界", () => {
  it("原盘不可访问时重新定位同一身份的独立库，保留业务字节且旧位置代次失效", async () => {
    const service = catalog();
    const created = await service.create({
      id: randomUUID(),
      name: "重定位",
      parent: path.join(root, "before"),
    });
    const location = created.location;
    const target = path.join(root, "after");
    await fs.rename(location.root, target);
    const before = await fs.readFile(path.join(target, location.name));
    const moved = await service.relocate(location.name, location.locationId, target);
    expect(moved.root).toBe(target);
    expect(moved.historicalRoots).toContain(location.root);
    expect(() => registry.location(location.name, location.locationId)).toThrow();
    expect(await fs.readFile(path.join(target, location.name))).toEqual(before);
    expect(await fs.stat(location.root).catch(() => null)).toBeNull();
  });

  it("原库仍存在时拒绝把相同身份的副本当成新位置，错来源也不替换登记", async () => {
    const service = catalog();
    const location = (
      await service.create({
        id: randomUUID(),
        name: "仍可用",
        parent: path.join(root, "original"),
      })
    ).location;
    const target = path.join(root, "copy");
    await fs.cp(location.root, target, { recursive: true });
    await expect(
      service.relocate(location.name, location.locationId, target)
    ).rejects.toMatchObject({ code: "conflict" });
    const marker = JSON.parse(await fs.readFile(path.join(target, "library.json"), "utf8"));
    marker.sourceId = randomUUID();
    await fs.writeFile(path.join(target, "library.json"), JSON.stringify(marker));
    await fs.rename(location.root, location.root + "-unavailable");
    await expect(
      service.relocate(location.name, location.locationId, target)
    ).rejects.toMatchObject({ code: "identity-mismatch" });
    expect(registry.location(location.name).root).toBe(location.root);
  });
  it("真实没有库时返回创建状态，读清单不创建默认主库", async () => {
    expect((await catalog().read()).libraries).toEqual([]);
    expect(await fs.readdir(root)).toEqual([]);
  });
  it("旧库来源与字节保留，系统用量库不进入用户资料库清单", async () => {
    await fs.mkdir(app);
    const expected = await libraryDatabaseFiles.create(path.join(app, "笔记.db"));
    const usage = new Database(path.join(app, "usage.db"));
    usage.exec("CREATE TABLE usage(id INTEGER PRIMARY KEY, tokens INTEGER)");
    usage.close();
    const before = await fingerprintLibraryTree(app);
    const snapshot = await catalog().read();
    expect(snapshot.libraries.map(item => item.name)).toEqual(["笔记.db"]);
    expect(snapshot.libraries[0]).toMatchObject({
      root: app,
      layout: "legacy",
      sourceId: expected.sourceId,
    });
    await verifyLibraryTree(app, before, true);
  });
  it("已配置但丢失的旧库保留原位置，恢复文件后仍能识别同一条登记", async () => {
    configured = ["重要资料.db"];
    const unavailable = (await catalog().read()).libraries[0];
    expect(unavailable).toMatchObject({ name: configured[0], root: app, layout: "legacy" });
    await expect(fs.stat(path.join(app, configured[0]))).rejects.toMatchObject({ code: "ENOENT" });
    await fs.mkdir(app);
    const identity = await libraryDatabaseFiles.create(path.join(app, configured[0]));
    expect((await catalog().read()).libraries).toEqual([
      { ...unavailable, sourceId: identity.sourceId },
    ]);
  });
  it("旧设置指向已删除的库时，仍可创建新库或打开其他已有库且不重建旧文件", async () => {
    // 卸载并删除数据库后，残留的 setting.json 曾把三个入口一起阻断。
    const existing = await catalog().create({
      id: randomUUID(),
      name: "已有资料",
      parent: path.join(root, "existing"),
    });
    const before = await fingerprintLibraryTree(existing.location.root);
    await registry.detach(existing.location.name, existing.location.locationId);
    configured = ["已删除.db"];
    expect(await catalog().open(existing.location.root)).toMatchObject({
      id: existing.location.id,
    });
    const created = await catalog().create({
      id: randomUUID(),
      name: "重新开始",
      parent: path.join(root, "new"),
    });
    expect(
      await libraryDatabaseFiles.inspect(path.join(created.location.root, created.location.name))
    ).toEqual({ sourceId: created.location.sourceId });
    expect((await catalog().read()).libraries.map(item => item.name)).toEqual(
      expect.arrayContaining([existing.location.name, created.location.name, configured[0]])
    );
    await verifyLibraryTree(existing.location.root, before, true);
    await expect(fs.stat(path.join(app, configured[0]))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      catalog().create({ id: randomUUID(), name: "已删除", parent: path.join(root, "same-name") })
    ).rejects.toMatchObject({ code: "conflict" });
  });
  it("损坏旧主库不会被忽略或初始化覆盖为新库", async () => {
    await fs.mkdir(app);
    await fs.writeFile(path.join(app, "data.db"), "原始损坏材料");
    await expect(catalog().read()).rejects.toThrow();
    expect(await fs.readFile(path.join(app, "data.db"), "utf8")).toBe("原始损坏材料");
    expect(registry.snapshot().libraries).toEqual([]);
  });
  it("只有完整建库登记成功才出现在清单，移除后文件保留且可重新打开", async () => {
    const service = catalog();
    const created = await service.create({
      id: randomUUID(),
      name: "工作",
      parent: path.join(root, "磁盘D"),
    });
    expect((await service.read()).libraries.map(item => item.root)).toEqual([
      created.location.root,
    ]);
    const before = await fingerprintLibraryTree(created.location.root);
    await registry.detach(created.location.name, created.location.locationId);
    expect((await service.read()).libraries).toEqual([]);
    expect(() => registry.location(created.location.name)).toThrow("请先创建或打开数据库");
    await verifyLibraryTree(created.location.root, before, true);
    const reopened = await service.open(created.location.root);
    expect(reopened.id).toBe(created.location.id);
    expect((await service.read()).libraries.map(item => item.id)).toEqual([created.location.id]);
  });
  it("库文件被另一来源替换后，打开不能只相信目录标记", async () => {
    const created = await catalog().create({
      id: randomUUID(),
      name: "工作",
      parent: path.join(root, "磁盘D"),
    });
    const original = path.join(created.location.root, created.location.name);
    await fs.rename(original, original + ".保全");
    await libraryDatabaseFiles.create(original);
    await expect(catalog().open(created.location.root)).rejects.toMatchObject({
      code: "identity-mismatch",
    });
    expect((await fs.stat(original + ".保全")).isFile()).toBe(true);
  });
});
