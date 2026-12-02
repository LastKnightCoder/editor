import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import type {
  ModelStorageApplied,
  ModelStorageChange,
  ModelStorageInspection,
  ModelStorageKind,
  ModelStorageSnapshot,
} from "@/commands/contracts/model-storage";
import type { ModelStorage, ModelStoragePersistence, StorageHooks } from "./model-storage";
import type { LibraryRegistry } from "./library-storage/registry";
import type { LibraryExecutionContext } from "./library-storage/context";
import { canonicalDirectory } from "./model-storage-migration";
import { ModelStorageError } from "./model-storage-error";
import fs from "node:fs/promises";
import { RuntimeAssets } from "./runtime-assets";
import { containsPath } from "./library-storage/files";

interface Dependencies {
  registry: LibraryRegistry;
  execution: LibraryExecutionContext;
  create(location: LibraryLocation, persistence: ModelStoragePersistence): ModelStorage;
}

export class LibraryModelStorage {
  private readonly storages = new Map<string, ModelStorage>();
  private readonly users = new Map<string, number>();
  private readonly changing = new Set<string>();
  private readonly activeDirectories = new AsyncLocalStorage<
    Partial<Record<ModelStorageKind, string>>
  >();
  private readonly writeOwner = new AsyncLocalStorage<ReadonlySet<string>>();
  private hooks: StorageHooks = {};
  private readonly runtimes: RuntimeAssets;

  constructor(private readonly deps: Dependencies) {
    this.runtimes = new RuntimeAssets(deps.registry);
  }

  setHooks(hooks: StorageHooks): void {
    this.hooks = hooks;
    for (const storage of this.storages.values()) storage.setHooks(hooks);
  }

  assertIdle(): void {
    if (this.users.size || this.changing.size)
      throw new ModelStorageError("busy", "模型仍在下载、使用或更改，请结束任务后再迁移数据库");
  }

  private storage(): ModelStorage {
    const location = this.deps.execution.paths().location;
    let storage = this.storages.get(location.locationId);
    if (!storage) {
      storage = this.deps.create(location, {
        validateTarget: async (kind, target) => {
          await this.deps.registry.validateModelTarget(
            location.name,
            location.locationId,
            kind,
            target
          );
        },
        directory: kind =>
          this.deps.registry.modelDirectory(location.name, kind, location.locationId),
        commit: async (kind, target) => {
          const current = this.deps.registry.location(location.name, location.locationId);
          await this.deps.registry.setModelDirectory(
            location.name,
            location.locationId,
            kind,
            current.modelDirectories[kind] ?? null,
            target
          );
        },
        canCleanupSource: (_kind, directory) =>
          !this.deps.registry
            .snapshot()
            .libraries.some(other =>
              (["embedding", "transcription"] as const).some(
                kind =>
                  containsPath(
                    directory,
                    this.deps.registry.modelDirectoryForLocation(other, kind)
                  ) ||
                  containsPath(this.deps.registry.modelDirectoryForLocation(other, kind), directory)
              )
            ),
        prepareAssets: (kind, source, target, mode, report) =>
          kind === "transcription"
            ? this.runtimes.prepare(location, source, target, mode, report)
            : Promise.resolve(undefined),
      });
      storage.setHooks(this.hooks);
      this.storages.set(location.locationId, storage);
    }
    return storage;
  }

  directory(kind: ModelStorageKind): string {
    return this.activeDirectories.getStore()?.[kind] ?? this.storage().directory(kind);
  }
  runtimeDirectory(): string {
    return this.runtimes.directory(this.directory("transcription"));
  }
  runtimeFile(id: string, executable: string): string {
    return this.runtimes.executable(
      this.deps.execution.paths().location,
      this.directory("transcription"),
      id,
      executable
    );
  }
  async assertModelRemovable(kind: ModelStorageKind): Promise<void> {
    const location = this.deps.execution.paths().location;
    const directory = await canonicalDirectory(this.directory(kind));
    for (const other of this.deps.registry.snapshot().libraries)
      for (const otherKind of ["embedding", "transcription"] as const) {
        if (other.id === location.id && otherKind === kind) continue;
        const configured = this.deps.registry.modelDirectoryForLocation(other, otherKind);
        const root = await canonicalDirectory(configured);
        if (containsPath(directory, root) || containsPath(root, directory))
          throw new ModelStorageError("busy", "其他模型配置仍引用此目录，未删除共享权重");
      }
  }
  installRuntime(id: string, directory: string): Promise<string> {
    const location = this.deps.execution.paths().location;
    return this.use("transcription", target =>
      this.runtimes.installPrepared(location, target, id, directory)
    );
  }
  async removeRuntime(id: string): Promise<boolean> {
    const location = this.deps.execution.paths().location;
    return this.exclusive("transcription", () =>
      this.runtimes.remove(location, this.directory("transcription"), id)
    );
  }

  isChanging(kind: ModelStorageKind): boolean {
    const location = this.deps.execution.optionalPaths();
    return location
      ? this.storage().isChanging(kind) || this.changing.has(path.resolve(this.directory(kind)))
      : this.changing.size > 0;
  }

