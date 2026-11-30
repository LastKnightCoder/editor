import { app } from "electron";
import fs from "node:fs/promises";
import { readFileSync, renameSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  ModelStorageApplied,
  ModelStorageChange,
  ModelStorageInspection,
  ModelStorageKind,
  ModelStorageProgress,
  ModelStorageSnapshot,
} from "@/commands/contracts/model-storage";
import { storedModels, type StoredModel } from "./model-storage-catalog";
import { isMissingFile, ModelStorageError } from "./model-storage-error";
import {
  cleanupSourceModels,
  canonicalDirectory,
  assertModelRootSeparation,
  collectModelFiles,
  recognizedModels,
  stageModelMigration,
  validateModelDirectories,
} from "./model-storage-migration";
import { LibraryModelStorage } from "./library-model-storage";
import { libraryExecution, libraryRegistry } from "./library-storage/host";

type Directories = Partial<Record<ModelStorageKind, string>>;
type Retained = Partial<Record<ModelStorageKind, string[]>>;
export interface StorageHooks {
  beforeChange?(kind: ModelStorageKind): Promise<void>;
  progress?(progress: ModelStorageProgress): void;
}
export interface ModelStoragePersistence {
  directory(kind: ModelStorageKind): string;
  commit(kind: ModelStorageKind, target: string): Promise<void>;
  validateTarget?(kind: ModelStorageKind, target: string): Promise<void>;
  canCleanupSource?(kind: ModelStorageKind, directory: string): boolean;
  prepareAssets?(
    kind: ModelStorageKind,
    source: string,
    target: string,
    mode: "use" | "move",
    report: (phase: "copying" | "verifying", copied: number, total: number) => void
  ): Promise<{ verify(): Promise<void>; retainedDirectories: string[] } | undefined>;
}

const modelBytes = (models: Awaited<ReturnType<typeof collectModelFiles>>) =>
  models.reduce((sum, model) => sum + model.files.reduce((n, file) => n + file.size, 0), 0);

async function freeBytes(directory: string): Promise<number | null> {
  // 目录可能尚未创建，向上找到最近的已存在祖先来读取所在磁盘。
  let current = path.resolve(directory);
  for (;;) {
    try {
      const space = await fs.statfs(current);
      return space.bavail * space.bsize;
    } catch (error) {
      const parent = path.dirname(current);
      if (!isMissingFile(error) || parent === current) return null;
      current = parent;
    }
  }
}

function parseRetained(value: unknown): Retained {
  const retained: Retained = {};
  if (!value || typeof value !== "object") return retained;
  for (const kind of ["transcription", "embedding"] as const) {
    const list: unknown = Reflect.get(value, kind);
    if (!Array.isArray(list)) continue;
    const valid = list.filter(
      (item): item is string =>
        typeof item === "string" && path.isAbsolute(item) && !item.includes("\0")
    );
    if (valid.length) retained[kind] = valid;
  }
  return retained;
}

function assertKind(kind: unknown): asserts kind is ModelStorageKind {
  if (kind !== "transcription" && kind !== "embedding")
    throw new ModelStorageError("invalid-path", "模型目录类型无效");
}

export class ModelStorage {
  private filename = "";
  private directories: Directories = {};
  private retained: Retained = {};
  private saving: Promise<unknown> = Promise.resolve();
  private users = { transcription: 0, embedding: 0 };
  private operations = new Map<ModelStorageKind, ModelStorageProgress>();
  private targets = new Map<ModelStorageKind, string>();
  private hooks: StorageHooks = {};

  constructor(
    private readonly userData: () => string,
    private readonly catalog: (kind: ModelStorageKind) => StoredModel[] = storedModels,
    private readonly persistence?: ModelStoragePersistence
  ) {}

  setHooks(hooks: StorageHooks) {
    this.hooks = hooks;
  }

