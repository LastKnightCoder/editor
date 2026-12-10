import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { acquireDatabaseSyncLock, assertDatabaseSyncLockOwned } from "@tau/db-schema/sync";
import { installDatabaseDownload, prepareDatabaseDownload } from "../../modules/database-download";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { LibraryRegistry, readLibraryMarker } from "./registry";
import { requireRegularFile, writeJsonAtomically } from "./files";
import { isMissingFile, LibraryStorageError } from "./error";

interface DownloadInstall {
  version: 1;
  id: string;
  locationId: string;
  hadSessions: boolean;
}

const journalPath = (database: string) => database + ".sync-install.json";
const backupDirectory = (location: LibraryLocation, install: DownloadInstall) =>
  path.join(location.root, "backup", "database-sync-" + install.id);

async function exists(filename: string): Promise<boolean> {
  try {
    await fs.lstat(filename);
    return true;
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
}

async function copyAtomically(source: string, target: string): Promise<void> {
  await fs.copyFile(source, target + ".tmp");
  await fs.rename(target + ".tmp", target);
}

function parseInstall(value: unknown, location: LibraryLocation): DownloadInstall {
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !/^[\da-f-]{36}$/.test(value.id) ||
    !("locationId" in value) ||
    value.locationId !== location.locationId ||
    !("hadSessions" in value) ||
    typeof value.hadSessions !== "boolean"
  )
    throw new LibraryStorageError("io", "资料库同步安装记录无法确认，已保留原文件");
  return { version: 1, id: value.id, locationId: value.locationId, hadSessions: value.hadSessions };
}

/** 登记提交是换库的提交点；此前中断恢复旧库，此后只收尾，不回退已提交的数据。 */
export async function recoverLibraryDownload(
  registry: LibraryRegistry,
  name: string,
  ownedLock = false
): Promise<void> {
  const location = registry.location(name);
  const database = registry.databasePath(name);
  let raw: string;
  try {
    raw = await fs.readFile(journalPath(database), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return;
    throw error;
  }
  let release: (() => void) | undefined;
  if (ownedLock) assertDatabaseSyncLockOwned(database);
  else release = acquireDatabaseSyncLock(database);
  try {
    const install = parseInstall(JSON.parse(raw), location);
    const backup = backupDirectory(location, install);
    if (location.syncInstallId === install.id) {
      await fs
        .rm(journalPath(database))
        .catch(error => console.warn("[database-sync] 已提交的同步记录等待下次收尾", error));
      return;
    }
    const previousDatabase = path.join(backup, location.name);
    if (await exists(previousDatabase)) {
      for (const suffix of ["-wal", "-shm"]) await fs.rm(database + suffix, { force: true });
      await copyAtomically(previousDatabase, database);
    }
    const sessions = registry.paths(name).sessions;
    const previousSessions = path.join(backup, "sessions");
    if (await exists(previousSessions)) {
      await fs.rm(sessions, { recursive: true, force: true });
      await fs.rename(previousSessions, sessions);
    } else if (!install.hadSessions) {
      await fs.rm(sessions, { recursive: true, force: true });
    }
    const marker = path.join(backup, "library.json");
    if (location.layout === "directory" && (await exists(marker)))
      await copyAtomically(marker, path.join(location.root, "library.json"));
    console.warn("[database-sync] 已恢复未完成安装前的资料库", { databaseName: name });
    await fs.rm(journalPath(database));
  } finally {
    release?.();
  }
}

/** 仅供持有同步锁且已关库的下载路径接管候选来源，普通开库仍严格校验身份。 */
export async function installLibraryDownload(
  registry: LibraryRegistry,
  name: string,
  hasSessions: boolean,
  beforeInstall?: () => Promise<void>
): Promise<void> {
  const location = registry.location(name);
  const database = registry.databasePath(name);
  const sessions = registry.paths(name).sessions;
  assertDatabaseSyncLockOwned(database);
  await recoverLibraryDownload(registry, name, true);
  const download = database + ".download.tmp";
  await requireRegularFile(download);
  const identity = prepareDatabaseDownload(download);
  if (hasSessions) {
    const directory = await fs.lstat(database + ".sessions.download");
    if (!directory.isDirectory() || directory.isSymbolicLink())
      throw new LibraryStorageError("invalid-path", "待安装的对话目录无效");
  }
  await beforeInstall?.();
  const marker =
    location.layout === "directory" ? await readLibraryMarker(location.root) : undefined;
  if (
    marker &&
    (marker.id !== location.id ||
      marker.name !== location.name ||
      marker.sourceId !== location.sourceId)
  )
    throw new LibraryStorageError("identity-mismatch", "资料库目录身份已变化，未替换原文件");
  const install: DownloadInstall = {
    version: 1,
    id: randomUUID(),
    locationId: location.locationId,
    hadSessions: await exists(sessions),
  };
  const backup = backupDirectory(location, install);
  await writeJsonAtomically(journalPath(database), install);
  try {
    await fs.mkdir(backup, { recursive: true });
    await copyAtomically(database, path.join(backup, location.name));
    if (marker)
      await copyAtomically(
        path.join(location.root, "library.json"),
        path.join(backup, "library.json")
      );
    if (install.hadSessions) await fs.rename(sessions, path.join(backup, "sessions"));
    assertDatabaseSyncLockOwned(database);
    installDatabaseDownload(
      database,
      download,
      sessions,
      hasSessions ? database + ".sessions.download" : undefined
    );
    if (!hasSessions) await fs.mkdir(sessions, { recursive: true });
    if (marker)
      await writeJsonAtomically(path.join(location.root, "library.json"), {
        ...marker,
        sourceId: identity.sourceId,
      });
    assertDatabaseSyncLockOwned(database);
    await registry.commitSyncDownload(name, location.locationId, identity.sourceId, install.id);
  } catch (error) {
    await recoverLibraryDownload(registry, name, true);
    throw error;
  }
  await fs
    .rm(journalPath(database))
    .catch(error => console.warn("[database-sync] 资料库已安装，同步记录等待下次收尾", error));
}
