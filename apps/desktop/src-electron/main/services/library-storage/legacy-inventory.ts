import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { resolveLibraryResourcePath } from "@tau/shared/resource-path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { containsPath, writeJsonAtomically } from "./files";
import { isMissingFile, LibraryStorageError } from "./error";
import {
  extractLegacyLibraryState,
  legacyLibraryScope,
  type LegacyLibraryScope,
} from "./legacy-state";
import { collectLibraryResourceReferences, libraryStateDatabases } from "./resource-references";
import { collectLibraryTree, type LibraryTree } from "./tree";
import { canonicalContractJson } from "@tau/db-schema/content-contracts";
import type { VideoRef } from "@tau/plugins";

const states = libraryStateDatabases;
const caches = [
  "remote_local_map.json",
  "remote-image-cache.json",
  "remote-audio-cache.json",
  "remote-video-cache.json",
  "online-video-cache.json",
];
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export interface LegacyLibraryInventory {
  tree: LibraryTree;
  cacheFiles: Record<string, unknown>;
  missing: string[];
  references: number;
}
export interface LegacyInventoryOptions {
  recoveryCacheFiles?: readonly string[];
  videoCacheId?(target: { providerId: string; ref: VideoRef }): Promise<string>;
}

/** 旧混存目录只选本库引用闭包，不以缓存开关、文件名猜测或全池复制替代归属。 */
export async function collectLegacyLibraryInventory(
  location: LibraryLocation,
  options: LegacyInventoryOptions = {}
): Promise<LegacyLibraryInventory> {
  if (location.layout !== "legacy")
    throw new LibraryStorageError("invalid-path", "只有旧共享目录需要提取");
  const references = await collectLibraryResourceReferences(location);
  const recoveryFiles: string[] = [];
  for (const relative of options.recoveryCacheFiles ?? []) {
    if (!/^cache\/content-edit\/(?:proposals|checkpoints)\/[A-Za-z\d_.-]+\.json$/.test(relative))
      throw new Error("审阅恢复材料路径无效");
    const filename = path.join(location.root, relative);
    const info = await fs.lstat(filename).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink() || (await fs.realpath(filename)) !== filename)
      throw new Error("审阅恢复材料不是普通文件，原数据已保留");
    references.add(JSON.parse(await fs.readFile(filename, "utf8")));
    recoveryFiles.push(relative);
  }
  const tree: LibraryTree = { directories: [""], files: [] };
  const files = new Set<string>();
  const directories = new Set([""]);
  const missing = new Set<string>();
  const cacheFiles: Record<string, unknown> = {};
  const filenameFor = (value: string) =>
    resolveLibraryResourcePath(value, {
      directory: location.root,
      locationId: location.locationId,
      home: os.homedir(),
      historicalDirectories: location.historicalRoots,
    });
  const add = async (relative: string, required = false): Promise<boolean> => {
    const filename = path.resolve(location.root, relative);
    if (!relative || !containsPath(location.root, filename))
      throw new Error("资源清单超出原数据库目录");
    const info = await fs.lstat(filename).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!info) {
      if (required) missing.add(relative);
      return false;
    }
    if (info.isSymbolicLink() || (await fs.realpath(filename)) !== filename)
      throw new Error("资源包含链接，未提交迁移");
    if (info.isDirectory()) {
      const nested = await collectLibraryTree(filename);
      for (const directory of nested.directories) directories.add(path.join(relative, directory));
      for (const file of nested.files)
        if (!files.has(path.join(relative, file.relative))) {
          files.add(path.join(relative, file.relative));
          tree.files.push({ ...file, relative: path.join(relative, file.relative) });
        }
    } else if (info.isFile()) {
      if (!files.has(relative)) {
        files.add(relative);
        tree.files.push({
          relative,
          size: info.size,
          mode: info.mode & 0o777,
          atimeMs: info.atimeMs,
          mtimeMs: info.mtimeMs,
          identity: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":"),
        });
      }
    } else throw new Error("资源包含特殊文件，未提交迁移");
    for (let parent = path.dirname(relative); parent !== "."; parent = path.dirname(parent))
      directories.add(parent);
    return true;
  };
  const addDatabase = async (relative: string) => {
    if (!(await add(relative))) return false;
    await add(relative + "-wal");
    // SHM 由目标 SQLite 重建，不能把源连接锁搬过去。
    return true;
  };
  await addDatabase(location.name);
  for (const relative of recoveryFiles) await add(path.normalize(relative), true);
  for (const relative of states) {
    await addDatabase(path.normalize(relative));
  }
  const base = location.name.replace(/\.db$/, "");
  for (const relative of [
    path.join("sessions", base),
    path.join("pdf-thumbnails", base),
    path.join("index", base),
    path.join("vibe-learning", base),
  ])
    await add(relative);
  for (const directory of Object.values(location.modelDirectories)) {
    if (!containsPath(location.root, directory)) continue;
    const relative = path.relative(location.root, directory);
    if (!relative) throw new Error("模型目录与旧共享根重叠，必须先为模型选择独立位置");
    await add(relative, true);
  }
  const memory = "assistant-memory";
  const memoryNames = new Set(
    [location.name, base]
      .flatMap(name => [name, name + "\0" + location.sourceId])
      .map(name => createHash("sha256").update(name).digest("hex") + ".sqlite")
  );
  for (const name of memoryNames) await addDatabase(path.join(memory, name));

  const managed = (value: string): string | null => {
    const filename = filenameFor(value);
    if (!path.isAbsolute(filename) || !containsPath(location.root, filename)) return null;
    const relative = path.relative(location.root, filename);
    return /^(resources|remote-resources|remote-video-cache|online-video-cache|collaboration[\\/]assets|whiteboard-documents[\\/]assets|local-content[\\/]assets)[\\/]/.test(
      relative
    )
      ? relative
      : null;
  };
  const direct = new Set<string>();
  for (const value of references.values) {
    const relative = managed(value);
    if (relative) direct.add(relative);
  }
  for (const relative of direct) await add(relative, true);
  for (const relative of caches) {
    if (!(await add(relative))) continue;
    const raw: unknown = JSON.parse(await fs.readFile(path.join(location.root, relative), "utf8"));
    if (!object(raw)) throw new Error("旧缓存映射格式无法确认");
    if (relative === "remote_local_map.json") {
      const selected: Record<string, string> = {};
      for (const [url, local] of Object.entries(raw)) {
        if (typeof local !== "string") throw new Error("旧远程缓存映射包含无效路径");
        const managedFile = managed(local);
        if (!managedFile || !(references.values.has(url) || direct.has(managedFile))) continue;
        if (await add(managedFile)) {
          selected[url] = local;
          direct.add(managedFile);
        }
      }
      cacheFiles[relative] = selected;
    } else {
      const entries = relative === "online-video-cache.json" ? raw : raw.entries;
      if (!object(entries)) throw new Error("旧媒体缓存索引格式无法确认");
      const selected: Record<string, unknown> = {};
      const onlineIds = new Set<string>();
      if (relative === "online-video-cache.json") {
        for (const target of references.onlineVideos.values()) {
          const candidates = Object.entries(entries).filter(
            ([, entry]) => object(entry) && entry.providerId === target.providerId
          );
          if (!candidates.length) continue;
          if (candidates.some(([, entry]) => object(entry) && entry.ref === undefined)) {
            if (!options.videoCacheId)
              throw new Error(
                "旧在线视频缓存缺少来源映射，需要视频提供方确认缓存身份后重试，原文件已保留"
              );
            const id = await options.videoCacheId(target);
            if (typeof id !== "string" || !id)
              throw new Error("视频提供方未返回缓存身份，未提交迁移");
            onlineIds.add(id);
          }
          for (const [id, entry] of candidates)
            if (
              object(entry) &&
              object(entry.ref) &&
              canonicalContractJson(entry.ref) === canonicalContractJson(target.ref)
            )
              onlineIds.add(id);
        }
      }
      for (const [key, entry] of Object.entries(entries)) {
        if (!object(entry) || typeof entry.localPath !== "string")
          throw new Error("旧媒体缓存条目缺少文件路径");
        const managedFile = managed(entry.localPath);
        if (
          !managedFile ||
          !(
            (typeof entry.url === "string" && references.values.has(entry.url)) ||
            direct.has(managedFile) ||
            onlineIds.has(key)
          )
        )
          continue;
        if (await add(managedFile)) selected[key] = entry;
      }
      cacheFiles[relative] =
        relative === "online-video-cache.json" ? selected : { ...raw, entries: selected };
    }
  }
  // 与原生目录遍历同序，确保完整候选的严格清单对账可复用。
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  tree.directories = [...directories].sort(order);
  tree.files.sort((a, b) => order(a.relative, b.relative));
  console.info("[LibraryStorage] 旧共享资源清单完成", {
    database: location.name,
    files: tree.files.length,
    references: references.values.size,
    missing: missing.size,
    totalBytes: tree.files.reduce((sum, file) => sum + file.size, 0),
  });
  return { tree, cacheFiles, missing: [...missing].sort(), references: references.values.size };
}