  private load() {
    const filename = path.join(this.userData(), "model-storage.json");
    if (this.filename === filename) return;
    const directories: Directories = {};
    let retained: Retained = {};
    let raw: string;
    try {
      raw = readFileSync(filename, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      this.filename = filename;
      this.directories = {};
      this.retained = {};
      return;
    }
    let value: unknown;
    let invalid = false;
    try {
      value = JSON.parse(raw);
    } catch {
      invalid = true;
    }
    if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1)
      invalid = true;
    else {
      retained = parseRetained(Reflect.get(value, "retained"));
      for (const kind of ["transcription", "embedding"] as const) {
        const directory: unknown = Reflect.get(value, kind);
        if (directory === undefined) continue;
        if (
          typeof directory === "string" &&
          path.isAbsolute(directory) &&
          !directory.includes("\0")
        )
          directories[kind] = directory;
        else invalid = true;
      }
    }
    if (invalid) {
      const backup = filename + ".invalid-" + randomUUID() + ".bak";
      const temporary = filename + "." + randomUUID() + ".tmp";
      try {
        renameSync(filename, backup);
        writeFileSync(temporary, JSON.stringify({ version: 1, ...directories, retained }), {
          flag: "wx",
          mode: 0o600,
        });
        renameSync(temporary, filename);
        console.warn("[ModelStorage] 目录设置无效，已保全原文件并保留有效字段", backup);
      } catch (error) {
        console.warn("[ModelStorage] 目录设置修复未完成", error);
        if (!existsSync(filename) && existsSync(backup)) {
          try {
            renameSync(backup, filename);
          } catch (restoreError) {
            console.warn("[ModelStorage] 原设置保留在备份中", backup, restoreError);
          }
        }
      } finally {
        try {
          rmSync(temporary, { force: true });
        } catch (error) {
          console.warn("[ModelStorage] 设置临时文件未能清理", error);
        }
      }
    }
    this.filename = filename;
    this.directories = directories;
    this.retained = retained;
  }

  directory(kind: ModelStorageKind): string {
    assertKind(kind);
    if (this.persistence) return this.persistence.directory(kind);
    this.load();
    return (
      this.directories[kind] ??
      path.join(this.userData(), kind === "embedding" ? "embedding-models" : "models")
    );
  }

  isChanging(kind: ModelStorageKind) {
    return this.operations.has(kind);
  }

  async use<T>(
    kind: ModelStorageKind,
    operation: (directory: string) => Promise<T>,
    override?: string
  ): Promise<T> {
    assertKind(kind);
    if (this.operations.has(kind))
      throw new ModelStorageError("busy", "模型目录正在更改，请稍后重试");
    const directory = override || this.directory(kind);
    this.users[kind]++;
    try {
      return await operation(directory);
    } finally {
      this.users[kind]--;
    }
  }

  private existingRetained(kind: ModelStorageKind) {
    this.load();
    return (this.retained[kind] ?? []).filter(directory => existsSync(directory));
  }

  async snapshot(kind: ModelStorageKind): Promise<ModelStorageSnapshot> {
    const directory = this.directory(kind);
    const models = await recognizedModels(directory, this.catalog(kind));
    let totalBytes: number | null = null;
    try {
      totalBytes = modelBytes(await collectModelFiles(directory, models));
    } catch (error) {
      console.warn("[ModelStorage] 模型占用统计失败", error);
    }
    return {
      kind,
      directory,
      available: !this.directories[kind] || existsSync(directory),
      models,
      busy: this.users[kind] > 0 || this.operations.has(kind),
      operation: this.operations.get(kind) ?? null,
      totalBytes,
      freeBytes: await freeBytes(directory),
      retainedDirectories: this.existingRetained(kind),
    };
  }

  retainedRoot(kind: ModelStorageKind): string {
    assertKind(kind);
    const [first] = this.existingRetained(kind);
    if (!first) throw new ModelStorageError("unavailable", "没有需要处理的旧模型文件夹");
    return path.dirname(first);
  }

  async dismissRetained(kind: ModelStorageKind) {
    assertKind(kind);
    await this.save(() => ({ retained: { ...this.retained, [kind]: [] } }));
  }

