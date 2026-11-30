// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryCreation } from "../creation";
import { LibraryMigration } from "../migration";
import { LibraryRegistry } from "../registry";
import { libraryDatabaseFiles } from "../database-files";
import { fingerprintLibraryTree, verifyLibraryTree } from "../tree";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

let root: string;
let profile: string;
let source: LibraryLocation;
let target: string;
let registry: LibraryRegistry;

const openRegistry = () =>
  new LibraryRegistry({
    profileDirectory: () => profile,
    appDirectory: () => path.join(root, "app"),
  });
const migration = (value = registry, adaptCandidate = async () => undefined) =>
  new LibraryMigration({
    registry: value,
    transactionsDirectory: () => path.join(profile, "transactions"),
    database: libraryDatabaseFiles,
    // 本夹具未启动任何运行时，所有 SQLite 连接在迁移前已关闭。
    exclusive: async () => async () => undefined,
    adaptCandidate,
  });
const request = () => ({
  id: randomUUID(),
  name: source.name,
  locationId: source.locationId,
  target,
});

function content(filename: string) {
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    return {
      content: db.prepare("SELECT content FROM contents").pluck().all(),
      source: db.prepare("SELECT source_id FROM library_identity WHERE id=1").pluck().get(),
      integrity: db.pragma("quick_check", { simple: true }),
    };
  } finally {
    db.close();
  }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-migration-中文 空格-"));
  profile = path.join(root, "profile");
  registry = openRegistry();
  const creation = new LibraryCreation({
    registry,
    transactionsDirectory: () => path.join(profile, "transactions"),
    database: libraryDatabaseFiles,
  });
  source = (
    await creation.create({ id: randomUUID(), name: "工作", parent: path.join(root, "old") })
  ).location;
  const db = new Database(path.join(source.root, source.name));
  try {
    db.prepare(
      "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES (1,1,?,3,1)"
    ).run(
      JSON.stringify([
        { type: "image", url: "~/.editor/resources/图片 100%.png", children: [{ text: "" }] },
      ])
    );
    db.pragma("wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
  await fs.mkdir(path.join(source.root, "resources"));
  await fs.writeFile(
    path.join(source.root, "resources", "图片 100%.png"),
    Buffer.from([0, 255, 123, 45])
  );
  await fs.writeFile(path.join(source.root, ".用户隐藏文件"), "保留未知文件");
  target = path.join(root, "new", "工作");
});

afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-migration-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("独立库迁移的提交边界与可重试恢复", () => {
  it("主库和附件完整迁移后才切登记，成功清理不留旧主库且重试不重复效果", async () => {
    const input = request();
    const before = content(path.join(source.root, source.name));
    const result = await migration().move(input);
    expect(content(path.join(target, source.name))).toEqual(before);
    expect(before.integrity).toBe("ok");
    expect(await fs.readFile(path.join(target, "resources", "图片 100%.png"))).toEqual(
      Buffer.from([0, 255, 123, 45])
    );
    expect(await fs.readFile(path.join(target, ".用户隐藏文件"), "utf8")).toBe("保留未知文件");
    expect(openRegistry().location(source.name).locationId).toBe(result.location.locationId);
    expect(result.retainedSource).toEqual([]);
    expect(await fs.stat(source.root).catch(() => null)).toBeNull();
    const retried = await migration(openRegistry()).move(input);
    expect(retried.location.locationId).toBe(result.location.locationId);
    expect(content(path.join(target, source.name))).toEqual(before);
  });

  it.each(["copied", "ready", "published", "committed"] as const)(
    "%s 阶段日志写入失败后重启可恢复，已提交位置不会退回旧库",
    async phase => {
      const input = request();
      const before = content(path.join(source.root, source.name));
      const rename = fs.rename.bind(fs);
      const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (String(to).endsWith(".move.json")) {
          const journal = JSON.parse(await fs.readFile(from, "utf8"));
          if (journal.phase === phase)
            throw Object.assign(new Error("阶段日志写入失败"), { code: "EIO" });
        }
        return rename(from, to);
      });
      await expect(migration().move(input)).rejects.toMatchObject({ code: "EIO" });
      const current = openRegistry().location(source.name);
      expect(current.root).toBe(phase === "committed" ? target : source.root);
      expect(content(path.join(current.root, source.name))).toEqual(before);
      failure.mockRestore();
      const result = await migration(openRegistry()).move(input);
      expect(result.location.root).toBe(target);
      expect(content(path.join(target, source.name))).toEqual(before);
    }
  );

  it("适配器修改候选后失败不会污染源，重试从原字节准备新的候选", async () => {
    const input = request();
    await fs.writeFile(path.join(source.root, "cache.json"), JSON.stringify({ path: "old" }));
    const before = await fingerprintLibraryTree(source.root);
    const failed = new LibraryMigration({
      registry,
      transactionsDirectory: () => path.join(profile, "transactions"),
      database: libraryDatabaseFiles,
      exclusive: async () => async () => undefined,
      async adaptCandidate(_library, candidate) {
        await fs.writeFile(path.join(candidate, "cache.json"), "适配半成品");
        throw new Error("适配器暂不可用");
      },
    });
    await expect(failed.move(input)).rejects.toThrow("适配器暂不可用");
    await verifyLibraryTree(source.root, before, true);
    expect(openRegistry().location(source.name).root).toBe(source.root);
    const retry = new LibraryMigration({
      registry: openRegistry(),
      transactionsDirectory: () => path.join(profile, "transactions"),
      database: libraryDatabaseFiles,
      exclusive: async () => async () => undefined,
      async adaptCandidate(_library, candidate) {
        expect(JSON.parse(await fs.readFile(path.join(candidate, "cache.json"), "utf8"))).toEqual({
          path: "old",
        });
        await fs.writeFile(path.join(candidate, "cache.json"), JSON.stringify({ path: "new" }));
      },
    });
    const result = await retry.move(input);
    expect(JSON.parse(await fs.readFile(path.join(target, "cache.json"), "utf8"))).toEqual({
      path: "new",
    });
    expect(result.retainedCandidates).toHaveLength(1);
    expect(await fs.readFile(path.join(result.retainedCandidates[0], "cache.json"), "utf8")).toBe(
      "适配半成品"
    );
  });

  it("登记提交失败时旧库仍完整可读，同一请求重试后可完成切换", async () => {
    const input = request();
    const before = await fingerprintLibraryTree(source.root);
    const rename = fs.rename.bind(fs);
    const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("library-locations.json"))
        throw Object.assign(new Error("登记写入失败"), { code: "ENOSPC" });
      return rename(from, to);
    });
    await expect(migration().move(input)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(openRegistry().location(source.name).root).toBe(source.root);
    await verifyLibraryTree(source.root, before, true);
    failure.mockRestore();
    await migration(openRegistry()).move(input);
    await verifyLibraryTree(target, before);
  });

  it("迁移失败后原库继续编辑，重试复制最新内容而不是发布上次的旧候选", async () => {
    const input = request();
    const rename = fs.rename.bind(fs);
    const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("library-locations.json")) throw new Error("登记失败，继续使用原库");
      return rename(from, to);
    });
    await expect(migration().move(input)).rejects.toThrow("登记失败");
    failure.mockRestore();
    const db = new Database(path.join(source.root, source.name));
    try {
      db.prepare(
        "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES (2,2,?,3,1)"
      ).run(
        JSON.stringify([{ type: "paragraph", children: [{ text: "迁移失败之后继续写的笔记" }] }])
      );
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    const latest = content(path.join(source.root, source.name));
    const result = await migration(openRegistry()).move(input);
    expect(content(path.join(target, source.name))).toEqual(latest);
    expect(latest.content).toHaveLength(2);
    expect(result.retainedCandidates.some(directory => directory !== source.root)).toBe(true);
  });

  it.each(["before", "after"] as const)(
    "重试保全旧候选的改名%s中断后仍能继续，不遗失源库新数据",
    async boundary => {
      const input = request();
      const rename = fs.rename.bind(fs);
      const initialFailure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (String(to).endsWith("library-locations.json")) throw new Error("第一次提交失败");
        return rename(from, to);
      });
      await expect(migration().move(input)).rejects.toThrow("第一次提交失败");
      initialFailure.mockRestore();
      await fs.writeFile(path.join(source.root, "失败后新增.txt"), "以源库的新内容为准");
      const interrupted = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
        if (from === target && path.basename(String(to)).startsWith(".tau-library-move-")) {
          if (boundary === "after") await rename(from, to);
          throw new Error("保全旧候选时中断");
        }
        return rename(from, to);
      });
      await expect(migration(openRegistry()).move(input)).rejects.toThrow("保全旧候选时中断");
      interrupted.mockRestore();
      expect(openRegistry().location(source.name).root).toBe(source.root);
      expect(await fs.readFile(path.join(source.root, "失败后新增.txt"), "utf8")).toBe(
        "以源库的新内容为准"
      );
      const result = await migration(openRegistry()).move(input);
      expect(result.location.root).toBe(target);
      expect(await fs.readFile(path.join(target, "失败后新增.txt"), "utf8")).toBe(
        "以源库的新内容为准"
      );
      expect(content(path.join(target, source.name)).integrity).toBe("ok");
    }
  );

  it("清理不能删除迁移后源目录新增文件，保留项明确返回且新库仍可用", async () => {
    const input = request();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to).endsWith("library-locations.json"))
        await fs.writeFile(path.join(source.root, "迁移期间新文件.txt"), "不是本次迁移拥有的数据");
    });
    const result = await migration().move(input);
    expect(result.retainedSource).toContain("");
    expect(await fs.readFile(path.join(source.root, "迁移期间新文件.txt"), "utf8")).toBe(
      "不是本次迁移拥有的数据"
    );
    expect(content(path.join(target, source.name)).integrity).toBe("ok");
    expect(openRegistry().databasePath(source.name)).toBe(path.join(target, source.name));
  });

  it("清理目标文件变化时保留相应源副本，不以完成迁移为由强删", async () => {
    const input = request();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to).endsWith("library-locations.json"))
        await fs.writeFile(path.join(target, ".用户隐藏文件"), "目标上的新内容");
    });
    const result = await migration().move(input);
    expect(result.retainedSource).toContain(".用户隐藏文件");
    expect(await fs.readFile(path.join(source.root, ".用户隐藏文件"), "utf8")).toBe("保留未知文件");
    expect(await fs.readFile(path.join(target, ".用户隐藏文件"), "utf8")).toBe("目标上的新内容");
  });

  it("严格排空未成功时不创建迁移候选，不切换登记，后续可重试", async () => {
    const input = request();
    const failing = new LibraryMigration({
      registry,
      transactionsDirectory: () => path.join(profile, "transactions"),
      database: libraryDatabaseFiles,
      exclusive: async () => {
        throw new Error("文档尚未确认保存");
      },
      adaptCandidate: async () => undefined,
    });
    await expect(failing.move(input)).rejects.toThrow("文档尚未确认保存");
    expect(openRegistry().location(source.name)).toEqual(source);
    expect(await fs.stat(target).catch(() => null)).toBeNull();
    expect((await migration().move(input)).location.root).toBe(target);
  });
});
