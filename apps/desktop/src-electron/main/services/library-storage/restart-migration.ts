import fs from "node:fs/promises";
import path from "node:path";
import type {
  LibraryMoveActivity,
  LibraryMoveSnapshot,
  LibraryMoveState,
  MoveLibraryRequest,
} from "@/commands/contracts/library-storage";
import { libraryMovePhases } from "@/commands/contracts/library-storage";
import type { LibraryRegistry } from "./registry";
import type { LibraryMigration, MovedLibrary } from "./migration";
import { isMissingFile, LibraryStorageError } from "./error";
import { containsPath, isAbsoluteDirectory, writeJsonAtomically } from "./files";
import { readMigrationJob } from "./migration-journal";

interface Dependencies {
  directory(): string;
  registry: LibraryRegistry;
  create(
    progress: (phase: LibraryMoveState["phase"], copied: number, total: number) => void,
    request: MoveLibraryRequest,
    activity: (value: LibraryMoveActivity | undefined) => void
  ): Pick<LibraryMigration, "move">;
  restartStrictly(arm: () => Promise<void>, request: MoveLibraryRequest): Promise<void>;
}
const token = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z\d_-]{1,128}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const validRequest = (value: unknown): value is MoveLibraryRequest =>
  object(value) &&
  token(value.id) &&
  typeof value.name === "string" &&
  token(value.locationId) &&
  isAbsoluteDirectory(value.target) &&
  (value.recoveryCacheFiles === undefined ||
    (Array.isArray(value.recoveryCacheFiles) &&
      value.recoveryCacheFiles.length <= 100000 &&
      value.recoveryCacheFiles.every(
        file =>
          typeof file === "string" &&
          /^cache\/content-edit\/(?:proposals|checkpoints)\/[A-Za-z\d_.-]+\.json$/.test(file)
      )));