  async inspect(kind: ModelStorageKind, target: string): Promise<ModelStorageInspection> {
    return this.use(kind, async directory => {
      const roots = await validateModelDirectories(directory, target, true);
      await this.checkOtherDirectory(kind, roots.target);
      await this.persistence?.validateTarget?.(kind, roots.target);
      const models = await recognizedModels(roots.target, this.catalog(kind));
      let sourceModels: string[] = [];
      let sourceError: string | undefined;
      let files: Awaited<ReturnType<typeof collectModelFiles>> = [];
      try {
        sourceModels = await recognizedModels(roots.source, this.catalog(kind));
        files = await collectModelFiles(roots.source, sourceModels);
      } catch (error) {
        console.warn("[ModelStorage] 原目录暂不可迁移，仍可选用新目录", error);
        sourceError = error instanceof Error ? error.message : String(error);
        sourceModels = [];
      }
      const catalog = this.catalog(kind);
      const conflicts = catalog
        .map(model => model.name)
        .filter(name => !models.includes(name) && existsSync(path.join(roots.target, name)));
      const ownFolder = catalog.some(model => model.name === path.basename(roots.target));
      return {
        directory,
        target: roots.target,
        models,
        sourceModels,
        sourceError,
        totalBytes: modelBytes(files),
        copyBytes: modelBytes(files.filter(model => !models.includes(model.name))),
        targetFreeBytes: await freeBytes(roots.target),
        conflicts,
        ...(ownFolder && !models.length ? { parentSuggestion: path.dirname(roots.target) } : {}),
      };
    });
  }

  private async checkOtherDirectory(kind: ModelStorageKind, target: string) {
    const other = kind === "embedding" ? "transcription" : "embedding";
    const configured = this.directory(other);
    const directory = await canonicalDirectory(configured).catch(() => path.resolve(configured));
    assertModelRootSeparation(target, directory);
    const reserved = this.targets.get(other);
    if (reserved) assertModelRootSeparation(target, reserved);
  }

  private commit(kind: ModelStorageKind, directory: string) {
    if (this.persistence) return this.persistence.commit(kind, directory);
    return this.save(() => ({ directories: { ...this.directories, [kind]: directory } }));
  }

  private save(update: () => { directories?: Directories; retained?: Retained }) {
    const operation = this.saving.then(async () => {
      this.load();
      const changes = update();
      const directories = changes.directories ?? this.directories;
      const retained = changes.retained ?? this.retained;
      const temporary = this.filename + "." + randomUUID() + ".tmp";
      await fs.mkdir(path.dirname(this.filename), { recursive: true });
      try {
        const file = await fs.open(temporary, "wx", 0o600);
        try {
          await file.writeFile(JSON.stringify({ version: 1, ...directories, retained }));
          await file.sync();
        } finally {
          await file.close();
        }
        await fs.rename(temporary, this.filename);
        this.directories = directories;
        this.retained = retained;
      } finally {
        await fs
          .rm(temporary, { force: true })
          .catch(error => console.warn("[ModelStorage] 设置临时文件清理失败", error));
      }
    });
    this.saving = operation.catch(() => undefined);
    return operation;
  }

