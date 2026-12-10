// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireDatabaseSyncLock } from "@tau/db-schema/sync";
import { LibraryRegistry, readLibraryMarker } from "../registry";
import { libraryDatabaseFiles } from "../database-files";
import { installLibraryDownload, recoverLibraryDownload } from "../sync-download";

let root: string;
let registry: LibraryRegistry;
let database: string;
let sessions: string;
let release: (() => void) | undefined;
const name = "test2.db";
const reopenRegistry = () =>
  new LibraryRegistry({
    profileDirectory: () => path.join(root, "profile"),
    appDirectory: () => path.join(root, "app"),
  });

function writeLabel(filename: string, label: string) {
  const db = new Database(filename);
  try {
    db.prepare("INSERT INTO home_panel_layout VALUES (?,0,0,1)").run(label);
    db.pragma("wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}

function labels(filename = database) {
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    return db.prepare("SELECT panel_id FROM home_panel_layout ORDER BY panel_id").pluck().all();
  } finally {
    db.close();
  }
}

async function candidate(sameSource = false) {
  if (sameSource) await fs.copyFile(database, database + ".download.tmp");
  else await libraryDatabaseFiles.create(database + ".download.tmp");
  writeLabel(database + ".download.tmp", "云端内容");
  await fs.mkdir(database + ".sessions.download");
  await fs.writeFile(path.join(database + ".sessions.download", "remote.jsonl"), "远端会话");
  return libraryDatabaseFiles.inspect(database + ".download.tmp");
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "tau-sync-download-")));
  registry = reopenRegistry();
  const directory = path.join(root, "library");
  await fs.mkdir(directory);
  database = path.join(directory, name);
  const identity = await libraryDatabaseFiles.create(database);
  await fs.writeFile(
    path.join(directory, "library.json"),
    JSON.stringify({
      format: "tau-library",
      version: 1,
      id: randomUUID(),
      name,
      sourceId: identity.sourceId,
    })
  );
  await registry.registerDirectory(directory);
  sessions = registry.paths(name).sessions;
  await fs.mkdir(sessions, { recursive: true });
  await fs.writeFile(path.join(sessions, "local.jsonl"), "本机会话");
  writeLabel(database, "本机内容");
  release = acquireDatabaseSyncLock(database);
});

afterEach(async () => {
  vi.restoreAllMocks();
  release?.();
  release = undefined;
  await fs.rm(root, { recursive: true, force: true });
});

// 新设备同名空库与云端库来源不同，下载不能留下旧身份导致开库被拒绝。
it("拉取另一设备的库后，实际数据、目录标记和重启后的登记属于同一来源", async () => {
  const original = registry.location(name);
  const incoming = await candidate();
  expect(incoming.sourceId).not.toBe(original.sourceId);
  await installLibraryDownload(registry, name, true);
  expect(labels()).toEqual(["云端内容"]);
  expect(await libraryDatabaseFiles.inspect(database)).toEqual(incoming);
  expect(reopenRegistry().location(name)).toMatchObject({
    id: original.id,
    locationId: original.locationId,
    sourceId: incoming.sourceId,
  });
  expect(await readLibraryMarker(original.root)).toMatchObject({ sourceId: incoming.sourceId });
  expect(await fs.readdir(sessions)).toEqual(["remote.jsonl"]);
  const backups = await fs.readdir(path.join(original.root, "backup"));
  expect(labels(path.join(original.root, "backup", backups[0], name))).toEqual(["本机内容"]);
});

it("登记写入失败恢复原库和会话，保持原来源且可以安全重试", async () => {
  const original = registry.location(name);
  await candidate();
  const rename = fs.rename.bind(fs);
  const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith("library-locations.json")) throw new Error("磁盘已满");
    return rename(from, to);
  });
  await expect(installLibraryDownload(registry, name, true)).rejects.toThrow("磁盘已满");
  expect(labels()).toEqual(["本机内容"]);
  expect(reopenRegistry().location(name)).toEqual(original);
  expect(await readLibraryMarker(original.root)).toMatchObject({ sourceId: original.sourceId });
  expect(await fs.readFile(path.join(sessions, "local.jsonl"), "utf8")).toBe("本机会话");
  failure.mockRestore();
  await candidate();
  await installLibraryDownload(registry, name, true);
  expect(labels()).toEqual(["云端内容"]);
});

it("会话在安装期间丢失时，数据库和会话一起回到同一份原数据", async () => {
  await candidate();
  await expect(
    installLibraryDownload(registry, name, true, () =>
      fs.rm(database + ".sessions.download", { recursive: true })
    )
  ).rejects.toMatchObject({ code: "ENOENT" });
  expect(labels()).toEqual(["本机内容"]);
  expect(await fs.readdir(sessions)).toEqual(["local.jsonl"]);
  expect((await libraryDatabaseFiles.inspect(database)).sourceId).toBe(
    registry.location(name).sourceId
  );
});

it.each([false, true])("登记前进程中断，下次开库恢复完整原库（同源：%s）", async sameSource => {
  const original = registry.location(name);
  await candidate(sameSource);
  const rename = fs.rename.bind(fs);
  const copy = fs.copyFile.bind(fs);
  let interrupted = false;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith("library-locations.json")) {
      interrupted = true;
      throw new Error("进程退出");
    }
    return rename(from, to);
  });
  vi.spyOn(fs, "copyFile").mockImplementation(async (from, to, mode) => {
    if (interrupted) throw new Error("进程已结束");
    return copy(from, to, mode);
  });
  await expect(installLibraryDownload(registry, name, true)).rejects.toThrow("进程已结束");
  vi.restoreAllMocks();
  await recoverLibraryDownload(reopenRegistry(), name, true);
  await recoverLibraryDownload(reopenRegistry(), name, true);
  expect(labels()).toEqual(["本机内容"]);
  expect(await fs.readdir(sessions)).toEqual(["local.jsonl"]);
  expect(await readLibraryMarker(original.root)).toMatchObject({ sourceId: original.sourceId });
});

it("登记已提交但收尾中断时，重启保留下载结果且不回退到旧库", async () => {
  const incoming = await candidate();
  const remove = fs.rm.bind(fs);
  vi.spyOn(fs, "rm").mockImplementation(async (filename, options) => {
    if (String(filename).endsWith(".sync-install.json")) throw new Error("收尾中断");
    return remove(filename, options);
  });
  await installLibraryDownload(registry, name, true);
  vi.restoreAllMocks();
  await recoverLibraryDownload(reopenRegistry(), name, true);
  expect(labels()).toEqual(["云端内容"]);
  expect((await libraryDatabaseFiles.inspect(database)).sourceId).toBe(incoming.sourceId);
  expect(await fs.readdir(sessions)).toEqual(["remote.jsonl"]);
});

it("云端缺会话清单时清空活动会话，原会话仍在备份中保留", async () => {
  await candidate();
  await installLibraryDownload(registry, name, false);
  expect(await fs.readdir(sessions)).toEqual([]);
  const backup = (await fs.readdir(path.join(path.dirname(database), "backup")))[0];
  expect(
    await fs.readFile(
      path.join(path.dirname(database), "backup", backup, "sessions", "local.jsonl"),
      "utf8"
    )
  ).toBe("本机会话");
});
