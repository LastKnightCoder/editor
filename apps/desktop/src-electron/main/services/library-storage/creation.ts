import fs from "node:fs/promises";
import { makeLibraryDirectoryPrivate } from "./platform-directories";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  LibraryDirectoryMarker,
  CreateLibraryRequest,
  CreatedLibrary,
} from "@/commands/contracts/library-storage";
export type { CreateLibraryRequest, CreatedLibrary } from "@/commands/contracts/library-storage";
import type { LibraryDatabaseFiles } from "./database-files";
import { isMissingFile, LibraryStorageError } from "./error";
import {
  canonicalDirectory,
  isAbsoluteDirectory,
  libraryNameKey,
  normalizeLibraryName,
  writeJsonAtomically,
} from "./files";
import type { LibraryRegistry } from "./registry";

interface CreationJournal {
  version: 1;
  id: string;
  name: string;
  target: string;
  staging: string;
  marker: LibraryDirectoryMarker;
  state: "preparing" | "ready" | "published" | "committed";
  retainedCandidates: string[];
}

interface CreationDependencies {
  registry: LibraryRegistry;
  transactionsDirectory(): string;
  database: LibraryDatabaseFiles;
}

const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z\d_-]{1,128}$/.test(value);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parseJournal(
  value: unknown,
  request: CreateLibraryRequest,
  target: string
): CreationJournal {
  if (
    !object(value) ||
    value.version !== 1 ||
    value.id !== request.id ||
    value.name !== request.name ||
    value.target !== target ||
    !isAbsoluteDirectory(value.staging) ||
    path.dirname(value.staging) !== path.dirname(target) ||
    !path.basename(value.staging).startsWith(".tau-library-create-") ||
    !["preparing", "ready", "published", "committed"].includes(String(value.state)) ||
    !object(value.marker) ||
    value.marker.format !== "tau-library" ||
    value.marker.version !== 1 ||
    !validId(value.marker.id) ||
    value.marker.name !== request.name ||
    (value.marker.sourceId !== undefined && !validId(value.marker.sourceId)) ||
    !Array.isArray(value.retainedCandidates) ||
    !value.retainedCandidates.every(
      item =>
        isAbsoluteDirectory(item) &&
        path.dirname(item) === path.dirname(target) &&
        path.basename(item).startsWith(".tau-library-create-")
    )
  )
    throw new LibraryStorageError("invalid-registry", "建库记录无法确认，已保留候选目录");
  return {
    version: 1,
    id: request.id,
    name: request.name,
    target,
    staging: value.staging,
    marker: {
      format: "tau-library",
      version: 1,
      id: value.marker.id,
      name: request.name,
      ...(typeof value.marker.sourceId === "string" ? { sourceId: value.marker.sourceId } : {}),
    },
    state: value.state as CreationJournal["state"],
    retainedCandidates: [...value.retainedCandidates],
  };
}

export class LibraryCreation {
  private readonly operations = new Map<
    string,
    { fingerprint: string; promise: Promise<CreatedLibrary> }
  >();
  private readonly names = new Set<string>();

  constructor(private readonly deps: CreationDependencies) {}

  async create(input: CreateLibraryRequest): Promise<CreatedLibrary> {
    if (
      !input ||
      !validId(input.id) ||
      !isAbsoluteDirectory(input.parent) ||
      (input.replaces !== undefined &&
        (!object(input.replaces) ||
          typeof input.replaces.name !== "string" ||
          typeof input.replaces.locationId !== "string"))
    )
      throw new LibraryStorageError("invalid-path", "建库请求无效");
    const request = { ...input, name: normalizeLibraryName(input.name) };
    const parent = await canonicalDirectory(input.parent);
    const target = path.join(parent, request.name.replace(/\.db$/, ""));
    const fingerprint = JSON.stringify([request.name, target]);
    const running = this.operations.get(request.id);
    if (running) {
      if (running.fingerprint !== fingerprint)
        throw new LibraryStorageError("conflict", "同一建库请求不能更改名称或位置");
      return running.promise;
    }
    const key = libraryNameKey(request.name);
    if (this.names.has(key)) throw new LibraryStorageError("busy", "该数据库正在创建，请稍后重试");
    this.names.add(key);
    const promise = this.run(request, target).finally(() => {
      this.names.delete(key);
      this.operations.delete(request.id);
    });
    this.operations.set(request.id, { fingerprint, promise });
    return promise;
  }