  async change(input: ModelStorageChange): Promise<ModelStorageApplied> {
    if (!input || typeof input !== "object")
      throw new ModelStorageError("invalid-path", "目录更改请求无效");
    const { kind, target, directory, mode, id } = input;
    assertKind(kind);
    if (!["use", "move"].includes(mode) || typeof id !== "string" || !id || id.length > 128)
      throw new ModelStorageError("invalid-path", "目录更改请求无效");
    if (this.users[kind] || this.operations.has(kind))
      throw new ModelStorageError("busy", "正在下载或使用模型，请在任务结束后重试");
    if (this.directory(kind) !== directory)
      throw new ModelStorageError("source-changed", "模型目录已经更改，请刷新后重试");
    let progress: ModelStorageProgress = {
      id,
      kind,
      phase: "checking",
      copiedBytes: 0,
      totalBytes: 0,
    };
    this.operations.set(kind, progress);
    let reportedAt = 0;
    const report = (phase: ModelStorageProgress["phase"], copiedBytes = progress.copiedBytes) => {
      const previousPhase = progress.phase;
      progress = { ...progress, phase, copiedBytes };
      this.operations.set(kind, progress);
      if (
        phase !== previousPhase ||
        Date.now() - reportedAt >= 100 ||
        copiedBytes === progress.totalBytes
      ) {
        reportedAt = Date.now();
        try {
          this.hooks.progress?.(progress);
        } catch (error) {
          console.warn("[ModelStorage] 进度通知失败", error);
        }
      }
    };
    let staged: Awaited<ReturnType<typeof stageModelMigration>> | undefined;
    let assets: Awaited<ReturnType<NonNullable<ModelStoragePersistence["prepareAssets"]>>>;
    let committed = false;
    try {
      report("checking");
      const roots = await validateModelDirectories(directory, target, mode === "use");
      await this.checkOtherDirectory(kind, roots.target);
      await this.persistence?.validateTarget?.(kind, roots.target);
      for (const [otherKind, reserved] of this.targets)
        if (otherKind !== kind) assertModelRootSeparation(roots.target, reserved);
      this.targets.set(kind, roots.target);
      const probe = path.join(roots.target, ".tau-model-write-" + randomUUID());
      const file = await fs.open(probe, "wx", 0o600);
      await file.close();
      await fs.unlink(probe);
      const names = mode === "move" ? await recognizedModels(roots.source, this.catalog(kind)) : [];
      const models = await collectModelFiles(roots.source, names);
      progress = { ...progress, totalBytes: modelBytes(models) };
      await this.hooks.beforeChange?.(kind);
      const modelTotal = progress.totalBytes;
      let assetBytes = 0;
      assets = await this.persistence?.prepareAssets?.(
        kind,
        roots.source,
        roots.target,
        mode,
        (phase, copied, total) => {
          assetBytes = copied;
          progress = { ...progress, totalBytes: modelTotal + total };
          report(phase, copied);
        }
      );
      if (models.length) {
        staged = await stageModelMigration(
          roots.source,
          roots.target,
          models,
          (phase, bytes) => report(phase, assetBytes + bytes),
          kind
        );
        report("verifying");
        await staged.verify();
      }
      // 再验真实目录，防止长时间复制后挂载点或目录联接已被外部替换。
      const current = await validateModelDirectories(directory, target, mode === "use");
      await this.checkOtherDirectory(kind, current.target);
      await this.persistence?.validateTarget?.(kind, current.target);
      if (current.source !== roots.source || current.target !== roots.target)
        throw new ModelStorageError("source-changed", "目录在迁移期间发生变化，请重新选择");
      await assets?.verify();
      report("switching");
      await this.commit(kind, roots.target);
      committed = true;
      report("cleaning");
      const retainedModels =
        mode === "move"
          ? this.persistence?.canCleanupSource?.(kind, roots.source) === false
            ? models.map(model => path.join(roots.source, model.name))
            : await cleanupSourceModels(roots.source, roots.target, models)
          : [];
      const retainedDirectories = [
        ...new Set([...retainedModels, ...(assets?.retainedDirectories ?? [])]),
      ];
      if (mode === "move" || retainedDirectories.length)
        await this.save(() => ({
          retained: {
            ...this.retained,
            [kind]: [...new Set([...this.existingRetained(kind), ...retainedDirectories])],
          },
        })).catch(error => console.warn("[ModelStorage] 未清理的旧模型记录保存失败", error));
      return { directory: roots.target, retainedDirectories };
    } catch (error) {
      if (!committed && staged)
        await staged
          .rollback()
          .catch(cleanupError => console.warn("[ModelStorage] 目标文件回收失败", cleanupError));
      throw error;
    } finally {
      if (staged)
        await staged
          .dispose()
          .catch(error => console.warn("[ModelStorage] 暂存目录清理失败", error));
      this.operations.delete(kind);
      this.targets.delete(kind);
    }
  }
}

export const modelStorage = new LibraryModelStorage({
  registry: libraryRegistry,
  execution: libraryExecution,
  create: (location, persistence) =>
    new ModelStorage(
      () => path.join(app.getPath("userData"), "library-model-settings", location.id),
      storedModels,
      persistence
    ),
});
