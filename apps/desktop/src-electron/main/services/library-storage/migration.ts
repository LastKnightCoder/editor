import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { LibraryLocation, LibraryMoveActivity } from "@/commands/contracts/library-storage";
import type { LibraryDatabaseFiles } from "./database-files";
import type { LibraryRegistry } from "./registry";
import { isMissingFile, LibraryStorageError } from "./error";
import { canonicalDirectory, containsPath } from "./files";
import {
  cleanupLibrarySource,
  collectLibraryTree,
  copyLibraryTree,
  fingerprintLibraryTree,
  verifyLibraryTree,
  verifyLibrarySelection,
  type HashedBytes,
  type LibraryTree,
  type VerifiedFiles,
} from "./tree";
import { readMigrationJob, saveMigrationJob, type LibraryMigrationJob } from "./migration-journal";
import type { LegacyInventoryOptions } from "./legacy-inventory";
import { RuntimeAssets, type RuntimeSourceReceipt } from "../runtime-assets";

export interface MoveLibraryRequest {
  id: string;
  name: string;
  locationId: string;
  target: string;
}

export interface MovedLibrary {
  location: LibraryLocation;
  retainedSource: string[];
  retainedCandidates: string[];
}

interface MigrationDependencies {
  sourceLockDirectories?(library: LibraryLocation, root: string): string[];
  assertExclusive?(library: LibraryLocation): void;
  beforeCommit?(library: LibraryLocation, target: string): Promise<void>;
  beforeRetire?(library: LibraryLocation, target: string): Promise<void>;
  legacyInventory?: LegacyInventoryOptions;
  registry: LibraryRegistry;
  transactionsDirectory(): string;
  database: LibraryDatabaseFiles;
  exclusive(library: LibraryLocation): Promise<() => Promise<void>>;
  adaptCandidate(library: LibraryLocation, candidate: string, target: string): Promise<void>;
  progress?(phase: LibraryMigrationJob["phase"], copiedBytes: number, totalBytes: number): void;
  activity?(value: LibraryMoveActivity | undefined): void;
}

const treeBytes = (tree?: LibraryTree) =>
  tree?.files.reduce((sum, file) => sum + file.size, 0) ?? 0;
const modelBytes = (models?: LibraryMigrationJob["models"]) =>
  (models ?? []).reduce((sum, model) => sum + treeBytes(model.original), 0);

export class LibraryMigration {
  private readonly running = new Set<string>();

  constructor(private readonly deps: MigrationDependencies) {}

  private activity(kind: LibraryMoveActivity["kind"], doneBytes = 0, totalBytes = 0): void {
    try {
      this.deps.activity?.({ kind, doneBytes: Math.min(doneBytes, totalBytes), totalBytes });
    } catch (error) {
      console.warn("[LibraryStorage] 迁移进度通知失败", error);
    }
  }

  /** 跨多次读取累加字节，供一组校验共用一条进度。 */
  private meter(kind: LibraryMoveActivity["kind"], totalBytes: number): HashedBytes {
    let done = 0;
    this.activity(kind, 0, totalBytes);
    return bytes => {
      done += bytes;
      this.activity(kind, done, totalBytes);
    };
  }

  private async save(filename: string, job: LibraryMigrationJob): Promise<void> {
    await saveMigrationJob(filename, job);
    console.info("[LibraryStorage] 迁移阶段已保存", {
      operationId: job.id,
      database: job.source.name,
      phase: job.phase,
      files: job.original?.files.length ?? 0,
      totalBytes: job.original?.files.reduce((sum, file) => sum + file.size, 0) ?? 0,
    });
    try {
      const total = job.original?.files.reduce((sum, file) => sum + file.size, 0) ?? 0;
      this.deps.progress?.(job.phase, job.phase === "copying" ? 0 : total, total);
    } catch (error) {
      console.warn("[LibraryStorage] 迁移状态通知失败", error);
    }
  }