  private async run(request: CreateLibraryRequest, target: string): Promise<CreatedLibrary> {
    const filename = path.join(this.deps.transactionsDirectory(), request.id + ".create.json");
    let journal: CreationJournal | undefined;
    try {
      journal = parseJournal(JSON.parse(await fs.readFile(filename, "utf8")), request, target);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
    const libraries = this.deps.registry.snapshot().libraries;
    const replaced =
      request.replaces && !libraries.some(item => item.operationId === request.id)
        ? await this.deps.registry.replaceableLocation(
            request.replaces.name,
            request.replaces.locationId
          )
        : undefined;
    const registered = libraries.find(
      item =>
        item.id !== replaced?.id &&
        (item.operationId === request.id ||
          libraryNameKey(item.name) === libraryNameKey(request.name))
    );
    if (registered) {
      if (
        registered.operationId !== request.id ||
        registered.name !== request.name ||
        registered.root !== target
      )
        throw new LibraryStorageError("conflict", "已有同名数据库，请使用其他名称");
      await this.verifyCandidate(target, {
        id: registered.id,
        name: registered.name,
        sourceId: registered.sourceId,
      });
      return { location: registered, retainedCandidates: journal?.retainedCandidates ?? [] };
    }
    await this.deps.registry.validateTarget(target, replaced?.id);

    if (journal && journal.state !== "preparing") {
      const staged = await fs.lstat(journal.staging).catch(error => {
        if (isMissingFile(error)) return null;
        throw error;
      });
      if (journal.state === "ready" && staged) {
        await this.verifyCandidate(journal.staging, journal.marker);
        await this.requireEmptyTarget(target);
      } else {
        await this.verifyCandidate(target, journal.marker);
        journal.state = "published";
      }
    } else {
      await this.requireEmptyTarget(target);
      const retainedCandidates = journal ? [...journal.retainedCandidates, journal.staging] : [];
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const staging = await fs.mkdtemp(path.join(path.dirname(target), ".tau-library-create-"));
      journal = {
        version: 1,
        id: request.id,
        name: request.name,
        target,
        staging,
        marker: { format: "tau-library", version: 1, id: randomUUID(), name: request.name },
        state: "preparing",
        retainedCandidates,
      };
      await writeJsonAtomically(filename, journal);
      await makeLibraryDirectoryPrivate(staging);
      const identity = await this.deps.database.create(path.join(staging, request.name));
      journal.marker.sourceId = identity.sourceId;
      await writeJsonAtomically(path.join(staging, "library.json"), journal.marker);
      await this.verifyCandidate(staging, journal.marker);
      journal.state = "ready";
      await writeJsonAtomically(filename, journal);
    }

    if (journal.state === "ready") {
      await this.deps.registry.validateTarget(target, replaced?.id);
      try {
        const info = await fs.lstat(target);
        if (!info.isDirectory() || info.isSymbolicLink() || (await fs.readdir(target)).length)
          throw new LibraryStorageError("conflict", "目标目录已有内容，不能覆盖");
        await fs.rmdir(target);
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
      await fs.rename(journal.staging, target);
      journal.state = "published";
      await writeJsonAtomically(filename, journal);
    }
    const location = await this.deps.registry.registerDirectory(
      target,
      request.id,
      replaced && request.replaces
    );
    journal.state = "committed";
    await writeJsonAtomically(filename, journal).catch(error =>
      console.warn("[LibraryStorage] 库已登记，建库日志等待下次核对", error)
    );
    return { location, retainedCandidates: journal.retainedCandidates };
  }

  private async requireEmptyTarget(target: string): Promise<void> {
    const info = await fs.lstat(target).catch(error => {
      if (isMissingFile(error)) return null;
      throw error;
    });
    if (info && (!info.isDirectory() || info.isSymbolicLink() || (await fs.readdir(target)).length))
      throw new LibraryStorageError("conflict", "目标目录已有内容，不能覆盖");
  }

  private async verifyCandidate(
    directory: string,
    expected: Pick<LibraryDirectoryMarker, "id" | "name" | "sourceId">
  ): Promise<void> {
    const { marker } = await this.deps.registry.inspectDirectory(directory);
    if (
      marker.id !== expected.id ||
      marker.name !== expected.name ||
      marker.sourceId !== expected.sourceId
    )
      throw new LibraryStorageError("identity-mismatch", "建库候选身份不匹配，不能接管或覆盖");
    const actual = await this.deps.database.inspect(path.join(directory, marker.name));
    if (actual.sourceId !== expected.sourceId)
      throw new LibraryStorageError("identity-mismatch", "主库来源与目录标记不匹配");
  }
}
