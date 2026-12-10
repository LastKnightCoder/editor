import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  LibraryDirectoryMarker,
  LibraryLocation,
  LibraryPaths,
  LibraryRegistrySnapshot,
} from "@/commands/contracts/library-storage";
import type { ModelStorageKind } from "@/commands/contracts/model-storage";
import { isMissingFile, LibraryStorageError } from "./error";
import { assertLibraryVolume } from "./platform-directories";
import {
  canonicalDirectory,
  containsPath,
  isAbsoluteDirectory,
  libraryNameKey,
  normalizeLibraryName,
  requireRegularFile,
  writeJsonAtomically,
} from "./files";

interface RegistryDirectories {
  profileDirectory(): string;
  appDirectory(): string;
}

const token = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z\d_-]{1,128}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function parseLibraryLocation(value: unknown): LibraryLocation {
  if (
    !object(value) ||
    !token(value.id) ||
    !token(value.locationId) ||
    typeof value.name !== "string" ||
    normalizeLibraryName(value.name) !== value.name ||
    !isAbsoluteDirectory(value.root) ||
    !["legacy", "directory"].includes(String(value.layout)) ||
    !Array.isArray(value.historicalRoots) ||
    !value.historicalRoots.every(isAbsoluteDirectory) ||
    !object(value.modelDirectories) ||
    Object.entries(value.modelDirectories).some(
      ([kind, directory]) =>
        !["embedding", "transcription"].includes(kind) || !isAbsoluteDirectory(directory)
    ) ||
    (value.sourceId !== undefined && !token(value.sourceId)) ||
    (value.operationId !== undefined && !token(value.operationId)) ||
    (value.syncInstallId !== undefined && !token(value.syncInstallId)) ||
    (value.detached !== undefined && typeof value.detached !== "boolean")
  )
    throw new LibraryStorageError("invalid-registry", "数据库位置登记损坏，请恢复或重新定位");
  return {
    id: value.id,
    name: value.name,
    root: value.root,
    layout: value.layout === "legacy" ? "legacy" : "directory",
    locationId: value.locationId,
    historicalRoots: [...value.historicalRoots],
    modelDirectories: { ...value.modelDirectories },
    ...(value.sourceId === undefined ? {} : { sourceId: value.sourceId }),
    ...(value.operationId === undefined ? {} : { operationId: value.operationId }),
    ...(value.syncInstallId === undefined ? {} : { syncInstallId: value.syncInstallId }),
    ...(value.detached === true ? { detached: true } : {}),
  };
}

function parseRegistry(raw: string): LibraryRegistrySnapshot {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      !object(value) ||
      value.version !== 1 ||
      !Number.isSafeInteger(value.revision) ||
      typeof value.revision !== "number" ||
      value.revision < 0 ||
      !Array.isArray(value.libraries)
    )
      throw new Error("登记格式无效");
    const libraries = value.libraries.map(parseLibraryLocation);
    const names = new Set<string>();
    const ids = new Set<string>();
    for (const library of libraries) {
      if (names.has(libraryNameKey(library.name)) || ids.has(library.id))
        throw new Error("数据库身份重复");
      names.add(libraryNameKey(library.name));
      ids.add(library.id);
      if (
        library.layout === "directory" &&
        libraries.some(
          other =>
            other !== library &&
            other.layout === "directory" &&
            (containsPath(library.root, other.root) || containsPath(other.root, library.root))
        )
      )
        throw new Error("数据库目录重叠");
    }
    return { version: 1, revision: value.revision, libraries };
  } catch (error) {
    if (error instanceof LibraryStorageError && error.code === "invalid-registry") throw error;
    throw new LibraryStorageError("invalid-registry", "数据库位置登记损坏，请恢复或重新定位");
  }
}

export async function readLibraryMarker(root: string): Promise<LibraryDirectoryMarker> {
  await requireRegularFile(path.join(root, "library.json"));
  const value: unknown = JSON.parse(await fs.readFile(path.join(root, "library.json"), "utf8"));
  if (
    !object(value) ||
    value.format !== "tau-library" ||
    value.version !== 1 ||
    !token(value.id) ||
    typeof value.name !== "string" ||
    normalizeLibraryName(value.name) !== value.name ||
    (value.sourceId !== undefined && !token(value.sourceId))
  )
    throw new LibraryStorageError("identity-mismatch", "所选目录不是可识别的数据库目录");
  return {
    format: "tau-library",
    version: 1,
    id: value.id,
    name: value.name,
    ...(value.sourceId === undefined ? {} : { sourceId: value.sourceId }),
  };
}