  async move(request: MoveLibraryRequest): Promise<MovedLibrary> {
    if (!request || !/^[A-Za-z\d_-]{1,128}$/.test(request.id))
      throw new LibraryStorageError("invalid-path", "迁移请求无效");
    const location = this.deps.registry.location(request.name);
    if (this.running.has(location.id))
      throw new LibraryStorageError("busy", "数据库正在迁移，请等待完成后重试");
    this.running.add(location.id);
    const startedAt = Date.now();
    console.info("[LibraryStorage] 开始迁移", {
      operationId: request.id,
      database: location.name,
      source: location.root,
      target: request.target,
      layout: location.layout,
    });
    let release: (() => Promise<void>) | undefined;
    try {
      release = await this.deps.exclusive(location);
      console.info("[LibraryStorage] 迁移已取得文件锁", { operationId: request.id });
      const result = await this.run(request, location);
      console.info("[LibraryStorage] 迁移完成", {
        operationId: request.id,
        elapsedMs: Date.now() - startedAt,
        retainedSource: result.retainedSource,
        retainedCandidates: result.retainedCandidates,
      });
      return result;
    } catch (error) {
      console.error("[LibraryStorage] 迁移执行失败", {
        operationId: request.id,
        elapsedMs: Date.now() - startedAt,
        stack: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      throw error;
    } finally {
      try {
        await release?.();
      } finally {
        this.running.delete(location.id);
      }
    }
  }

  private async run(request: MoveLibraryRequest, location: LibraryLocation): Promise<MovedLibrary> {
    const target = await canonicalDirectory(request.target);
    const filename = path.join(this.deps.transactionsDirectory(), request.id + ".move.json");
    let job = await readMigrationJob(filename);
    if (
      job &&
      (job.id !== request.id ||
        job.source.id !== location.id ||
        job.source.name !== location.name ||
        job.source.locationId !== request.locationId ||
        job.target !== target)
    )
      throw new LibraryStorageError("conflict", "同一迁移请求不能更改数据库或目标位置");
    const committed = location.operationId === request.id && location.root === target;
    if (!committed && location.locationId !== request.locationId)
      throw new LibraryStorageError("stale-location", "数据库位置已更改，旧迁移不能继续");
    if (committed && !job)
      throw new LibraryStorageError("invalid-registry", "已提交迁移的回执缺失，保留旧文件等待核对");
    if (!committed) {
      await this.deps.registry.validateTarget(target, location.id);
      if (containsPath(location.root, target) || containsPath(target, location.root))
        throw new LibraryStorageError("invalid-path", "新旧数据库目录不能互相包含");
      await this.verifyDatabase(location.root, location);
    }

    if (!committed && job?.original && !["copying", "adapting", "restarting"].includes(job.phase)) {
      try {
        await this.verifySource(job.source, job.original, job.models, job.runtimes);
      } catch (error) {
        if (!(error instanceof LibraryStorageError) || error.code !== "source-changed") throw error;
        const existing = await fs.lstat(target).catch(error => {
          if (isMissingFile(error)) return null;
          throw error;
        });
        if (existing && (await fs.readdir(target)).length) {
          if (!job.installed || !["ready", "published"].includes(job.phase))
            throw new LibraryStorageError("conflict", "目标位置出现其他内容，请重新选择");
          await this.verifyCandidate(target, job.installed, job.source);
          await this.verifyDatabase(target, job.source);
          job.retirement = path.join(path.dirname(target), ".tau-library-move-" + randomUUID());
          job.phase = "restarting";
        } else {
          job.phase = "copying";
          delete job.original;
          delete job.installed;
          delete job.models;
          delete job.runtimes;
        }
        await this.save(filename, job);
      }
    }
    if (!committed && job?.phase === "restarting") {
      await this.deps.beforeRetire?.(job.source, target);
      if (!job.retirement || !job.installed)
        throw new LibraryStorageError("invalid-registry", "旧候选保全记录不完整");
      const existing = await fs.lstat(target).catch(error => {
        if (isMissingFile(error)) return null;
        throw error;
      });
      if (existing) {
        await this.verifyCandidate(target, job.installed, job.source);
        const retained = await fs.lstat(job.retirement).catch(error => {
          if (isMissingFile(error)) return null;
          throw error;
        });
        if (retained) throw new LibraryStorageError("conflict", "旧候选保全位置已被占用");
        await fs.rename(target, job.retirement);
      } else await this.verifyCandidate(job.retirement, job.installed, job.source);
      job.retainedCandidates.push(job.retirement);
      job.phase = "copying";
      delete job.original;
      delete job.installed;
      delete job.models;
      delete job.runtimes;
      delete job.retirement;
      await this.save(filename, job);
    }

    // 本次运行内已按摘要校验过的副本文件；续跑时为空，相应校验自动回到全量重读。
    const verified: VerifiedFiles = new Map();
    let copiedThisRun = false;
    let fingerprintedThisRun = false;
    if (!job || job.phase === "copying" || job.phase === "adapting") {
      await this.requireEmptyTarget(target);
      const retainedCandidates = job ? [...job.retainedCandidates, job.staging] : [];
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const staging = await fs.mkdtemp(path.join(path.dirname(target), ".tau-library-move-"));
      job = {
        version: 1,
        id: request.id,
        source: location,
        target,
        staging,
        phase: "copying",
        retainedCandidates,
        retainedSource: [],
      };
      await this.save(filename, job);
      console.info("[LibraryStorage] 开始生成迁移清单", { operationId: job.id });
      this.activity("scan");
      const tree = await this.collectSource(location);
      console.info("[LibraryStorage] 迁移清单已生成", {
        operationId: job.id,
        files: tree.files.length,
        totalBytes: tree.files.reduce((sum, file) => sum + file.size, 0),
      });
      let loggedPercent = -10;
      const verifying = this.meter("verify", treeBytes(tree));
      this.activity("copy", 0, treeBytes(tree));
      job.original = await copyLibraryTree(
        location.root,
        staging,
        tree,
        (bytes, total) => {
          const percent = total ? Math.floor((bytes * 100) / total) : 100;
          if (percent >= loggedPercent + 10 || (percent === 100 && loggedPercent !== 100)) {
            loggedPercent = percent;
            console.info("[LibraryStorage] 迁移复制进度", {
              operationId: request.id,
              copiedBytes: bytes,
              totalBytes: total,
              percent,
            });
          }
          this.deps.progress?.("copying", bytes, total);
          this.activity("copy", bytes, total);
        },
        {
          sourceSelection: true,
          preserveRootPermissions: location.layout === "directory",
          verifying,
          verified,
        }
      );
      copiedThisRun = true;
      job.phase = "copied";
      await this.save(filename, job);
    }
    if (job.phase === "copied") {
      if (!job.original) throw new LibraryStorageError("invalid-registry", "迁移缺少复制校验清单");
      console.info("[LibraryStorage] 开始校验源与复制副本", { operationId: job.id });
      // 源只复核身份与清单（续跑时入口已全量重读，切换前还有全量闸门）；本次刚复制完的副本无需重读。
      const verifying = this.meter("verify", copiedThisRun ? 0 : treeBytes(job.original));
      await this.verifySource(job.source, job.original, job.models, job.runtimes, { hash: false });
      if (!copiedThisRun)
        await this.verifyCandidate(job.staging, job.original, job.source, {
          onBytes: verifying,
          verified,
        });
      job.phase = "adapting";
      await this.save(filename, job);
      if (job.source.layout === "legacy") {
        const { adaptLegacyLibraryCandidate } = await import("./legacy-inventory");
        console.info("[LibraryStorage] 开始提取本库状态", { operationId: job.id });
        this.activity("state");
        await adaptLegacyLibraryCandidate(job.source, job.staging, this.deps.legacyInventory);
        console.info("[LibraryStorage] 开始复制模型与运行包", { operationId: job.id });
        job.models = await this.copyLegacyDefaultModels(job.source, job.staging, verified);
        const runtimes = new RuntimeAssets(this.deps.registry);
        let loggedRuntimePercent = -10;
        this.activity("runtimes");
        const prepared = await runtimes.prepare(
          job.source,
          this.deps.registry.modelDirectoryForLocation(job.source, "transcription"),
          path.join(job.staging, "models"),
          "use",
          (phase, copiedBytes, totalBytes) => {
            if (phase === "copying") this.activity("runtimes", copiedBytes, totalBytes);
            const percent = totalBytes ? Math.floor((copiedBytes * 100) / totalBytes) : 100;
            if (
              phase === "verifying" ||
              percent >= loggedRuntimePercent + 10 ||
              (percent === 100 && loggedRuntimePercent !== 100)
            ) {
              loggedRuntimePercent = percent;
              console.info("[LibraryStorage] 运行包复制进度", {
                operationId: request.id,
                phase,
                copiedBytes,
                totalBytes,
                percent,
              });
            }
          }
        );
        job.runtimes = prepared.sources;
      }
      console.info("[LibraryStorage] 开始适配本机路径", { operationId: job.id });
      this.activity("paths");
      await this.deps.adaptCandidate(job.source, job.staging, target);
      console.info("[LibraryStorage] 开始校验适配副本", { operationId: job.id });
      await this.verifyDatabase(job.staging, job.source);
      job.installed = await fingerprintLibraryTree(
        job.staging,
        (hashed, total) => this.activity("verify", hashed, total),
        verified
      );
      fingerprintedThisRun = true;
      job.phase = "ready";
      await this.save(filename, job);
    }
    if (!job.original || !job.installed)
      throw new LibraryStorageError("invalid-registry", "迁移缺少已验证候选清单");

    if (job.phase === "ready") {
      console.info("[LibraryStorage] 开始发布候选目录", { operationId: job.id });
      // 发布前只复核源身份；本次刚算完指纹的 staging 只比身份（替换会换 ino），续跑时全量重读。
      const verifying = this.meter("verify", fingerprintedThisRun ? 0 : treeBytes(job.installed));
      await this.verifySource(job.source, job.original, job.models, job.runtimes, { hash: false });
      const staging = await fs.lstat(job.staging).catch(error => {
        if (isMissingFile(error)) return null;
        throw error;
      });
      if (staging) {
        await this.verifyCandidate(job.staging, job.installed, job.source, {
          onBytes: verifying,
          hash: !fingerprintedThisRun,
        });
        await this.verifyDatabase(job.staging, job.source);
        await this.requireEmptyTarget(target);
        await this.deps.registry.validateTarget(target, location.id);
        try {
          await fs.rmdir(target);
        } catch (error) {
          if (!isMissingFile(error)) throw error;
        }
        await fs.rename(job.staging, target);
      } else {
        await this.verifyCandidate(target, job.installed, job.source, { onBytes: verifying });
        await this.verifyDatabase(target, job.source);
      }
      job.phase = "published";
      await this.save(filename, job);
    }
    if (!committed) {
      console.info("[LibraryStorage] 开始校验并切换登记", { operationId: job.id });
      // 切换前的全量摘要闸门：前面所有只比身份的复核都由这里兜底。
      const verifying = this.meter(
        "verify",
        modelBytes(job.models) + treeBytes(job.original) + treeBytes(job.installed)
      );
      await this.verifySource(job.source, job.original, job.models, job.runtimes, {
        onBytes: verifying,
      });
      await this.verifyCandidate(target, job.installed, job.source, { onBytes: verifying });
      await this.verifyDatabase(target, job.source);
      await this.deps.beforeCommit?.(job.source, target);
      location = await this.deps.registry.commitMove(
        request.name,
        request.locationId,
        target,
        request.id
      );
      job.phase = "committed";
      await this.save(filename, job);
    }
    console.info("[LibraryStorage] 开始校验新位置并收尾", { operationId: job.id });
    this.activity("finish");
    await this.verifyDatabase(target, location);
    job.retainedSource =
      job.source.layout === "legacy"
        ? [job.source.root]
        : await cleanupLibrarySource(job.source.root, target, job.original, job.installed).catch(
            error => {
              if (!isMissingFile(error))
                console.warn("[LibraryStorage] 已切换目录，旧副本等待清理", error);
              return isMissingFile(error) ? [] : [job.source.root];
            }
          );
    job.phase = "complete";
    await this.save(filename, job).catch(error =>
      console.warn("[LibraryStorage] 已完成切换，清理回执等待重试", error)
    );
    return {
      location,
      retainedSource: job.retainedSource,
      retainedCandidates: job.retainedCandidates,
    };
  }

  private async collectSource(location: LibraryLocation): Promise<LibraryTree> {
    this.deps.assertExclusive?.(location);
    if (location.layout === "directory") {
      const tree = await collectLibraryTree(location.root);
      for (const relative of this.deps.sourceLockDirectories?.(location, location.root) ?? []) {
        if (
          relative !== location.name + ".lock" ||
          tree.files.some(file => containsPath(relative, file.relative)) ||
          tree.directories.some(
            directory => directory !== relative && containsPath(relative, directory)
          )
        )
          throw new LibraryStorageError("conflict", "数据库同步锁目录包含其他内容，未迁移或删除");
        tree.directories = tree.directories.filter(directory => directory !== relative);
      }
      return tree;
    }
    const { collectLegacyLibraryInventory } = await import("./legacy-inventory");
    const inventory = await collectLegacyLibraryInventory(location, this.deps.legacyInventory);
    if (inventory.missing.length)
      throw new LibraryStorageError(
        "unavailable",
        `原库有 ${inventory.missing.length} 个托管资源不可读取，恢复文件后可以重试`
      );
    return inventory.tree;
  }

  /** hash 为 false 时按 installed 记录的身份比对，用于本次运行内刚算完指纹的候选。 */
  private verifyCandidate(
    root: string,
    expected: LibraryTree,
    location: LibraryLocation,
    {
      onBytes,
      hash = true,
      verified,
    }: { onBytes?: HashedBytes; hash?: boolean; verified?: VerifiedFiles } = {}
  ): Promise<void> {
    return verifyLibraryTree(root, expected, !hash, {
      ignoredEmptyDirectories: this.deps.sourceLockDirectories?.(location, root) ?? [],
      onBytes,
      hash,
      verified,
    });
  }

  private async verifySource(
    location: LibraryLocation,
    expected: LibraryTree,
    models?: LibraryMigrationJob["models"],
    runtimes?: RuntimeSourceReceipt[],
    { onBytes, hash = true }: { onBytes?: HashedBytes; hash?: boolean } = {}
  ): Promise<void> {
    const currentLocation = this.deps.registry.location(location.name, location.locationId);
    for (const kind of ["transcription", "embedding"] as const)
      if (currentLocation.modelDirectories[kind] !== location.modelDirectories[kind])
        throw new LibraryStorageError("source-changed", "模型存放规则在迁移期间改变，请重试");
    if (runtimes)
      await new RuntimeAssets(this.deps.registry)
        .verifySources(
          location,
          this.deps.registry.modelDirectoryForLocation(location, "transcription"),
          runtimes
        )
        .catch(() => {
          throw new LibraryStorageError("source-changed", "旧运行包来源已改变，请重新复制");
        });
    for (const model of models ?? []) {
      if (model.original)
        await verifyLibraryTree(model.source, model.original, true, { onBytes, hash });
      else if (
        await fs.lstat(model.source).catch(error => {
          if (isMissingFile(error)) return null;
          throw error;
        })
      )
        throw new LibraryStorageError("source-changed", "原模型目录在迁移期间发生变化，请重试");
    }
    this.deps.assertExclusive?.(location);
    await verifyLibrarySelection(location.root, expected, { onBytes, hash });
    const current = await this.collectSource(location);
    if (
      JSON.stringify(current.directories) !== JSON.stringify(expected.directories) ||
      JSON.stringify(current.files.map(file => [file.relative, file.identity])) !==
        JSON.stringify(expected.files.map(file => [file.relative, file.identity]))
    )
      throw new LibraryStorageError("source-changed", "资源归属清单在迁移期间改变，请重试");
  }

  private async copyLegacyDefaultModels(
    location: LibraryLocation,
    candidate: string,
    verified: VerifiedFiles
  ): Promise<NonNullable<LibraryMigrationJob["models"]>> {
    const planned: Array<{
      source: string;
      relative: NonNullable<LibraryMigrationJob["models"]>[number]["relative"];
      original?: LibraryTree;
    }> = [];
    this.activity("models");
    for (const kind of ["transcription", "embedding"] as const) {
      if (location.modelDirectories[kind]) continue;
      const source = this.deps.registry.modelDirectory(location.name, kind, location.locationId);
      const relative = kind === "embedding" ? "embedding-models" : "models";
      const exists = await fs.lstat(source).catch(error => {
        if (isMissingFile(error)) return null;
        throw error;
      });
      planned.push({
        source,
        relative,
        original: exists ? await collectLibraryTree(source) : undefined,
      });
    }
    const total = planned.reduce((sum, model) => sum + treeBytes(model.original), 0);
    let copiedBefore = 0;
    const models: NonNullable<LibraryMigrationJob["models"]> = [];
    for (const { source, relative, original } of planned) {
      if (!original) {
        models.push({ source, relative });
        continue;
      }
      const target = path.join(candidate, relative);
      await fs.mkdir(target, { mode: 0o700 });
      const base = copiedBefore;
      const verifying = this.meter("verify", treeBytes(original));
      this.activity("models", base, total);
      const copied = await copyLibraryTree(
        source,
        target,
        original,
        bytes => this.activity("models", base + bytes, total),
        { verifying, verified }
      );
      copiedBefore += treeBytes(original);
      models.push({ source, relative, original: copied });
    }
    return models;
  }

  private async requireEmptyTarget(target: string): Promise<void> {
    const info = await fs.lstat(target).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (info && (!info.isDirectory() || info.isSymbolicLink() || (await fs.readdir(target)).length))
      throw new LibraryStorageError("conflict", "目标目录已有内容，不能覆盖");
  }

  private async verifyDatabase(root: string, expected: LibraryLocation): Promise<void> {
    const actual = await this.deps.database.inspect(path.join(root, expected.name));
    if (expected.layout === "legacy" && root === expected.root) {
      if (!expected.sourceId || actual.sourceId !== expected.sourceId)
        throw new LibraryStorageError("identity-mismatch", "旧资料库来源身份不匹配");
      return;
    }
    const { marker } = await this.deps.registry.inspectDirectory(root);
    if (
      marker.id !== expected.id ||
      marker.name !== expected.name ||
      actual.sourceId !== expected.sourceId ||
      marker.sourceId !== expected.sourceId
    )
      throw new LibraryStorageError("identity-mismatch", "候选主库与登记的来源身份不匹配");
  }
}
