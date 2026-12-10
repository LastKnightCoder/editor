import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  CreatedLibrary,
  CreateLibraryRequest,
  LibraryCatalogSnapshot,
  LibraryLocation,
} from "@/commands/contracts/library-storage";
import type { LibraryRegistry } from "./registry";
import type { LibraryCreation } from "./creation";
import type { LibraryDatabaseFiles } from "./database-files";
import { isMissingFile, LibraryStorageError } from "./error";
import { libraryNameKey } from "./files";
import type { ModelStorageKind } from "@/commands/contracts/model-storage";
import { recoverLibraryDownload } from "./sync-download";

interface CatalogDependencies {
  registry: LibraryRegistry;
  creation: LibraryCreation;
  database: LibraryDatabaseFiles;
  appDirectory(): string;
  probeLegacy(filename: string): Promise<{ sourceId?: string } | null>;
  configuredLegacyNames?(): Promise<string[]>;
  legacyModelDirectories?(): Promise<Partial<Record<ModelStorageKind, string>>>;
}

/** 本机库清单来自真实文件和位置登记，不从界面默认值推断已有数据库。 */
export class LibraryCatalog {
  private initialization?: Promise<void>;

  constructor(private readonly deps: CatalogDependencies) {}

  async read(): Promise<LibraryCatalogSnapshot> {
    await this.initialize();
    const snapshot = this.deps.registry.snapshot();
    return {
      ...snapshot,
      libraries: snapshot.libraries.filter(item => !item.detached),
      defaultParent: path.join(this.deps.appDirectory(), "libraries"),
    };
  }

  async create(request: CreateLibraryRequest): Promise<CreatedLibrary> {
    await this.initialize();
    return this.deps.creation.create(request);
  }

  async open(directory: string): Promise<LibraryLocation> {
    await this.initialize();
    const inspected = await this.deps.registry.inspectDirectory(directory);
    const actual = await this.deps.database.inspect(
      path.join(inspected.root, inspected.marker.name)
    );
    if (actual.sourceId !== inspected.marker.sourceId)
      throw new LibraryStorageError("identity-mismatch", "数据库与目录标记的来源不匹配");
    return this.deps.registry.registerDirectory(inspected.root);
  }

  async relocate(name: string, locationId: string, directory: string): Promise<LibraryLocation> {
    await this.initialize();
    const location = this.deps.registry.location(name, locationId);
    const inspected = await this.deps.registry.inspectDirectory(directory);
    const actual = await this.deps.database.inspect(
      path.join(inspected.root, inspected.marker.name)
    );
    if (
      actual.sourceId !== location.sourceId ||
      inspected.marker.id !== location.id ||
      inspected.marker.sourceId !== location.sourceId ||
      inspected.marker.name !== location.name
    )
      throw new LibraryStorageError(
        "identity-mismatch",
        "所选目录不是原数据库的同一来源，未更改位置"
      );
    return this.deps.registry.commitMove(name, locationId, inspected.root, randomUUID(), true);
  }

  private initialize(): Promise<void> {
    return (this.initialization ??= this.discoverLegacy().catch(error => {
      this.initialization = undefined;
      throw error;
    }));
  }

  private async discoverLegacy(): Promise<void> {
    const registered = this.deps.registry.snapshot();
    const appDirectory = this.deps.appDirectory();
    const entries = await fs.readdir(appDirectory, { withFileTypes: true }).catch(error => {
      if (isMissingFile(error)) return [];
      throw error;
    });
    const libraries: Array<{
      name: string;
      sourceId?: string;
      modelDirectories?: Partial<Record<ModelStorageKind, string>>;
    }> = [];
    const modelDirectories = await this.deps.legacyModelDirectories?.();
    for (const entry of entries) {
      if (!/\.db$/i.test(entry.name)) continue;
      const existing = registered.libraries.find(
        item => item.name.toLowerCase() === entry.name.toLowerCase()
      );
      if (existing?.layout === "directory") continue;
      if (existing) await recoverLibraryDownload(this.deps.registry, existing.name);
      if (!entry.isFile() || entry.isSymbolicLink())
        throw new LibraryStorageError(
          "invalid-path",
          "旧数据库位置包含目录或链接，请先确认数据位置"
        );
      const identity = await this.deps.probeLegacy(path.join(appDirectory, entry.name));
      if (identity)
        libraries.push({
          name: entry.name,
          ...identity,
          ...(modelDirectories ? { modelDirectories } : {}),
        });
    }
    for (const name of (await this.deps.configuredLegacyNames?.()) ?? []) {
      if (
        !registered.libraries.some(item => libraryNameKey(item.name) === libraryNameKey(name)) &&
        !libraries.some(item => libraryNameKey(item.name) === libraryNameKey(name))
      ) {
        console.warn("[LibraryStorage] 已配置的旧库文件不可访问，保留原位置登记", { name });
        libraries.push({ name, ...(modelDirectories ? { modelDirectories } : {}) });
      }
    }
    if (libraries.length)
      await this.deps.registry.registerLegacy(libraries, { allowMissing: true });
  }
}