async function databaseExists(location: LibraryLocation): Promise<boolean> {
  const info = await fs.lstat(path.join(location.root, location.name)).catch(error => {
    if (isMissingFile(error)) return null;
    throw error;
  });
  return Boolean(info);
}

export class LibraryRegistry {
  private loaded?: { filename: string; snapshot: LibraryRegistrySnapshot };
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly directories: RegistryDirectories) {}

  private filename(): string {
    return path.join(this.directories.profileDirectory(), "library-locations.json");
  }

  snapshot(): LibraryRegistrySnapshot {
    const filename = this.filename();
    if (this.loaded?.filename !== filename) {
      let snapshot: LibraryRegistrySnapshot;
      try {
        snapshot = parseRegistry(readFileSync(filename, "utf8"));
      } catch (error) {
        if (!isMissingFile(error)) throw error;
        snapshot = { version: 1, revision: 0, libraries: [] };
      }
      this.loaded = { filename, snapshot };
    }
    return structuredClone(this.loaded.snapshot);
  }

  location(name: string, locationId?: string): LibraryLocation {
    const key = libraryNameKey(name);
    const location = this.snapshot().libraries.find(item => libraryNameKey(item.name) === key);
    if (!location || location.detached)
      throw new LibraryStorageError("not-registered", "请先创建或打开数据库");
    if (locationId !== undefined && location.locationId !== locationId)
      throw new LibraryStorageError("stale-location", "数据库位置已更改，请重新打开后重试");
    return location;
  }

  databasePath(name: string, locationId?: string): string {
    const location = this.location(name, locationId);
    return path.join(location.root, location.name);
  }

  sessionDatabasePath(name: string): string {
    const location = this.location(name);
    return path.join(location.historicalRoots[0] ?? location.root, location.name);
  }

  paths(name: string, locationId?: string): LibraryPaths {
    const location = this.location(name, locationId);
    const base = location.name.replace(/\.db$/, "");
    return {
      location,
      database: path.join(location.root, location.name),
      resources: path.join(location.root, "resources"),
      remoteResources: path.join(location.root, "remote-resources"),
      sessions: path.join(location.root, "sessions", base),
      index: path.join(location.root, "index", base),
      localContent: path.join(location.root, "local-content"),
      collaboration: path.join(location.root, "collaboration"),
      whiteboard: path.join(location.root, "whiteboard-documents"),
      memory: path.join(location.root, "assistant-memory"),
    };
  }

  modelDirectory(name: string, kind: ModelStorageKind, locationId?: string): string {
    return this.modelDirectoryForLocation(this.location(name, locationId), kind);
  }

  defaultModelDirectory(location: LibraryLocation, kind: ModelStorageKind): string {
    return path.join(
      location.layout === "legacy" ? this.directories.profileDirectory() : location.root,
      kind === "embedding" ? "embedding-models" : "models"
    );
  }

  legacyRuntimeDirectory(location: LibraryLocation): string | undefined {
    return location.layout === "legacy"
      ? path.join(this.directories.profileDirectory(), "bin")
      : undefined;
  }

  modelDirectoryForLocation(location: LibraryLocation, kind: ModelStorageKind): string {
    if (!["embedding", "transcription"].includes(kind))
      throw new LibraryStorageError("invalid-path", "模型类型无效");
    return location.modelDirectories[kind] ?? this.defaultModelDirectory(location, kind);
  }

  private transact<T>(operation: (snapshot: LibraryRegistrySnapshot) => Promise<T>): Promise<T> {
    const result = this.pending.then(async () => {
      const snapshot = this.snapshot();
      const before = JSON.stringify(snapshot);
      const value = await operation(snapshot);
      if (before !== JSON.stringify(snapshot)) {
        snapshot.revision += 1;
        const filename = this.filename();
        await writeJsonAtomically(filename, snapshot);
        this.loaded = { filename, snapshot };
      }
      return structuredClone(value);
    });
    this.pending = result.catch(() => undefined);
    return result;
  }

  registerLegacy(
    names: Array<
      | string
      | {
          name: string;
          sourceId?: string;
          modelDirectories?: Partial<Record<ModelStorageKind, string>>;
        }
    >,
    options: { allowMissing?: boolean } = {}
  ): Promise<LibraryRegistrySnapshot> {
    return this.transact(async snapshot => {
      const root = await canonicalDirectory(this.directories.appDirectory());
      for (const value of names) {
        const name = normalizeLibraryName(typeof value === "string" ? value : value.name);
        const sourceId = typeof value === "string" ? undefined : value.sourceId;
        const modelDirectories = typeof value === "string" ? {} : (value.modelDirectories ?? {});
        if (
          Object.entries(modelDirectories).some(
            ([kind, directory]) =>
              !["embedding", "transcription"].includes(kind) || !isAbsoluteDirectory(directory)
          )
        )
          throw new LibraryStorageError(
            "invalid-registry",
            "已有模型目录配置无法确认，未更改原配置"
          );
        if (sourceId !== undefined && !token(sourceId))
          throw new LibraryStorageError("identity-mismatch", "旧资料库来源身份无效");
        const existing = snapshot.libraries.find(
          item => libraryNameKey(item.name) === libraryNameKey(name)
        );
        if (existing) {
          if (
            existing.layout === "legacy" &&
            sourceId &&
            existing.sourceId &&
            existing.sourceId !== sourceId
          )
            throw new LibraryStorageError(
              "identity-mismatch",
              "原位置的数据库来源已变化，请重新定位"
            );
          if (existing.layout === "legacy" && sourceId) existing.sourceId = sourceId;
          continue;
        }
        try {
          await requireRegularFile(path.join(root, name));
        } catch (error) {
          if (
            !options.allowMissing ||
            !(error instanceof LibraryStorageError) ||
            error.code !== "unavailable"
          )
            throw error;
        }
        snapshot.libraries.push({
          id: randomUUID(),
          name,
          root,
          layout: "legacy",
          locationId: randomUUID(),
          historicalRoots: [],
          modelDirectories: { ...modelDirectories },
          ...(sourceId === undefined ? {} : { sourceId }),
        });
      }
      return snapshot;
    });
  }

  commitSyncDownload(
    name: string,
    locationId: string,
    sourceId: string,
    installId: string
  ): Promise<void> {
    return this.transact(async snapshot => {
      if (!token(sourceId) || !token(installId))
        throw new LibraryStorageError("identity-mismatch", "下载资料库的来源身份无效");
      const location = snapshot.libraries.find(
        item => libraryNameKey(item.name) === libraryNameKey(name)
      );
      if (!location || location.detached || location.locationId !== locationId)
        throw new LibraryStorageError("stale-location", "数据库位置已更改，请重新打开后重试");
      location.sourceId = sourceId;
      location.syncInstallId = installId;
    });
  }

  async inspectDirectory(root: string): Promise<{ root: string; marker: LibraryDirectoryMarker }> {
    if (!isAbsoluteDirectory(root))
      throw new LibraryStorageError("invalid-path", "请选择绝对目录路径");
    const selected = await fs.lstat(root);
    if (!selected.isDirectory() || selected.isSymbolicLink())
      throw new LibraryStorageError("invalid-path", "请选择普通数据库目录");
    const directory = await canonicalDirectory(root);
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new LibraryStorageError("invalid-path", "请选择普通数据库目录");
    const marker = await readLibraryMarker(directory);
    await requireRegularFile(path.join(directory, marker.name));
    return { root: directory, marker };
  }

  private async assertSeparateRoot(
    root: string,
    libraries: LibraryLocation[],
    exceptId?: string
  ): Promise<void> {
    const profile = await canonicalDirectory(this.directories.profileDirectory());
    const app = await canonicalDirectory(this.directories.appDirectory());
    if (containsPath(profile, root) || containsPath(root, profile))
      throw new LibraryStorageError("invalid-path", "数据库目录不能与应用配置目录重叠");
    if (
      containsPath(root, app) ||
      (containsPath(app, root) && !containsPath(path.join(app, "libraries"), root))
    )
      throw new LibraryStorageError("invalid-path", "请选择独立目录或应用的 libraries 目录");
    for (const library of libraries) {
      if (library.id === exceptId || library.layout === "legacy") continue;
      const other = await canonicalDirectory(library.root);
      if (containsPath(other, root) || containsPath(root, other))
        throw new LibraryStorageError("conflict", "数据库目录不能与其他数据库互相包含");
    }
  }

  async validateTarget(target: string, exceptId?: string): Promise<string> {
    if (!isAbsoluteDirectory(target))
      throw new LibraryStorageError("invalid-path", "请选择绝对数据库目录路径");
    await assertLibraryVolume(target);
    const root = await canonicalDirectory(target);
    if (path.dirname(root) === root)
      throw new LibraryStorageError("invalid-path", "请选择数据库专用目录，不能直接使用磁盘根目录");
    await this.assertSeparateRoot(root, this.snapshot().libraries, exceptId);
    return root;
  }

  /** 原数据库文件已不在的登记才能被新库替换；文件还在时应走重新定位或迁移。 */
  async replaceableLocation(name: string, locationId: string): Promise<LibraryLocation> {
    const location = this.location(name, locationId);
    if (await databaseExists(location))
      throw new LibraryStorageError("conflict", "原数据库仍可访问，不能被新数据库替换");
    return location;
  }

  registerDirectory(
    root: string,
    operationId?: string,
    replaces?: { name: string; locationId: string }
  ): Promise<LibraryLocation> {
    return this.transact(async snapshot => {
      if (operationId !== undefined && !token(operationId))
        throw new LibraryStorageError("invalid-path", "数据库操作标识无效");
      const inspected = await this.inspectDirectory(root);
      if (replaces) {
        const index = snapshot.libraries.findIndex(
          item =>
            !item.detached &&
            libraryNameKey(item.name) === libraryNameKey(replaces.name) &&
            item.locationId === replaces.locationId
        );
        if (index < 0)
          throw new LibraryStorageError("stale-location", "数据库位置已经改变，请刷新后重试");
        const replaced = snapshot.libraries[index];
        // 同名重建在原位置时，新库已经发布到旧路径上，不能再当作旧库还在。
        if (
          path.join(replaced.root, replaced.name) !==
            path.join(inspected.root, inspected.marker.name) &&
          (await databaseExists(replaced))
        )
          throw new LibraryStorageError("conflict", "原数据库仍可访问，不能被新数据库替换");
        snapshot.libraries.splice(index, 1);
      }
      const existing = snapshot.libraries.find(
        item =>
          item.id === inspected.marker.id ||
          libraryNameKey(item.name) === libraryNameKey(inspected.marker.name)
      );
      if (existing) {
        if (
          existing.id === inspected.marker.id &&
          existing.root === inspected.root &&
          existing.name === inspected.marker.name &&
          existing.sourceId === inspected.marker.sourceId
        ) {
          delete existing.detached;
          return existing;
        }
        throw new LibraryStorageError("conflict", "已有同名数据库或另一位置的同一数据库");
      }
      await this.assertSeparateRoot(inspected.root, snapshot.libraries);
      const location: LibraryLocation = {
        id: inspected.marker.id,
        name: inspected.marker.name,
        ...(inspected.marker.sourceId === undefined ? {} : { sourceId: inspected.marker.sourceId }),
        root: inspected.root,
        layout: "directory",
        locationId: randomUUID(),
        historicalRoots: [],
        modelDirectories: {},
        ...(operationId === undefined ? {} : { operationId }),
      };
      snapshot.libraries.push(location);
      return location;
    });
  }

  commitMove(
    name: string,
    expectedLocationId: string,
    target: string,
    operationId: string,
    requireUnavailableSource = false
  ): Promise<LibraryLocation> {
    return this.transact(async snapshot => {
      if (!token(operationId)) throw new LibraryStorageError("invalid-path", "数据库操作标识无效");
      const location = snapshot.libraries.find(
        item => libraryNameKey(item.name) === libraryNameKey(name)
      );
      if (!location) throw new LibraryStorageError("not-registered", "数据库尚未登记");
      const inspected = await this.inspectDirectory(target);
      if (
        inspected.marker.id !== location.id ||
        inspected.marker.name !== location.name ||
        inspected.marker.sourceId !== location.sourceId
      )
        throw new LibraryStorageError("identity-mismatch", "候选目录不属于本次迁移的数据库");
      if (location.operationId === operationId && location.root === inspected.root) return location;
      if (location.locationId !== expectedLocationId)
        throw new LibraryStorageError("stale-location", "数据库位置已更改，不能提交旧迁移");
      if (requireUnavailableSource) {
        if (location.layout !== "directory")
          throw new LibraryStorageError(
            "invalid-path",
            "旧共享布局需要先按库提取，不能直接重新定位"
          );
        if (await databaseExists(location))
          throw new LibraryStorageError("conflict", "原数据库仍可访问，请使用迁移功能更改位置");
      }
      if (
        location.root === inspected.root ||
        (location.layout === "directory" &&
          (containsPath(location.root, inspected.root) ||
            containsPath(inspected.root, location.root)))
      )
        throw new LibraryStorageError("invalid-path", "新旧数据库目录不能相同或互相包含");
      await this.assertSeparateRoot(inspected.root, snapshot.libraries, location.id);
      const previousRoot = location.root;
      location.root = inspected.root;
      location.layout = "directory";
      location.locationId = randomUUID();
      location.operationId = operationId;
      location.historicalRoots = [...new Set([...location.historicalRoots, previousRoot])];
      for (const kind of ["embedding", "transcription"] as const) {
        const directory = location.modelDirectories[kind];
        if (directory && containsPath(previousRoot, directory))
          location.modelDirectories[kind] = path.join(
            inspected.root,
            path.relative(previousRoot, directory)
          );
      }
      return location;
    });
  }

  detach(name: string, locationId: string): Promise<void> {
    return this.transact(async snapshot => {
      const location = snapshot.libraries.find(
        item => libraryNameKey(item.name) === libraryNameKey(name)
      );
      if (!location) throw new LibraryStorageError("not-registered", "数据库尚未登记");
      if (location.locationId !== locationId)
        throw new LibraryStorageError("stale-location", "数据库位置已经改变，请刷新后重试");
      location.detached = true;
    });
  }

  setModelDirectory(
    name: string,
    locationId: string,
    kind: ModelStorageKind,
    expectedOverride: string | null,
    target: string | null
  ): Promise<LibraryLocation> {
    return this.transact(async snapshot => {
      if (!["embedding", "transcription"].includes(kind))
        throw new LibraryStorageError("invalid-path", "模型类型无效");
      const location = snapshot.libraries.find(
        item => libraryNameKey(item.name) === libraryNameKey(name)
      );
      if (!location) throw new LibraryStorageError("not-registered", "数据库尚未登记");
      if (location.locationId !== locationId)
        throw new LibraryStorageError("stale-location", "数据库位置已更改，请重新打开后重试");
      if ((location.modelDirectories[kind] ?? null) !== expectedOverride)
        throw new LibraryStorageError("source-changed", "模型位置设置已更改，请刷新后重试");
      const directory = await this.validateModelTarget(name, locationId, kind, target, snapshot);
      if (target === null) delete location.modelDirectories[kind];
      else location.modelDirectories[kind] = directory;
      return location;
    });
  }

  async validateModelTarget(
    name: string,
    locationId: string,
    kind: ModelStorageKind,
    target: string | null,
    snapshot = this.snapshot()
  ): Promise<string> {
    if (!["embedding", "transcription"].includes(kind))
      throw new LibraryStorageError("invalid-path", "模型类型无效");
    const location = snapshot.libraries.find(
      item => libraryNameKey(item.name) === libraryNameKey(name)
    );
    if (!location || location.detached)
      throw new LibraryStorageError("not-registered", "数据库尚未登记");
    if (location.locationId !== locationId)
      throw new LibraryStorageError("stale-location", "数据库位置已更改，请重新打开后重试");
    const selected = target ?? this.defaultModelDirectory(location, kind);
    if (!isAbsoluteDirectory(selected))
      throw new LibraryStorageError("invalid-path", "请选择绝对模型目录路径");
    const info = await fs.lstat(selected).catch(error => {
      if (target === null && isMissingFile(error)) return null;
      throw error;
    });
    if (info && (!info.isDirectory() || info.isSymbolicLink()))
      throw new LibraryStorageError("invalid-path", "请选择普通模型目录");
    const directory = await canonicalDirectory(selected);
    for (const library of snapshot.libraries) {
      const root = await canonicalDirectory(library.root);
      if (
        containsPath(directory, root) ||
        (library.id !== location.id && library.layout !== "legacy" && containsPath(root, directory))
      )
        throw new LibraryStorageError("conflict", "模型目录不能包含数据库或位于其他数据库内");
      for (const otherKind of ["embedding", "transcription"] as const) {
        if (library.id === location.id && otherKind === kind) continue;
        const configured = this.modelDirectoryForLocation(library, otherKind);
        const other = await canonicalDirectory(configured).catch(() => path.resolve(configured));
        if (
          path.relative(directory, other) !== "" &&
          (containsPath(directory, other) || containsPath(other, directory))
        )
          throw new LibraryStorageError(
            library.id === location.id ? "invalid-path" : "conflict",
            "模型目录不能与其他模型目录互相包含"
          );
      }
    }
    return directory;
  }
}
