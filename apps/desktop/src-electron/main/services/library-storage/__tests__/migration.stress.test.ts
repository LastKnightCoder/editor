// @vitest-environment node
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryDirectoryMarker } from "@/commands/contracts/library-storage";
import { LibraryRegistry } from "../registry";
import { LibraryMigration } from "../migration";
import { libraryDatabaseFiles } from "../database-files";
import { LibraryCreation } from "../creation";
import { fingerprintLibraryTree, verifyLibraryTree } from "../tree";

let root: string;
let output: string;

async function digest(filename: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

function facts(filename: string) {
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .pluck()
      .all() as string[];
    const rowCounts: Record<string, number> = {};
    for (const table of tables) {
      const quoted = '"' + table.replaceAll('"', '""') + '"';
      rowCounts[table] = db.prepare(`SELECT COUNT(*) FROM ${quoted}`).pluck().get() as number;
    }
    const sourceId = db
      .prepare("SELECT source_id FROM library_identity WHERE id=1")
      .pluck()
      .get() as string;
    return { sourceId, rowCounts, integrity: db.pragma("integrity_check", { simple: true }) };
  } finally {
    db.close();
  }
}

function setupRegistry() {
  return new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "legacy"),
  });
}

function setupMigration(registry = setupRegistry()) {
  return new LibraryMigration({
    registry,
    transactionsDirectory: () => path.join(root, "profile", "transactions"),
    database: libraryDatabaseFiles,
    // 只针对本场景创建的离线副本，不启动应用连接和后台写入。
    exclusive: async () => async () => undefined,
    adaptCandidate: async () => undefined,
  });
}

describe.skipIf(process.env.TAU_LIBRARY_STORAGE_STRESS !== "1")("独立库目录的真实文件压力", () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-stress-"));
    output = path.resolve("output/library-storage", "stress-" + randomUUID());
    await fs.mkdir(output, { recursive: true });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
    expect(path.basename(root)).toMatch(/^tau-library-stress-/);
    expect(path.dirname(output)).toBe(path.resolve("output/library-storage"));
    expect(path.basename(output)).toMatch(/^stress-/);
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(output, { recursive: true, force: true });
  });

  it("嵌套附件与模型经过多轮跨目录迁移，摘要保持一致且失败后可重试", async () => {
    const registry = setupRegistry();
    const creation = new LibraryCreation({
      registry,
      transactionsDirectory: () => path.join(root, "profile", "transactions"),
      database: libraryDatabaseFiles,
    });
    let current = (
      await creation.create({ id: randomUUID(), name: "压力库", parent: path.join(root, "start") })
    ).location;
    const expected = new Map<string, string>();
    for (let i = 0; i < 384; i++) {
      const relative = `${i % 3 === 0 ? "models" : "resources"}/层级-${i % 12}/资料 ${i}%2F.bin`;
      const bytes = Buffer.alloc(32 * 1024, i % 256);
      await fs.mkdir(path.dirname(path.join(current.root, relative)), { recursive: true });
      await fs.writeFile(path.join(current.root, relative), bytes);
      expected.set(relative, createHash("sha256").update(bytes).digest("hex"));
    }
    for (let round = 0; round < 5; round++) {
      const target = path.join(round % 2 ? root : output, "round-" + round);
      const input = {
        id: randomUUID(),
        name: current.name,
        locationId: current.locationId,
        target,
      };
      if (round === 2) {
        const rename = fs.rename.bind(fs);
        const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
          if (String(to).endsWith("library-locations.json"))
            throw Object.assign(new Error("可重试的写入失败"), { code: "ENOSPC" });
          return rename(from, to);
        });
        const before = await fingerprintLibraryTree(current.root);
        await expect(setupMigration(registry).move(input)).rejects.toMatchObject({
          code: "ENOSPC",
        });
        await verifyLibraryTree(current.root, before, true);
        failure.mockRestore();
      }
      current = (await setupMigration(registry).move(input)).location;
      for (const [relative, hash] of expected)
        expect(await digest(path.join(current.root, relative))).toBe(hash);
      expect(facts(path.join(current.root, current.name)).integrity).toBe("ok");
    }
  }, 180000);
});

