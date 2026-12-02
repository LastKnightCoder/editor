import type Database from "better-sqlite3";
import { open, mkdir, lstat, readFile, rename, rm } from "node:fs/promises";
import { join, isAbsolute } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  readResourceManifest,
  resourceReferenceId,
  RESOURCE_REFERENCE_PREFIX,
} from "@tau/db-schema/replication";
import {
  CHUNK_BYTES,
  MANIFEST_BYTES,
  STORAGE_PROTOCOL,
  rootPayload,
  type ChunkManifest,
} from "@tau/db-schema/sync-protocol";
import { readLocalFileSlice } from "../../services/chunked-sync";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";
import { libraryObjectRoot } from "@tau/database-replication/transport";
import type { ReplicaStore } from "@tau/database-replication/store";

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
type Check = () => void;
export interface ReplicaResourceProgress {
  readonly examined: number;
  readonly pending: number;
  readonly failed: readonly { id: string; error: string }[];
}

/** 清单随业务库复制，文件和校验过的分片留在宿主目录，重开可继续未完成传输。 */
export class ReplicaResourceFiles {
  private after = "";
  private readonly root: string;
  private readonly published = new Set<string>();
  private readonly completed = new Set<string>();
  private readonly failures = new Map<string, string>();
  constructor(
    private readonly store: Pick<ReplicaStore, "configuration" | "driver" | "write">,
    readonly directory: string,
    private readonly provider: ReplicaObjectProvider
  ) {
    if (!isAbsolute(directory)) throw new Error("资源缓存目录必须是绝对路径");
    this.root = `${libraryObjectRoot(store.configuration.source, store.configuration.epoch)}resources/`;
  }
  private get db(): Database.Database {
    return this.store.driver.db;
  }
  private checked(check: Check) {
    check();
    if (!this.db.open) throw new Error("资源所属资料库已关闭");
  }
  private async directories(check: Check) {
    this.checked(check);
    for (const path of [
      this.directory,
      join(this.directory, "chunks"),
      join(this.directory, "blobs"),
    ]) {
      await mkdir(path, { recursive: true });
      this.checked(check);
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("资源缓存目录不是普通目录");
    }
    this.checked(check);
  }
  private chunkPath(hash: string) {
    return join(this.directory, "chunks", `${hash}.part`);
  }
  private filePath(id: string) {
    return join(this.directory, "blobs", `${id}.bin`);
  }
  private object(hash: string) {
    return `${this.root}chunks/${hash}.bin`;
  }
  private rememberPublished(hash: string) {
    this.published.add(hash);
    if (this.published.size > 4096) {
      const oldest = this.published.values().next().value;
      if (oldest) this.published.delete(oldest);
    }
  }
  private async atomic(path: string, bytes: Uint8Array, check: Check) {
    const temporary = `${path}.${randomUUID()}.tmp`,
      file = await open(temporary, "wx", 0o600);
    try {
      this.checked(check);
      await file.writeFile(bytes);
      await file.sync();
      await file.close();
      this.checked(check);
      await rename(temporary, path);
    } finally {
      await file.close().catch(() => undefined);
      await rm(temporary, { force: true });
    }
  }
  private async chunk(hash: string, length: number, check: Check): Promise<Uint8Array | undefined> {
    this.checked(check);
    const path = this.chunkPath(hash);
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== length) return;
      const bytes = await readFile(path);
      this.checked(check);
      return bytes.length === length && digest(bytes) === hash ? bytes : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private manifest(id: string) {
    const value = this.db.prepare("SELECT manifest FROM resource_blobs WHERE id=?").pluck().get(id);
    if (value === undefined) return;
    if (typeof value !== "string") throw new Error("资源清单不是文本");
    const manifest = readResourceManifest(JSON.parse(value), digest);
    if (manifest.rootHash !== id) throw new Error("资源身份与清单不一致");
    return manifest;
  }
  private remember(manifest: ChunkManifest, check: Check) {
    this.checked(check);
    const known = this.db
      .prepare(
        "SELECT b.manifest,f.file_path FROM resource_blobs b JOIN resource_local_files f ON f.blob_id=b.id WHERE b.id=?"
      )
      .get(manifest.rootHash) as { manifest: string; file_path: string } | undefined;
    if (
      known?.manifest === canonicalJson(manifest) &&
      known.file_path === this.filePath(manifest.rootHash)
    )
      return;
    this.store.write(db => {
      db.prepare("INSERT OR IGNORE INTO resource_blobs(id,manifest)VALUES(?,?)").run(
        manifest.rootHash,
        canonicalJson(manifest)
      );
      const saved = db
        .prepare("SELECT manifest FROM resource_blobs WHERE id=?")
        .pluck()
        .get(manifest.rootHash);
      if (saved !== canonicalJson(manifest)) throw new Error("相同资源身份的清单不同");
      db.prepare(
        "INSERT INTO resource_local_files(blob_id,file_path)VALUES(?,?) ON CONFLICT(blob_id)DO UPDATE SET file_path=excluded.file_path WHERE file_path IS NOT excluded.file_path"
      ).run(manifest.rootHash, this.filePath(manifest.rootHash));
    });
  }
  private forget(id: string, check: Check) {
    this.checked(check);
    this.store.write(db => db.prepare("DELETE FROM resource_local_files WHERE blob_id=?").run(id));
  }
  private async verifyFile(manifest: ChunkManifest, check: Check): Promise<boolean> {
    const path = this.filePath(manifest.rootHash);
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== manifest.size) return false;
      const file = await open(path, "r");
      try {
        let offset = 0;
        for (const chunk of manifest.chunks) {
          this.checked(check);
          const bytes = Buffer.alloc(chunk.size);
          let total = 0;
          while (total < bytes.length) {
            const read = await file.read(bytes, total, bytes.length - total, offset + total);
            if (!read.bytesRead) return false;
            total += read.bytesRead;
          }
          if (digest(bytes) !== chunk.sha256) return false;
          offset += bytes.length;
        }
        this.checked(check);
        return true;
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  private async assemble(manifest: ChunkManifest, check: Check) {
    const path = this.filePath(manifest.rootHash);
    if (await this.verifyFile(manifest, check)) return true;
    this.forget(manifest.rootHash, check);
    const temporary = `${path}.${randomUUID()}.tmp`,
      file = await open(temporary, "wx", 0o600);
    try {
      for (const part of manifest.chunks) {
        const bytes = await this.chunk(part.sha256, part.size, check);
        if (!bytes) return false;
        await file.writeFile(bytes);
      }
      await file.sync();
      await file.close();
      this.checked(check);
      await rename(temporary, path);
      return true;
    } finally {
      await file.close().catch(() => undefined);
      await rm(temporary, { force: true });
    }
  }
  async importFile(path: string, check: Check = () => undefined): Promise<string> {
    if (!isAbsolute(path)) throw new Error("导入资源必须使用明确的本机绝对路径");
    await this.directories(check);
    const file = await open(path, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || !Number.isSafeInteger(before.size))
        throw new Error("资源来源不是普通文件");
      const manifest: ChunkManifest = {
        format: STORAGE_PROTOCOL.format,
        version: STORAGE_PROTOCOL.version,
        name: "resource",
        size: before.size,
        rootHash: "",
        chunks: [],
      };
      for (let offset = 0; offset < before.size; offset += CHUNK_BYTES) {
        this.checked(check);
        const bytes = Buffer.alloc(Math.min(CHUNK_BYTES, before.size - offset));
        let total = 0;
        while (total < bytes.length) {
          const read = await file.read(bytes, total, bytes.length - total, offset + total);
          if (!read.bytesRead) throw new Error("资源导入期间文件缩短，原资料保留");
          total += read.bytesRead;
        }
        const hash = digest(bytes);
        if (!(await this.chunk(hash, bytes.length, check)))
          await this.atomic(this.chunkPath(hash), bytes, check);
        manifest.chunks.push({ size: bytes.length, sha256: hash });
        if (manifest.chunks.length * 100 > MANIFEST_BYTES)
          throw new Error("资源清单超过容量，原文件保留");
      }
      manifest.rootHash = digest(rootPayload(manifest));
      readResourceManifest(manifest, digest);
      const after = await file.stat();
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw new Error("资源导入期间来源已变化，原资料保留");
      if (!(await this.assemble(manifest, check))) throw new Error("资源本机分片不完整");
      this.remember(manifest, check);
      return RESOURCE_REFERENCE_PREFIX + manifest.rootHash;
    } finally {
      await file.close();
    }
  }
  async resolve(reference: string, check: Check = () => undefined): Promise<string | undefined> {
    const id = resourceReferenceId(reference),
      manifest = this.manifest(id);
    if (!manifest) return;
    await this.directories(check);
    if (!(await this.verifyFile(manifest, check))) {
      this.forget(id, check);
      return;
    }
    this.remember(manifest, check);
    return this.filePath(id);
  }
  async transfer(reference: string, check: Check = () => undefined): Promise<boolean> {
    const id = resourceReferenceId(reference),
      manifest = this.manifest(id);
    if (!manifest) return false;
    await this.directories(check);
    const ready = await this.resolve(reference, check);
    let offset = 0;
    for (const part of manifest.chunks) {
      this.checked(check);
      let bytes = await this.chunk(part.sha256, part.size, check);
      if (!bytes && ready) {
        const local = await readLocalFileSlice(ready, offset, part.size);
        if (local && local.length === part.size && digest(local) === part.sha256) {
          bytes = local;
          await this.atomic(this.chunkPath(part.sha256), bytes, check);
        }
      }
      if (bytes) {
        if (!this.published.has(part.sha256)) {
          await this.provider.putImmutable(this.object(part.sha256), bytes);
          this.checked(check);
          this.rememberPublished(part.sha256);
        }
      } else {
        bytes = await this.provider.get(this.object(part.sha256));
        this.checked(check);
        if (!bytes) return false;
        if (bytes.length !== part.size || digest(bytes) !== part.sha256)
          throw new Error("资源分片内容校验失败，清单保留供重试");
        await this.atomic(this.chunkPath(part.sha256), bytes, check);
        this.rememberPublished(part.sha256);
      }
      offset += part.size;
    }
    if (!ready && !(await this.assemble(manifest, check))) return false;
    this.remember(manifest, check);
    return true;
  }
  async sync(check: Check = () => undefined, limit = 4): Promise<ReplicaResourceProgress> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32)
      throw new Error("资源同步分页超过预算");
    this.checked(check);
    let rows = this.db
      .prepare("SELECT id FROM resource_blobs WHERE id>? ORDER BY id LIMIT ?")
      .pluck()
      .all(this.after, limit) as string[];
    if (!rows.length && this.after) {
      this.after = "";
      rows = this.db
        .prepare("SELECT id FROM resource_blobs ORDER BY id LIMIT ?")
        .pluck()
        .all(limit) as string[];
    }
    for (const id of rows) {
      try {
        if (await this.transfer(RESOURCE_REFERENCE_PREFIX + id, check)) this.completed.add(id);
        else this.completed.delete(id);
        this.failures.delete(id);
      } catch (error) {
        this.checked(check);
        this.completed.delete(id);
        this.failures.set(id, error instanceof Error ? error.message : String(error));
      }
      this.after = id;
    }
    const total = Number(this.db.prepare("SELECT count(*) FROM resource_blobs").pluck().get());
    return {
      examined: rows.length,
      pending: Math.max(0, total - this.completed.size),
      failed: [...this.failures].map(([id, error]) => ({ id, error })),
    };
  }
}