/** 重启交接只在严格保存和关停成功后武装；失败记录不在每次启动自动重跑。 */
export class RestartLibraryMigration {
  private states?: LibraryMoveState[];
  private loading?: Promise<void>;
  private startup?: Promise<void>;
  private scheduling = false;
  private blocking = false;
  private saving: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: Dependencies) {}
  private filename() {
    return path.join(this.deps.directory(), "move-requests.json");
  }
  private load(): Promise<void> {
    return (this.loading ??= (async () => {
      let raw: string;
      try {
        raw = await fs.readFile(this.filename(), "utf8");
      } catch (error) {
        if (isMissingFile(error)) {
          this.states = [];
          return;
        }
        throw error;
      }
      const data: unknown = JSON.parse(raw);
      if (!object(data) || data.version !== 1 || !Array.isArray(data.operations))
        throw new LibraryStorageError("invalid-registry", "迁移交接记录损坏，原文件已保留");
      const ids = new Set<string>();
      for (const item of data.operations) {
        if (
          !object(item) ||
          !validRequest(item.request) ||
          ids.has(item.request.id) ||
          !isAbsoluteDirectory(item.sourceRoot) ||
          !["queued", "running", "failed", "complete"].includes(String(item.status)) ||
          typeof item.phase !== "string" ||
          !(libraryMovePhases as readonly string[]).includes(item.phase) ||
          typeof item.locationChanged !== "boolean" ||
          ![item.copiedBytes, item.totalBytes].every(
            value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ) ||
          !Array.isArray(item.retainedSource) ||
          !item.retainedSource.every(isAbsoluteDirectory) ||
          !Array.isArray(item.retainedCandidates) ||
          !item.retainedCandidates.every(isAbsoluteDirectory) ||
          (item.error !== undefined && typeof item.error !== "string") ||
          (item.errorCode !== undefined && typeof item.errorCode !== "string") ||
          (item.interrupted !== undefined && typeof item.interrupted !== "boolean")
        )
          throw new LibraryStorageError("invalid-registry", "迁移交接记录无法确认，已保留源与候选");
        ids.add(item.request.id);
      }
      this.states = structuredClone(data.operations) as LibraryMoveState[];
    })().catch(error => {
      this.loading = undefined;
      throw error;
    }));
  }
  private save(): Promise<void> {
    const value = structuredClone(this.states ?? []);
    const operation = this.saving.then(() =>
      writeJsonAtomically(this.filename(), { version: 1, operations: value })
    );
    this.saving = operation.catch(() => undefined);
    return operation;
  }
  async snapshot(): Promise<LibraryMoveSnapshot> {
    await this.load();
    return { blocking: this.blocking, operations: structuredClone(this.states ?? []) };
  }
  async schedule(request: MoveLibraryRequest): Promise<void> {
    if (this.scheduling || this.blocking)
      throw new LibraryStorageError("busy", "已有数据库迁移正在准备");
    if (!validRequest(request)) throw new LibraryStorageError("invalid-path", "数据库迁移请求无效");
    this.scheduling = true;
    console.info("[LibraryStorage] 准备迁移重启交接", {
      operationId: request.id,
      database: request.name,
      target: request.target,
    });
    try {
      await this.load();
      const location = this.deps.registry.location(request.name);
      const existing = this.states?.find(item => item.request.id === request.id);
      const fixedRequest = ({ id, name, locationId, target }: MoveLibraryRequest) => ({
        id,
        name,
        locationId,
        target,
      });
      if (
        existing &&
        JSON.stringify(fixedRequest(existing.request)) !== JSON.stringify(fixedRequest(request))
      )
        throw new LibraryStorageError("conflict", "同一迁移请求不能更改目标或数据库");
      if (existing?.request.recoveryCacheFiles || request.recoveryCacheFiles)
        request = {
          ...request,
          recoveryCacheFiles: [
            ...new Set([
              ...(existing?.request.recoveryCacheFiles ?? []),
              ...(request.recoveryCacheFiles ?? []),
            ]),
          ].sort(),
        };
      if (existing?.status === "complete") return;
      if (location.locationId !== request.locationId && location.operationId !== request.id)
        throw new LibraryStorageError("stale-location", "数据库位置已改变，请重新打开后重试");
      if (
        this.states?.some(
          item =>
            item.request.id !== request.id &&
            (item.status === "queued" || item.status === "running")
        )
      )
        throw new LibraryStorageError("busy", "请先完成已交接的数据库迁移");
      const target = await this.deps.registry.validateTarget(request.target, location.id);
      if (
        location.operationId !== request.id &&
        (containsPath(location.root, target) || containsPath(target, location.root))
      )
        throw new LibraryStorageError("invalid-path", "新旧数据库目录不能相同或互相包含");
      if (target !== request.target)
        throw new LibraryStorageError("invalid-path", "请选择真实的数据库目标目录");
      const journal = await readMigrationJob(
        path.join(this.deps.directory(), request.id + ".move.json")
      );
      if (journal && (journal.source.id !== location.id || journal.target !== target))
        throw new LibraryStorageError("conflict", "迁移回执与当前请求不匹配");
      if (!journal) {
        const info = await fs.lstat(target).catch(error => {
          if (isMissingFile(error)) return null;
          throw error;
        });
        if (
          info &&
          (!info.isDirectory() || info.isSymbolicLink() || (await fs.readdir(target)).length)
        )
          throw new LibraryStorageError("conflict", "目标文件夹必须为空，已有内容不会被覆盖");
      }
      const previousStates = structuredClone(this.states ?? []);
      let armed = false;
      try {
        await this.deps.restartStrictly(async () => {
          this.deps.registry.location(location.name, location.locationId);
          const state: LibraryMoveState = {
            request: structuredClone(request),
            sourceRoot: existing?.sourceRoot ?? location.root,
            status: "queued",
            phase: "checking",
            copiedBytes: 0,
            totalBytes: 0,
            locationChanged: location.operationId === request.id,
            retainedSource: existing?.retainedSource ?? [],
            retainedCandidates: existing?.retainedCandidates ?? [],
          };
          const previous = this.states ?? [];
          this.states = [...previous.filter(item => item.request.id !== request.id), state];
          try {
            await this.save();
            armed = true;
            console.info("[LibraryStorage] 迁移重启交接已保存", { operationId: request.id });
          } catch (error) {
            this.states = previous;
            throw error;
          }
        }, request);
      } catch (error) {
        if (armed) {
          this.states = previousStates;
          await this.save();
        }
        throw error;
      }
    } catch (error) {
      console.error("[LibraryStorage] 迁移重启交接失败", {
        operationId: request.id,
        stack: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
      throw error;
    } finally {
      this.scheduling = false;
    }
  }
  resumeBeforeLibraries(): Promise<void> {
    if (this.startup) return this.startup;
    this.blocking = true;
    return (this.startup = this.resume().finally(() => {
      this.blocking = false;
    }));
  }
  private async resume(): Promise<void> {
    await this.load();
    for (const state of this.states ?? []) {
      if (state.status !== "queued" && state.status !== "running") continue;
      console.info("[LibraryStorage] 启动时恢复迁移", {
        operationId: state.request.id,
        database: state.request.name,
        phase: state.phase,
        status: state.status,
      });
      try {
        if (state.status === "running") state.interrupted = true;
        state.status = "running";
        delete state.activity;
        await this.save();
        const migration = this.deps.create(
          (phase, copiedBytes, totalBytes) =>
            Object.assign(state, { phase, copiedBytes, totalBytes }),
          state.request,
          activity => {
            if (activity) state.activity = activity;
            else delete state.activity;
          }
        );
        const result = await migration.move(state.request);
        await this.finished(state, result);
      } catch (error) {
        console.error("[LibraryStorage] 迁移失败", {
          operationId: state.request.id,
          database: state.request.name,
          phase: state.phase,
          stack: error instanceof Error ? (error.stack ?? error.message) : String(error),
        });
        state.status = "failed";
        delete state.activity;
        state.error = error instanceof Error ? error.message : String(error);
        if (error instanceof LibraryStorageError) state.errorCode = error.code;
        else delete state.errorCode;
        delete state.interrupted;
        state.locationChanged =
          this.deps.registry.snapshot().libraries.find(item => item.name === state.request.name)
            ?.operationId === state.request.id;
        try {
          const job = await readMigrationJob(
            path.join(this.deps.directory(), state.request.id + ".move.json")
          );
          if (job) {
            const candidates = [...job.retainedCandidates, job.staging];
            state.retainedCandidates = (
              await Promise.all(
                candidates.map(async filename =>
                  (await fs.lstat(filename).catch(error => {
                    if (isMissingFile(error)) return null;
                    throw error;
                  }))
                    ? filename
                    : null
                )
              )
            ).filter((filename): filename is string => filename !== null);
            if (state.locationChanged && (await fs.lstat(state.sourceRoot).catch(() => null)))
              state.retainedSource = [state.sourceRoot];
          }
        } catch (receiptError) {
          console.warn("[LibraryStorage] 保全目录记录暂未读取，保留迁移日志", receiptError);
        }
        await this.save().catch(writeError =>
          console.warn("[LibraryStorage] 迁移结果暂未写入，保留交接记录", writeError)
        );
      }
    }
  }
  private async finished(state: LibraryMoveState, result: MovedLibrary): Promise<void> {
    state.status = "complete";
    state.phase = "complete";
    delete state.activity;
    state.locationChanged = true;
    delete state.error;
    delete state.errorCode;
    delete state.interrupted;
    const retained = result.retainedSource.map(relative =>
      path.resolve(state.sourceRoot, relative)
    );
    state.retainedSource = (
      await Promise.all(
        retained.map(async filename =>
          (await fs.lstat(filename).catch(error => {
            if (isMissingFile(error)) return null;
            throw error;
          }))
            ? filename
            : null
        )
      )
    ).filter((filename): filename is string => filename !== null);
    state.retainedCandidates = result.retainedCandidates;
    await this.save();
  }
}
