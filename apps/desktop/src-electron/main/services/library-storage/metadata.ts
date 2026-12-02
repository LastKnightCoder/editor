import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import Database from "better-sqlite3";
import { resolveLibraryResourcePath, toLibraryResourceReference } from "@tau/shared/resource-path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { isMissingFile, LibraryStorageError } from "./error";
import { canonicalDirectory, containsPath, requireRegularFile, writeJsonAtomically } from "./files";

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export interface LibraryMetadataReceipt {
  jsonFiles: Array<{ relative: string; changedPaths: number }>;
  stateDatabases: Array<{ relative: string; changedPaths: number }>;
}

export async function adaptLibraryMetadata(
  location: LibraryLocation,
  candidate: string,
  target: string
): Promise<LibraryMetadataReceipt> {
  const sourceRoot = await canonicalDirectory(location.root);
  const candidateRoot = await canonicalDirectory(candidate);
  if (containsPath(sourceRoot, candidateRoot) || containsPath(candidateRoot, sourceRoot))
    throw new LibraryStorageError("invalid-path", "元数据适配只能在独立的迁移副本中执行");
  const receipt: LibraryMetadataReceipt = { jsonFiles: [], stateDatabases: [] };
  const rebase = (value: string) => {
    const resolved = resolveLibraryResourcePath(value, {
      directory: target,
      home: process.env.HOME || os.homedir(),
      locationId: location.locationId,
      historicalDirectories: [location.root, ...location.historicalRoots],
    });
    return containsPath(target, resolved) ? resolved : value;
  };
  const mapStrings = (value: unknown): { value: Record<string, string>; changed: number } => {
    if (!object(value) || Object.values(value).some(item => typeof item !== "string"))
      throw new LibraryStorageError("io", "本机资源映射格式无法确认，未提交迁移");
    const entries: Array<[string, string]> = [];
    let changed = 0;
    for (const [key, raw] of Object.entries(value)) {
      if (typeof raw !== "string") throw new LibraryStorageError("io", "资源路径类型无效");
      const next = rebase(raw);
      entries.push([key, next]);
      if (next !== raw) changed++;
    }
    return { value: Object.fromEntries(entries), changed };
  };

  for (const relative of [
    "remote_local_map.json",
    "git-cache-directories.json",
    "remote-image-cache.json",
    "remote-audio-cache.json",
    "remote-video-cache.json",
    "online-video-cache.json",
  ]) {
    const filename = path.join(candidate, relative);
    const info = await fs.lstat(filename).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!info) continue;
    await requireRegularFile(filename);
    const raw: unknown = JSON.parse(await fs.readFile(filename, "utf8"));
    if (!object(raw)) throw new LibraryStorageError("io", "本机缓存索引格式无法确认，未提交迁移");
    let changed = 0;
    let result: Record<string, unknown>;
    if (relative === "remote_local_map.json" || relative === "git-cache-directories.json") {
      const mapped = mapStrings(raw);
      result = mapped.value;
      changed = mapped.changed;
    } else {
      const entries = relative === "online-video-cache.json" ? raw : raw.entries;
      if (!object(entries))
        throw new LibraryStorageError("io", "本机缓存条目格式无法确认，未提交迁移");
      for (const entry of Object.values(entries)) {
        if (!object(entry) || typeof entry.localPath !== "string")
          throw new LibraryStorageError("io", "本机缓存缺少文件路径，未提交迁移");
        const mapped = rebase(entry.localPath);
        if (mapped !== entry.localPath) {
          entry.localPath = mapped;
          changed++;
        }
      }
      result = raw;
    }
    if (changed) await writeJsonAtomically(filename, result);
    receipt.jsonFiles.push({ relative, changedPaths: changed });
    console.info("[LibraryStorage] 缓存路径适配完成", { relative, changedPaths: changed });
  }

  for (const relative of [
    location.name,
    "local-content/content.db",
    "collaboration/collaboration.db",
    "whiteboard-documents/state.db",
  ]) {
    const filename = path.join(candidate, relative);
    const info = await fs.lstat(filename).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!info) continue;
    await requireRegularFile(filename);
    const db = new Database(filename, { fileMustExist: true });
    let changed = 0;
    try {
      db.transaction(() => {
        const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
        if (relative === location.name && exists.get("pdfs")) {
          const update = db.prepare("UPDATE pdfs SET file_path=? WHERE id=? AND file_path=?");
          const pdfs = db
            .prepare("SELECT id,file_path FROM pdfs WHERE file_path IS NOT NULL AND file_path!=''")
            .all() as Array<{ id: number; file_path: string }>;
          for (const pdf of pdfs) {
            const mapped = rebase(pdf.file_path);
            if (!containsPath(target, mapped)) continue;
            const reference = toLibraryResourceReference(mapped, target);
            if (reference !== pdf.file_path) {
              update.run(reference, pdf.id, pdf.file_path);
              changed++;
            }
          }
        }
        if (exists.get("resources")) {
          const update = db.prepare("UPDATE resources SET path=? WHERE id=? AND path=?");
          const select = db.prepare(
            "SELECT id,path FROM resources WHERE (@after IS NULL OR id>@after) ORDER BY id LIMIT 256"
          );
          let after: string | null = null;
          for (;;) {
            const resources = select.all({ after }) as Array<{ id: string; path: string }>;
            if (!resources.length) break;
            for (const resource of resources) {
              const mapped = rebase(resource.path);
              if (mapped !== resource.path) {
                update.run(mapped, resource.id, resource.path);
                changed++;
              }
            }
            after = resources[resources.length - 1].id;
          }
        }
        if (exists.get("settings")) {
          const update = db.prepare("UPDATE settings SET value=? WHERE key=?");
          const entries = db
            .prepare("SELECT key,value FROM settings WHERE key LIKE 'owner-images:%'")
            .all() as Array<{ key: string; value: string }>;
          for (const entry of entries) {
            const mapped = mapStrings(JSON.parse(entry.value));
            if (mapped.changed) {
              update.run(JSON.stringify(mapped.value), entry.key);
              changed += mapped.changed;
            }
          }
        }
      }).immediate();
      if (db.pragma("quick_check", { simple: true }) !== "ok")
        throw new LibraryStorageError("io", "本机状态库适配后未通过完整性检查");
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    receipt.stateDatabases.push({ relative, changedPaths: changed });
    console.info("[LibraryStorage] 状态库路径适配完成", { relative, changedPaths: changed });
  }
  return receipt;
}