  private async leaseRoots(
    kind: ModelStorageKind,
    directory = this.directory(kind)
  ): Promise<string[]> {
    const roots = [directory];
    if (kind === "transcription") {
      const location = this.deps.execution.paths().location;
      roots.push(this.deps.registry.defaultModelDirectory(location, kind));
      const legacy = this.deps.registry.legacyRuntimeDirectory(location);
      if (legacy) roots.push(legacy);
    }
    return [
      ...new Set(
        await Promise.all(
          roots.map(root => canonicalDirectory(root).catch(() => path.resolve(root)))
        )
      ),
    ];
  }

  async use<T>(
    kind: ModelStorageKind,
    run: (directory: string) => Promise<T>,
    override?: string
  ): Promise<T> {
    const directory = override ?? this.directory(kind);
    const roots = await this.leaseRoots(kind, directory);
    if (roots.some(root => this.changing.has(root) && !this.writeOwner.getStore()?.has(root)))
      throw new ModelStorageError("busy", "模型目录正在更改");
    for (const root of roots) this.users.set(root, (this.users.get(root) ?? 0) + 1);
    try {
      return await this.activeDirectories.run(
        { ...this.activeDirectories.getStore(), [kind]: directory },
        () => run(directory)
      );
    } finally {
      for (const root of roots) {
        const count = (this.users.get(root) ?? 1) - 1;
        if (count) this.users.set(root, count);
        else this.users.delete(root);
      }
    }
  }

  async exclusive<T>(kind: ModelStorageKind, operation: () => Promise<T>): Promise<T> {
    const roots = await this.leaseRoots(kind);
    if (roots.some(root => this.users.has(root) || this.changing.has(root)))
      throw new ModelStorageError("busy", "模型目录仍在使用，不能删除或替换");
    for (const root of roots) this.changing.add(root);
    try {
      return await this.writeOwner.run(new Set(roots), operation);
    } finally {
      for (const root of roots) this.changing.delete(root);
    }
  }

  async snapshot(kind: ModelStorageKind): Promise<ModelStorageSnapshot> {
    const location = this.deps.execution.paths().location;
    const value = await this.storage().snapshot(kind);
    const canonical = await canonicalDirectory(value.directory);
    let runtimeBytes = 0;
    if (kind === "transcription")
      runtimeBytes = await this.runtimes.bytes(location, value.directory).catch(() => 0);
    const entry = await fs.stat(value.directory).catch(() => null);
    const defaultParent =
      location.layout === "legacy"
        ? path.dirname(this.deps.registry.defaultModelDirectory(location, kind))
        : location.root;
    const available = entry
      ? entry.isDirectory()
      : !location.modelDirectories[kind] &&
        Boolean((await fs.stat(defaultParent).catch(() => null))?.isDirectory());
    return {
      ...value,
      available,
      totalBytes: value.totalBytes === null ? null : value.totalBytes + runtimeBytes,
      followsLibrary: !location.modelDirectories[kind],
      busy: value.busy || this.users.has(canonical) || this.changing.has(canonical),
    };
  }
  async inspect(kind: ModelStorageKind, target: string): Promise<ModelStorageInspection> {
    const value = await this.storage().inspect(kind, target);
    if (kind !== "transcription") return value;
    const extra = await this.runtimes.inspect(
      this.deps.execution.paths().location,
      value.directory,
      value.target
    );
    return {
      ...value,
      totalBytes: value.totalBytes + extra.totalBytes,
      copyBytes: value.copyBytes + extra.copyBytes,
      conflicts: [...value.conflicts, ...extra.conflicts],
    };
  }
  retainedRoot(kind: ModelStorageKind): string {
    return this.storage().retainedRoot(kind);
  }
  dismissRetained(kind: ModelStorageKind): Promise<void> {
    return this.storage().dismissRetained(kind);
  }

  async change(input: ModelStorageChange): Promise<ModelStorageApplied> {
    const storage = this.storage();
    const roots = [
      ...new Set([
        ...(await this.leaseRoots(input.kind, input.directory)),
        await canonicalDirectory(input.target),
      ]),
    ];
    if (roots.some(root => this.changing.has(root) || this.users.has(root)))
      throw new ModelStorageError("busy", "该模型目录正在使用或更改，请稍后重试");
    for (const root of roots) this.changing.add(root);
    try {
      return await storage.change(input);
    } finally {
      for (const root of roots) this.changing.delete(root);
    }
  }

  async reset(
    kind: ModelStorageKind,
    mode: "use" | "move",
    id: string
  ): Promise<ModelStorageApplied> {
    const location = this.deps.execution.paths().location;
    const current = this.directory(kind);
    const target = this.deps.registry.defaultModelDirectory(location, kind);
    await fs.mkdir(target, { recursive: true, mode: 0o700 });
    if (path.relative(current, target) !== "")
      await this.change({ id, kind, directory: current, target, mode });
    const active = this.deps.registry.location(location.name, location.locationId);
    await this.deps.registry.setModelDirectory(
      location.name,
      location.locationId,
      kind,
      active.modelDirectories[kind] ?? null,
      null
    );
    return { directory: target, retainedDirectories: [] };
  }
}
