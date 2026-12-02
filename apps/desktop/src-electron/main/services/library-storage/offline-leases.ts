import fs from "node:fs/promises";
import path from "node:path";
import { acquireDatabaseSyncLock, assertDatabaseSyncLockOwned } from "@tau/db-schema/sync";
import type { LibraryLocation, MoveLibraryRequest } from "@/commands/contracts/library-storage";
import type { LibraryRegistry } from "./registry";
import { readLibraryMarker } from "./registry";
import { readMigrationJob } from "./migration-journal";
import { containsPath } from "./files";
import { isMissingFile } from "./error";

/** 使用与 CLI 相同的文件锁；锁目录只在仍持有租约且为空时从迁移清单排除。 */
export class OfflineLibraryLeases {
  private readonly held = new Map<string, () => void>();
  constructor(
    private readonly registry: LibraryRegistry,
    private readonly directory: () => string
  ) {}

  async acquire(
    location: LibraryLocation,
    request: MoveLibraryRequest
  ): Promise<() => Promise<void>> {
    const journal = await readMigrationJob(path.join(this.directory(), request.id + ".move.json"));
    const roots = [location.root, ...(journal ? [journal.source.root] : [])];
    try {
      for (const other of this.registry.snapshot().libraries) {
        if (!roots.some(root => containsPath(root, other.root) || containsPath(other.root, root)))
          continue;
        if (await this.exists(other.root)) this.lock(other.root, other.name);
      }
      if (journal && (await this.exists(journal.source.root)))
        this.lock(journal.source.root, journal.source.name);
      if (await this.exists(request.target)) {
        const marker = await readLibraryMarker(request.target).catch(error => {
          if (isMissingFile(error) || (error as { code?: string }).code === "unavailable")
            return null;
          throw error;
        });
        if (
          marker &&
          marker.id === location.id &&
          marker.name === location.name &&
          marker.sourceId === location.sourceId
        )
          this.lock(request.target, location.name);
      }
    } catch (error) {
      await this.release();
      throw error;
    }
    return async () => {
      await this.release();
      if (
        location.layout === "directory" &&
        this.registry.location(location.name).root !== location.root
      )
        await fs.rmdir(location.root).catch(() => undefined);
      if (
        journal?.source.layout === "directory" &&
        journal.source.root !== this.registry.location(location.name).root
      )
        await fs.rmdir(journal.source.root).catch(() => undefined);
    };
  }
  private async exists(root: string): Promise<boolean> {
    return Boolean(
      await fs.lstat(root).catch(error => {
        if (isMissingFile(error)) return null;
        throw error;
      })
    );
  }
  lock(root: string, name: string): void {
    const filename = path.join(root, name);
    if (!this.held.has(filename)) this.held.set(filename, acquireDatabaseSyncLock(filename));
    assertDatabaseSyncLockOwned(filename);
  }
  unlock(root: string, name: string): void {
    const filename = path.join(root, name),
      release = this.held.get(filename);
    if (!release) return;
    this.held.delete(filename);
    release();
  }
  assertSource(location: LibraryLocation): void {
    assertDatabaseSyncLockOwned(path.join(location.root, location.name));
  }
  exclusions(location: LibraryLocation, root: string): string[] {
    const filename = path.join(root, location.name);
    if (!this.held.has(filename)) return [];
    assertDatabaseSyncLockOwned(filename);
    return [location.name + ".lock"];
  }
  private async release(): Promise<void> {
    const errors: unknown[] = [];
    for (const [filename, release] of [...this.held].reverse()) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
      this.held.delete(filename);
    }
    if (errors.length) throw errors[0];
  }
}