/** 源清单已验证后，只在候选中裁剪混存状态；源文件一律留给其他库和重试使用。 */
export async function adaptLegacyLibraryCandidate(
  location: LibraryLocation,
  candidate: string,
  options: LegacyInventoryOptions = {}
): Promise<void> {
  if (containsPath(location.root, candidate) || containsPath(candidate, location.root))
    throw new Error("提取必须使用独立候选目录");
  const main = new Database(path.join(candidate, location.name), {
    readonly: true,
    fileMustExist: true,
  });
  let scope: LegacyLibraryScope;
  try {
    scope = legacyLibraryScope(main, location);
  } finally {
    main.close();
  }
  for (const relative of states) {
    const filename = path.join(candidate, relative);
    const exists = await fs.lstat(filename).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (!exists) continue;
    const db = new Database(filename, { fileMustExist: true });
    try {
      extractLegacyLibraryState(db, scope);
      db.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  }
  const inventory = await collectLegacyLibraryInventory(location, options);
  if (inventory.missing.length)
    throw new Error(`原库存在 ${inventory.missing.length} 个不可读取的托管资源，请恢复文件后重试`);
  for (const [relative, value] of Object.entries(inventory.cacheFiles))
    await writeJsonAtomically(path.join(candidate, relative), value);
  await writeJsonAtomically(path.join(candidate, "library.json"), {
    format: "tau-library",
    version: 1,
    id: location.id,
    name: location.name,
    sourceId: location.sourceId,
  });
}
