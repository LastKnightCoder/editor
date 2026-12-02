// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { acquireDatabaseSyncLock } from "@tau/db-schema/sync";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryRegistry } from "../registry";
import { LibraryCreation } from "../creation";
import { LibraryMigration } from "../migration";
import { RestartLibraryMigration } from "../restart-migration";
import { OfflineLibraryLeases } from "../offline-leases";
import { libraryDatabaseFiles } from "../database-files";
import { adaptLibraryMetadata } from "../metadata";
import type { LibraryLocation, MoveLibraryRequest } from "@/commands/contracts/library-storage";

let root: string;
let registry: LibraryRegistry;
let source: LibraryLocation;
let request: MoveLibraryRequest;
let restartError: Error | undefined;
const directory = () => path.join(root, "profile", "transactions");
function coordinator() {
  return new RestartLibraryMigration({
    registry,
    directory,
    async restartStrictly(arm) {
      if (restartError) throw restartError;
      await arm();
    },
    create(progress, input) {
      const leases = new OfflineLibraryLeases(registry, directory);
      return new LibraryMigration({
        registry,
        database: libraryDatabaseFiles,
        transactionsDirectory: directory,
        progress,
        exclusive: location => leases.acquire(location, input),
        assertExclusive: location => leases.assertSource(location),
        sourceLockDirectories: (location, root) => leases.exclusions(location, root),
        beforeCommit: async (location, target) => leases.lock(target, location.name),
        beforeRetire: async (location, target) => leases.unlock(target, location.name),
        adaptCandidate: async (...args) => {
          await adaptLibraryMetadata(...args);
        },
      });
    },
  });
}
function insert(location: LibraryLocation, value: string) {
  const db = new Database(path.join(location.root, location.name), { fileMustExist: true });
  try {
    db.prepare(
      "INSERT INTO contents(create_time,update_time,content,count,ref_count) VALUES(1,1,?,1,1)"
    ).run(value);
    db.pragma("wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}
function read(location: LibraryLocation): string[] {
  const db = new Database(path.join(location.root, location.name), {
    fileMustExist: true,
    readonly: true,
  });
  try {
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    return db.prepare("SELECT content FROM contents ORDER BY id").pluck().all() as string[];
  } finally {
    db.close();
  }
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-restart-"));
  registry = new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "app"),
  });
  source = (
    await new LibraryCreation({
      registry,
      database: libraryDatabaseFiles,
      transactionsDirectory: directory,
    }).create({ id: randomUUID(), name: "工作", parent: path.join(root, "old") })
  ).location;
  insert(source, "saved original");
  request = {
    id: randomUUID(),
    name: source.name,
    locationId: source.locationId,
    target: path.join(root, "new", "工作"),
  };
  restartError = undefined;
});
afterEach(async () => {
  vi.restoreAllMocks();
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-restart-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe("生产重启交接与离线互斥迁移", () => {
  it("保存或关停失败不会武装下一次启动，原库继续可用", async () => {
    restartError = new Error("strict save rejected");
    await expect(coordinator().schedule(request)).rejects.toThrow("strict save rejected");
    expect((await coordinator().snapshot()).operations).toEqual([]);
    await coordinator().resumeBeforeLibraries();
    expect(read(source)).toEqual(["saved original"]);
    expect(registry.location(source.name).root).toBe(source.root);
    expect(await fs.stat(request.target).catch(() => null)).toBeNull();
  });

  it("交接后原位置不变，下次启动使用真实锁复制校验后切换且不把锁带进新库", async () => {
    await coordinator().schedule(request);
    expect(registry.location(source.name).root).toBe(source.root);
    const next = coordinator();
    const task = next.resumeBeforeLibraries();
    expect((await next.snapshot()).blocking).toBe(true);
    await task;
    const moved = registry.location(source.name);
    expect(moved.root).toBe(request.target);
    expect(read(moved)).toEqual(["saved original"]);
    expect(await fs.stat(source.root).catch(() => null)).toBeNull();
    expect(await fs.stat(path.join(moved.root, moved.name + ".lock")).catch(() => null)).toBeNull();
    expect(await next.snapshot()).toMatchObject({
      blocking: false,
      operations: [{ status: "complete", locationChanged: true, retainedSource: [] }],
    });
  });

  it("提交失败不自动在普通启动重跑，源继续编辑后手动重试采用最新数据", async () => {
    await coordinator().schedule(request);
    const fault = vi
      .spyOn(registry, "commitMove")
      .mockRejectedValueOnce(new Error("registry write failed"));
    await coordinator().resumeBeforeLibraries();
    expect((await coordinator().snapshot()).operations[0]).toMatchObject({
      status: "failed",
      locationChanged: false,
    });
    fault.mockRestore();
    insert(source, "edited after failure");
    await coordinator().resumeBeforeLibraries();
    expect(registry.location(source.name).root).toBe(source.root);
    await coordinator().schedule(request);
    await coordinator().resumeBeforeLibraries();
    expect(read(registry.location(source.name))).toEqual([
      "saved original",
      "edited after failure",
    ]);
    const state = (await coordinator().snapshot()).operations[0];
    expect(state.status).toBe("complete");
    expect(state.retainedCandidates.length).toBeGreaterThan(0);
    expect(read({ ...source, root: state.retainedCandidates[0] })).toEqual(["saved original"]);
  });

  it("登记后中断的收尾重试使用新库，用户在新库增加的数据不会被旧候选覆盖", async () => {
    await coordinator().schedule(request);
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (
        String(to).endsWith(request.id + ".move.json") &&
        JSON.parse(await fs.readFile(from, "utf8")).phase === "committed"
      )
        throw Object.assign(new Error("journal unavailable"), { code: "EIO" });
      return rename(from, to);
    });
    await coordinator().resumeBeforeLibraries();
    expect((await coordinator().snapshot()).operations[0]).toMatchObject({
      status: "failed",
      locationChanged: true,
    });
    fault.mockRestore();
    const moved = registry.location(source.name);
    insert(moved, "edited at authoritative new root");
    await coordinator().schedule(request);
    await coordinator().resumeBeforeLibraries();
    expect(registry.location(source.name).locationId).toBe(moved.locationId);
    expect(read(moved)).toEqual(["saved original", "edited at authoritative new root"]);
    expect((await coordinator().snapshot()).operations[0].status).toBe("complete");
  });

  it("CLI仍持有源库时迁移失败并保全，释放同一文件锁后可以重试", async () => {
    await coordinator().schedule(request);
    const unlock = acquireDatabaseSyncLock(path.join(source.root, source.name));
    try {
      await coordinator().resumeBeforeLibraries();
      expect(registry.location(source.name).root).toBe(source.root);
      expect(read(source)).toEqual(["saved original"]);
      expect((await coordinator().snapshot()).operations[0].status).toBe("failed");
    } finally {
      unlock();
    }
    await coordinator().schedule(request);
    await coordinator().resumeBeforeLibraries();
    expect(read(registry.location(source.name))).toEqual(["saved original"]);
  });

  it("交接写盘失败保留原交接文件且不迁移，修复后同一请求可以交接", async () => {
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("move-requests.json"))
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
      return rename(from, to);
    });
    await expect(coordinator().schedule(request)).rejects.toMatchObject({ code: "ENOSPC" });
    fault.mockRestore();
    await coordinator().resumeBeforeLibraries();
    expect(registry.location(source.name).root).toBe(source.root);
    await coordinator().schedule(request);
    await coordinator().resumeBeforeLibraries();
    expect(read(registry.location(source.name))).toEqual(["saved original"]);
  });
});