describe.skipIf(!process.env.TAU_LIBRARY_STORAGE_USER_SNAPSHOT)(
  "真实用户库的一致性副本迁移",
  () => {
    beforeEach(async () => {
      root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-stress-"));
      output = path.resolve("output/library-storage", "stress-" + randomUUID());
      await fs.mkdir(output, { recursive: true });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
      expect(path.basename(root)).toMatch(/^tau-library-stress-/);
      expect(path.dirname(output)).toBe(path.resolve("output/library-storage"));
      expect(path.basename(output)).toMatch(/^stress-/);
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(output, { recursive: true, force: true });
    });

    it("原始备份只读保留，跨盘失败/重试后每张表行数、来源、主库字节与完整性一致", async () => {
      const filename = process.env.TAU_LIBRARY_STORAGE_USER_SNAPSHOT;
      if (!filename) throw new Error("缺少显式的用户库副本报告");
      const report = JSON.parse(await fs.readFile(filename, "utf8")) as {
        format: string;
        libraries: Array<{
          name: string;
          directory: string;
          sha256: string;
          rowCounts: Record<string, number>;
        }>;
      };
      if (report.format !== "tau-library-validation-snapshot" || !report.libraries.length)
        throw new Error("用户库副本报告无效或扫描为空");
      const results = [];
      for (const library of report.libraries) {
        const original = path.join(library.directory, library.name);
        expect(await digest(original)).toBe(library.sha256);
        const copyRoot = path.join(root, library.name.replace(/\.db$/, ""));
        await fs.mkdir(copyRoot);
        await fs.copyFile(original, path.join(copyRoot, library.name));
        const before = facts(path.join(copyRoot, library.name));
        expect(before.rowCounts).toEqual(library.rowCounts);
        expect(before.integrity).toBe("ok");
        const marker: LibraryDirectoryMarker = {
          format: "tau-library",
          version: 1,
          id: randomUUID(),
          name: library.name,
          sourceId: before.sourceId,
        };
        await fs.writeFile(path.join(copyRoot, "library.json"), JSON.stringify(marker));
        const registry = setupRegistry();
        const location = await registry.registerDirectory(copyRoot);
        const target = path.join(output, library.name.replace(/\.db$/, ""));
        const targetVolume = await fs.statfs(output);
        const sourceVolume = await fs.statfs(copyRoot);
        const input = {
          id: randomUUID(),
          name: location.name,
          locationId: location.locationId,
          target,
        };
        const rename = fs.rename.bind(fs);
        const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
          if (String(to).endsWith("library-locations.json"))
            throw Object.assign(new Error("用户库副本提交失败"), { code: "ENOSPC" });
          return rename(from, to);
        });
        await expect(setupMigration(registry).move(input)).rejects.toMatchObject({
          code: "ENOSPC",
        });
        expect(setupRegistry().location(location.name).root).toBe(copyRoot);
        expect(facts(path.join(copyRoot, library.name))).toEqual(before);
        failure.mockRestore();
        const result = await setupMigration(setupRegistry()).move(input);
        expect(facts(path.join(target, library.name))).toEqual(before);
        expect(await digest(path.join(target, library.name))).toBe(library.sha256);
        expect(await digest(original)).toBe(library.sha256);
        expect(result.location.sourceId).toBe(before.sourceId);
        results.push({
          name: library.name,
          bytes: (await fs.stat(original)).size,
          tables: Object.keys(before.rowCounts).length,
          integrity: "ok",
          digestPreserved: true,
          sourceDev: sourceVolume.type,
          targetDev: targetVolume.type,
          sourceDrive: path.parse(copyRoot).root,
          targetDrive: path.parse(target).root,
        });
      }
      const receipt = path.resolve(
        "output/library-storage",
        "user-snapshot-verification-" + randomUUID() + ".json"
      );
      await fs.writeFile(receipt, JSON.stringify({ snapshotReport: filename, results }, null, 2), {
        mode: 0o600,
      });
      console.log(JSON.stringify({ libraries: results.length, receipt }));
    }, 180000);
  }
);
