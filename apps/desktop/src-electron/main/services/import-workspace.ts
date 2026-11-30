import { NativeImportJob } from "./import-native-job";
import { openImportArchive } from "./import-archive";
import type { ImportFile } from "@tau/content-import";
import { ImportDatabaseReader } from "./import-database";
import Database from "better-sqlite3";
import { Entry, type ZipFile } from "yauzl";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, opendir, rm, rename, stat, lstat, mkdtemp, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID, createHash, type Hash } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { crc32 } from "node:zlib";
import { libraryExecution } from "./library-storage/host";
import { toLibraryResourceReference } from "@tau/shared/resource-path";
import sharp from "sharp";
import type { OnlineImportRequest } from "../../../shared/content-import-online";

const ignored = (name: string, directory: boolean) =>
  name.startsWith(".") ||
  (directory ? ["node_modules", "__MACOSX"] : ["Thumbs.db", "desktop.ini"]).includes(name);

export type AssetLocation = { kind: "source" | "disk"; path: string };

// SQLite 的匿名临时库在连接关闭时删除，页缓存有界。
export class ImportWorkspace {
  private db = new Database("");
  private readonly archives = new Map<
    string,
    { path: string; sourceName: string; origin: AssetLocation; version: string; depth: number }
  >();
  private readonly openArchives = new Set<ZipFile>();
  private readonly openingArchives = new Set<Promise<ZipFile>>();
  private openingReaders = 0;
  private openingWriters = 0;
  private readonly pendingWriters = new Set<Promise<void>>();
  private trackArchive(zip: ZipFile) {
    this.openArchives.add(zip);
    zip.once("close", () => this.openArchives.delete(zip));
    return zip;
  }
  private async openArchive(path: string, sourceName = path) {
    this.abort.signal.throwIfAborted();
    if (this.openArchives.size + this.openingArchives.size >= 16)
      throw new Error("压缩来源并行读取超过 16 项预算");
    const pending = openImportArchive(path, sourceName).then(async zip => {
      this.trackArchive(zip);
      if (this.abort.signal.aborted) {
        await this.closeArchive(zip);
        this.abort.signal.throwIfAborted();
      }
      return zip;
    });
    this.openingArchives.add(pending);
    try {
      return await pending;
    } finally {
      this.openingArchives.delete(pending);
    }
  }
  private closeArchive(zip: ZipFile) {
    if (!zip.isOpen) return Promise.resolve();
    const closed = new Promise<void>(resolve => zip.once("close", resolve));
    zip.close();
    return closed;
  }
  private readonly nativeReaders = new Map<string, NativeImportJob>();
  private readonly archiveExpansions = new Map<string, Promise<string>>();
  private readonly sourceFiles = new Map<string, Promise<string>>();
  private prefix = "";
  private abort = new AbortController();
  kind: "files" | "folder" | "zip";
  readonly root: string;
  private readonly selected: readonly string[];
  private readonly readers = new Map<
    string,
    { stream: Readable; iterator: AsyncIterator<Uint8Array>; version: () => Promise<void> }
  >();
  private readonly writers = new Map<
    string,
    { handle: FileHandle; path: string; fileName: string; size: number; hash: Hash }
  >();
  private staging?: Promise<string>;
  private closing?: Promise<void>;
  private sourceVersion = "";
  private readonly databaseFiles = new Map<string, Promise<string>>();
  private readonly databaseReaders = new Map<
    string,
    { reader: ImportDatabaseReader; path: string; version?: string; wal?: string }
  >();
  constructor(
    input: string | readonly string[],
    private readonly online?: OnlineImportRequest,
    private readonly destination?: string
  ) {
    this.selected = typeof input === "string" ? [input] : input;
    if (!this.selected.length) throw new Error("没有选择导入来源");
    this.root = this.selected[0];
    this.kind =
      this.selected.length === 1 && /\.(zip|textpack)$/i.test(this.root)
        ? "zip"
        : typeof input === "string" && !extname(input)
          ? "folder"
          : "files";
    this.db
      .exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-2048; PRAGMA temp_store=FILE;
      CREATE TABLE files (path TEXT PRIMARY KEY, entry TEXT, disk TEXT, size INTEGER, version TEXT);
      CREATE TABLE snapshots (path TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE source_budget (items INTEGER NOT NULL, bytes INTEGER NOT NULL);
      INSERT INTO source_budget VALUES(0,0);
      CREATE TRIGGER source_insert_budget BEFORE INSERT ON files WHEN NOT EXISTS(SELECT 1 FROM files WHERE path=NEW.path) BEGIN
        SELECT CASE WHEN length(NEW.path)>16384 OR (SELECT items>=100000 OR bytes+length(CAST(NEW.path AS BLOB))+length(CAST(coalesce(NEW.version,'') AS BLOB))+256>16777216 FROM source_budget)
          THEN RAISE(ABORT,'来源索引超过容量预算，请拆分后导入') END;
      END;
      CREATE TRIGGER source_insert_count AFTER INSERT ON files BEGIN
        UPDATE source_budget SET items=items+1,bytes=bytes+length(CAST(NEW.path AS BLOB))+length(CAST(coalesce(NEW.version,'') AS BLOB))+256;
      END;
      CREATE TRIGGER source_update_budget BEFORE UPDATE OF path,version ON files BEGIN
        SELECT CASE WHEN length(NEW.path)>16384 OR (SELECT bytes-length(CAST(OLD.path AS BLOB))-length(CAST(coalesce(OLD.version,'') AS BLOB))+length(CAST(NEW.path AS BLOB))+length(CAST(coalesce(NEW.version,'') AS BLOB))>16777216 FROM source_budget)
          THEN RAISE(ABORT,'来源索引超过容量预算，请拆分后导入') END;
      END;
      CREATE TRIGGER source_update_count AFTER UPDATE OF path,version ON files BEGIN
        UPDATE source_budget SET bytes=bytes-length(CAST(OLD.path AS BLOB))-length(CAST(coalesce(OLD.version,'') AS BLOB))+length(CAST(NEW.path AS BLOB))+length(CAST(coalesce(NEW.version,'') AS BLOB));
      END;
      CREATE TRIGGER source_delete_count AFTER DELETE ON files BEGIN
        UPDATE source_budget SET items=items-1,bytes=bytes-length(CAST(OLD.path AS BLOB))-length(CAST(coalesce(OLD.version,'') AS BLOB))-256;
      END;`);
  }

  async index() {
    const markers = new Set<string>();
    const marker = (set: Set<string>, path: string) => {
      if (set.size < 256 && path.length <= 4096) set.add(path);
    };
    const add = this.db.prepare("INSERT INTO files VALUES (?,?,?,?,?)");
    const addFile = async (path: string, disk: string) => {
      const info = await stat(disk);
      if (!info.isFile()) return;
      add.run(path, null, disk, info.size, this.versionOf(info));
    };
    const rootInfo = await stat(this.root);
    this.sourceVersion = this.versionOf(rootInfo);
    if (rootInfo.isFile() && this.selected.length === 1 && this.kind !== "zip") {
      const handle = await open(this.root, "r");
      try {
        const signature = Buffer.alloc(4);
        const { bytesRead } = await handle.read(signature, 0, 4, 0);
        if (
          bytesRead === 4 &&
          [0x04034b50, 0x06054b50, 0x08074b50].includes(signature.readUInt32LE())
        )
          this.kind = "zip";
      } finally {
        await handle.close();
      }
    }
    if (rootInfo.isDirectory() && this.selected.length === 1) {
      // The picker can select a directory whose name contains a dot.
      this.kind = "folder";
      const walk = async (relative: string, depth = 0) => {
        if (depth > 128) throw new Error("来源目录超过 128 层预算，请拆分后导入");
        for await (const entry of await opendir(join(this.root, relative))) {
          this.abort.signal.throwIfAborted();
          if (ignored(entry.name, entry.isDirectory())) {
            if (!relative) marker(markers, entry.name);
            continue;
          }
          const path = relative ? relative + "/" + entry.name : entry.name;
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) await walk(path, depth + 1);
          else await addFile(path, join(this.root, path));
        }
      };
      await walk("");
    } else if (this.kind === "zip") {
      const zip = await this.openArchive(this.root);
      if (this.abort.signal.aborted) {
        zip.close();
        this.abort.signal.throwIfAborted();
      }
      this.archives.set("root", {
        path: this.root,
        sourceName: this.root,
        origin: { kind: "disk", path: this.root },
        version: this.sourceVersion,
        depth: 0,
      });
      let root: string | undefined;
      const nestedMarkers = new Set<string>();
      try {
        for await (const entry of zip.eachEntry()) {
          this.abort.signal.throwIfAborted();
          if (
            /^[\\/]|^[a-z]:/i.test(entry.fileName) ||
            entry.fileName.includes("\\") ||
            entry.fileName.split("/").includes("..")
          )
            throw new Error("压缩包包含越界路径");
          const segments = entry.fileName.split("/").filter(segment => segment && segment !== ".");
          const directory = entry.fileName.endsWith("/");
          const skip = segments.findIndex((name, i) =>
            ignored(name, directory || i < segments.length - 1)
          );
          if (skip >= 0) {
            if (skip === 0) marker(markers, segments[0]);
            if (skip === 1) marker(nestedMarkers, segments.slice(0, 2).join("/"));
            continue;
          }
          if (directory) continue;
          const first = segments.length > 1 ? segments[0] : "";
          root = root === undefined || root === first ? first : "";
          const {
            compressedSize,
            uncompressedSize,
            generalPurposeBitFlag,
            compressionMethod,
            crc32: entryCrc32,
            relativeOffsetOfLocalHeader,
          } = entry;
          add.run(
            segments.join("/"),
            JSON.stringify({
              archive: "root",
              compressedSize,
              uncompressedSize,
              generalPurposeBitFlag,
              compressionMethod,
              crc32: entryCrc32,
              relativeOffsetOfLocalHeader,
            }),
            null,
            uncompressedSize,
            this.sourceVersion
          );
        }
      } finally {
        await this.closeArchive(zip);
      }
      if (root) {
        this.prefix = root + "/";
        markers.clear();
        for (const path of nestedMarkers)
          if (path.startsWith(this.prefix)) marker(markers, path.slice(this.prefix.length));
      }
    } else {
      this.kind = "files";
      let common: string | undefined = dirname(resolve(this.selected[0]));
      for (const path of this.selected) {
        while (common) {
          const candidate = relative(common, resolve(path));
          if (!isAbsolute(candidate) && candidate !== ".." && !candidate.startsWith(`..${sep}`))
            break;
          const parent = dirname(common);
          common = parent === common ? undefined : parent;
        }
      }
      for (const [index, path] of this.selected.entries()) {
        this.abort.signal.throwIfAborted();
        await addFile(
          common
            ? relative(common, resolve(path)).split(sep).join("/")
            : `${index + 1}/${basename(path)}`,
          resolve(path)
        );
      }
    }
    return {
      kind: this.kind,
      name:
        (this.online
          ? `${this.online.provider === "airtable" ? "Airtable" : "Notion"} ${this.online.source}`
          : "") ||
        this.prefix.slice(0, -1) ||
        (this.kind === "zip" ? basename(this.root).replace(/\.zip$/i, "") : basename(this.root)),
      markers: [...markers],
    };
  }

  paths(after: number, scope?: string) {
    const prefix = scope ? this.prefix + scope + "/" : "";
    const rows = this.db
      .prepare<
        [number, string, string],
        { id: number; path: string; size: number; version: string }
      >(
        "SELECT rowid AS id,path,size,version FROM files WHERE rowid > ? AND substr(path,1,length(?))=? ORDER BY rowid LIMIT 1024"
      )
      .all(after, prefix, prefix);
    return {
      after: rows.at(-1)?.id ?? after,
      files: rows.map(row => row.path.slice(this.prefix.length)),
      entries: rows.map(row => ({
        path: row.path.slice(this.prefix.length),
        size: row.size,
        version: row.version,
      })),
    };
  }

  save(path: string, body: string) {
    this.db.prepare("INSERT OR REPLACE INTO snapshots VALUES (?,?)").run(path, body);
  }
  load(path: string): string {
    const row = this.db
      .prepare<[string], { body: string }>("SELECT body FROM snapshots WHERE path=?")
      .get(path);
    if (!row) throw new Error("找不到导入预览中的文件：" + path);
    return row.body;
  }
  directoryOf(path: string): string {
    this.abort.signal.throwIfAborted();
    const row = this.db
      .prepare<[string], { disk: string | null }>("SELECT disk FROM files WHERE path=?")
      .get(this.prefix + path);
    if (!row?.disk) throw new Error("来源文件没有本机目录");
    return dirname(row.disk);
  }
  async relativeResource(document: string, url: string) {
    this.abort.signal.throwIfAborted();
    if (this.kind !== "files" || typeof url !== "string") return null;
    let name: string;
    try {
      name = decodeURIComponent(url.split(/[?#]/)[0]);
    } catch {
      return null;
    }
    if (!name || /^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(name) || name.includes("\0")) return null;
    const source = this.db
      .prepare("SELECT disk FROM files WHERE path=?")
      .get(this.prefix + document) as { disk: string | null } | undefined;
    if (!source?.disk) return null;
    try {
      const base = await realpath(dirname(source.disk)),
        target = await realpath(resolve(base, name));
      const within = relative(base, target);
      if (!within || isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`))
        return null;
      const info = await stat(target);
      if (!info.isFile()) return null;
      return {
        location: { kind: "disk" as const, path: target },
        fileName: basename(target),
        version: this.versionOf(info),
      };
    } catch (error) {
      this.abort.signal.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private async stream(location: AssetLocation): Promise<Readable> {
    this.abort.signal.throwIfAborted();
    if (location.kind === "disk") return createReadStream(location.path);
    const row = this.db
      .prepare<[string], { entry: string | null; disk: string | null }>(
        "SELECT entry,disk FROM files WHERE path=?"
      )
      .get(this.prefix + location.path);
    if (!row) throw new Error("来源中没有 " + location.path);
    if (!row.entry)
      return createReadStream(row.disk ?? join(this.root, location.path), {
        highWaterMark: 64 * 1024,
      });
    const metadata = JSON.parse(row.entry),
      archive = this.archives.get(metadata.archive);
    if (!archive) throw new Error("来源压缩包已关闭");
    if (!Number.isInteger(metadata.crc32) || metadata.crc32 < 0 || metadata.crc32 > 0xffffffff)
      throw new Error("压缩包条目缺少有效的 CRC");
    const zip = await this.openArchive(archive.path, archive.sourceName);
    let input: Readable;
    try {
      this.abort.signal.throwIfAborted();
      input = await zip.openReadStreamPromise(Object.assign(new Entry(), metadata));
    } catch (error) {
      await this.closeArchive(zip);
      throw error;
    }
    let checksum = 0;
    const verified = new Transform({
      transform(chunk, _encoding, done) {
        checksum = crc32(chunk, checksum);
        done(null, chunk);
      },
      flush(done) {
        done(checksum === metadata.crc32 ? undefined : new Error("压缩包条目 CRC 校验失败"));
      },
    });
    // The returned reader receives pipeline failures, including cancellation and CRC mismatch.
    void pipeline(input, verified, { signal: this.abort.signal })
      .catch(() => undefined)
      .finally(() => this.closeArchive(zip));
    return verified;
  }
  private versionOf(info: Awaited<ReturnType<typeof stat>>) {
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
  }
  async diskVersion(path: string) {
    this.abort.signal.throwIfAborted();
    return this.versionOf(await stat(path));
  }
  async verify(location: AssetLocation, expected?: string) {
    this.abort.signal.throwIfAborted();
    if (location.kind === "disk") {
      if (expected && this.versionOf(await stat(location.path)) !== expected)
        throw new Error("来源资源已变化，请重新扫描");
      return;
    }
    const row = this.db
      .prepare<[string], { disk: string | null; version: string; entry: string | null }>(
        "SELECT disk,version,entry FROM files WHERE path=?"
      )
      .get(this.prefix + location.path);
    if (!row) throw new Error("来源中没有 " + location.path);
    if (expected && expected !== row.version) throw new Error("来源资源已变化，请重新扫描");
    if (row.entry) {
      const archive = this.archives.get(JSON.parse(row.entry).archive);
      if (!archive) throw new Error("来源压缩包已关闭");
      await this.verify(archive.origin, archive.version);
    } else if (!row.disk || this.versionOf(await stat(row.disk)) !== row.version)
      throw new Error("来源资源已变化，请重新扫描");
  }
  async openReader(location: AssetLocation, version?: string) {
    if (this.readers.size + this.openingReaders >= 16)
      throw new Error("来源并行读取超过 16 项预算");
    this.openingReaders++;
    try {
      await this.verify(location, version);
      const stream = await this.stream(location);
      if (this.abort.signal.aborted) stream.destroy();
      this.abort.signal.throwIfAborted();
      const id = randomUUID();
      this.readers.set(id, {
        stream,
        iterator: stream[Symbol.asyncIterator](),
        version: () => this.verify(location, version),
      });
      return id;
    } finally {
      this.openingReaders--;
    }
  }
  async readChunk(id: string) {
    const reader = this.readers.get(id);
    if (!reader) throw new Error("来源读取已关闭");
    try {
      this.abort.signal.throwIfAborted();
      const next = await reader.iterator.next();
      if (next.done) {
        await reader.version();
        await this.closeReader(id);
        return null;
      }
      return next.value;
    } catch (error) {
      await this.closeReader(id);
      throw error;
    }
  }
  async closeReader(id: string) {
    const reader = this.readers.get(id);
    this.readers.delete(id);
    if (!reader) return;
    const closed = reader.stream.closed
      ? Promise.resolve()
      : new Promise<void>(resolve => reader.stream.once("close", resolve));
    reader.stream.destroy();
    await Promise.allSettled([closed, reader.iterator.return?.()]);
  }
  private async snapshotFile(path: string, version?: string) {
    const location: AssetLocation = { kind: "source", path };
    await this.verify(location, version);
    let pending = this.sourceFiles.get(path);
    if (!pending) {
      pending = (async () => {
        const writer = await this.beginStage(basename(path));
        try {
          const input = await this.stream(location),
            stop = () => input.destroy();
          this.abort.signal.addEventListener("abort", stop, { once: true });
          try {
            this.abort.signal.throwIfAborted();
            for await (const chunk of input) {
              this.abort.signal.throwIfAborted();
              await this.writeStage(writer, chunk);
            }
          } finally {
            this.abort.signal.removeEventListener("abort", stop);
            input.destroy();
          }
          await this.verify(location, version);
          const resource = await this.finishStage(writer);
          const row = this.db
            .prepare("SELECT disk FROM files WHERE path=?")
            .get(this.prefix + resource.path) as { disk: string };
          return row.disk;
        } catch (error) {
          await this.discardStage(writer);
          throw error;
        }
      })();
      this.sourceFiles.set(path, pending);
    }
    return pending;
  }
  async expandArchive(path: string, version?: string): Promise<string> {
    await this.verify({ kind: "source", path }, version);
    let pending = this.archiveExpansions.get(path);
    if (!pending) {
      pending = (async () => {
        const parent = this.db
          .prepare("SELECT entry,version FROM files WHERE path=?")
          .get(this.prefix + path) as { entry: string | null; version: string };
        const depth = parent.entry
          ? (this.archives.get(JSON.parse(parent.entry).archive)?.depth ?? 0) + 1
          : 1;
        if (depth > 4) throw new Error("压缩包嵌套超过四层，请解开外层后重试");
        const snapshot = await this.snapshotFile(path, version);
        this.abort.signal.throwIfAborted();
        const zip = await this.openArchive(snapshot, path);
        if (this.abort.signal.aborted) {
          zip.close();
          this.abort.signal.throwIfAborted();
        }
        const id = randomUUID(),
          scope = `@archives/${id}`;
        const scoped = this.prefix + scope + "/";
        this.archives.set(id, {
          path: snapshot,
          sourceName: path,
          origin: { kind: "source", path },
          version: parent.version,
          depth,
        });
        let root: string | undefined;
        try {
          const add = this.db.prepare("INSERT INTO files VALUES(?,?,?,?,?)");
          for await (const entry of zip.eachEntry()) {
            this.abort.signal.throwIfAborted();
            if (
              /^[\\/]|^[a-z]:/i.test(entry.fileName) ||
              entry.fileName.includes("\\") ||
              entry.fileName.split("/").includes("..")
            )
              throw new Error("压缩包包含越界路径");
            const parts = entry.fileName.split("/").filter(part => part && part !== "."),
              directory = entry.fileName.endsWith("/");
            if (directory || parts.some((part, i) => ignored(part, i < parts.length - 1))) continue;
            const first = parts.length > 1 ? parts[0] : "";
            root = root === undefined || root === first ? first : "";
            const {
              compressedSize,
              uncompressedSize,
              generalPurposeBitFlag,
              compressionMethod,
              crc32: entryCrc32,
              relativeOffsetOfLocalHeader,
            } = entry;
            add.run(
              scoped + parts.join("/"),
              JSON.stringify({
                archive: id,
                compressedSize,
                uncompressedSize,
                generalPurposeBitFlag,
                compressionMethod,
                crc32: entryCrc32,
                relativeOffsetOfLocalHeader,
              }),
              null,
              uncompressedSize,
              parent.version
            );
          }
          if (root) {
            const oldPrefix = scoped + root + "/";
            this.db
              .prepare(
                "UPDATE files SET path=? || substr(path,length(?)+1) WHERE substr(path,1,length(?))=?"
              )
              .run(scoped, oldPrefix, oldPrefix, oldPrefix);
          }
          await this.verify({ kind: "source", path }, version);
          return scope;
        } catch (error) {
          this.archives.delete(id);
          if (this.db.open)
            this.db
              .prepare("DELETE FROM files WHERE substr(path,1,length(?))=?")
              .run(scoped, scoped);
          throw error;
        } finally {
          await this.closeArchive(zip);
        }
      })();
      this.archiveExpansions.set(path, pending);
    }
    return pending;
  }
  archivePaths(scope: string, after: number) {
    this.abort.signal.throwIfAborted();
    if (
      typeof scope !== "string" ||
      !scope.startsWith("@archives/") ||
      !this.archives.has(scope.slice("@archives/".length))
    )
      throw new Error("来源压缩包已关闭");
    return this.paths(after, scope);
  }
  private async databaseSnapshot(path: string, version?: string) {
    const location: AssetLocation = { kind: "source", path };
    await this.verify(location, version);
    const wal = path + "-wal";
    if (
      this.kind === "files" &&
      !this.db.prepare("SELECT 1 FROM files WHERE path=?").get(this.prefix + wal)
    ) {
      const row = this.db.prepare("SELECT disk FROM files WHERE path=?").get(this.prefix + path) as
        | { disk: string | null }
        | undefined;
      if (row?.disk) {
        const sidecar = await realpath(row.disk).then(file => file + "-wal");
        const info = await lstat(sidecar).catch(error => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
          throw error;
        });
        if (info) {
          if (!info.isFile() || info.isSymbolicLink())
            throw new Error("关联 WAL 日志不是普通文件，请选择完整备份");
          this.db
            .prepare("INSERT OR IGNORE INTO files VALUES(?,?,?,?,?)")
            .run(this.prefix + wal, null, sidecar, info.size, this.versionOf(info));
        }
      }
    }
    let file = this.databaseFiles.get(path);
    if (!file) {
      file = (async () => {
        const snapshot = await this.snapshotFile(path, version);
        const wal = path + "-wal";
        if (this.db.prepare("SELECT 1 FROM files WHERE path=?").get(this.prefix + wal)) {
          const walLocation: AssetLocation = { kind: "source", path: wal };
          await this.verify(walLocation);
          await pipeline(
            await this.stream(walLocation),
            createWriteStream(snapshot + "-wal", { flags: "wx" }),
            { signal: this.abort.signal }
          );
          await this.verify(walLocation);
        }
        await this.verify(location, version);
        return snapshot;
      })();
      this.databaseFiles.set(path, file);
    }
    const snapshot = await file;
    this.abort.signal.throwIfAborted();
    await this.verify(location, version);
    if (this.db.prepare("SELECT 1 FROM files WHERE path=?").get(this.prefix + wal))
      await this.verify({ kind: "source", path: wal });
    return snapshot;
  }
  async openDatabase(path: string, table: string, columns: readonly string[], version?: string) {
    if (this.databaseReaders.size >= 16) throw new Error("打开的来源数据库读取器过多");
    const snapshot = await this.databaseSnapshot(path, version);
    if (this.databaseReaders.size >= 16) throw new Error("打开的来源数据库读取器过多");
    const wal = this.db.prepare("SELECT 1 FROM files WHERE path=?").get(this.prefix + path + "-wal")
      ? path + "-wal"
      : undefined;
    if (wal) await this.verify({ kind: "source", path: wal });
    const reader = new ImportDatabaseReader(snapshot, table, columns),
      id = randomUUID();
    this.databaseReaders.set(id, { reader, path, version, wal });
    return id;
  }
  async databasePage(id: string) {
    const state = this.databaseReaders.get(id);
    if (!state) throw new Error("来源数据库读取已关闭");
    try {
      await this.verify({ kind: "source", path: state.path }, state.version);
      if (state.wal) await this.verify({ kind: "source", path: state.wal });
      const page = state.reader.next();
      if (!page) this.closeDatabase(id);
      return page;
    } catch (error) {
      this.closeDatabase(id);
      throw error;
    }
  }
  closeDatabase(id: string) {
    const state = this.databaseReaders.get(id);
    this.databaseReaders.delete(id);
    state?.reader.close();
  }
  async parserDirectory(): Promise<string> {
    this.abort.signal.throwIfAborted();
    this.staging ??= mkdtemp(join(tmpdir(), "tau-import-"));
    const directory = await this.staging;
    this.abort.signal.throwIfAborted();
    return directory;
  }
  async parserFile(path: string, version?: string): Promise<string> {
    const file = await this.snapshotFile(path, version);
    this.abort.signal.throwIfAborted();
    return file;
  }
  parserDatabaseFile(path: string, version?: string): Promise<string> {
    return this.databaseSnapshot(path, version);
  }
  async locateParserResource(
    paths: readonly string[],
    suffixes: readonly string[] = [],
    documents: readonly string[] = []
  ) {
    this.abort.signal.throwIfAborted();
    const valid = (path: unknown) =>
      typeof path === "string" &&
      path.length > 0 &&
      path.length <= 4096 &&
      !path.includes("\0") &&
      !path.includes("\\") &&
      !/^[a-z]:|^\//i.test(path) &&
      !path.split("/").includes("..");
    if (
      !Array.isArray(paths) ||
      !Array.isArray(suffixes) ||
      paths.length + suffixes.length > 64 ||
      !paths.every(valid) ||
      !suffixes.every(valid)
    )
      throw new Error("无效的来源附件定位请求");
    const resource = (path: string, version: string) => ({
      path: path.slice(this.prefix.length),
      version,
      fileName: basename(path),
    });
    for (const path of paths) {
      const row = this.db
        .prepare("SELECT path,version FROM files WHERE path=?")
        .get(this.prefix + path) as { path: string; version: string } | undefined;
      if (row) {
        await this.verify({ kind: "source", path }, row.version);
        return resource(row.path, row.version);
      }
      if (this.kind === "files")
        for (const document of documents) {
          const prefix = document.split("/").slice(0, -1).join("/"),
            base = prefix ? prefix + "/" : "";
          if (!path.startsWith(base)) continue;
          const found = await this.relativeResource(document, path.slice(base.length));
          if (!found) continue;
          const info = await stat(found.location.path);
          this.db
            .prepare("INSERT OR IGNORE INTO files VALUES(?,?,?,?,?)")
            .run(this.prefix + path, null, found.location.path, info.size, found.version);
          return { path, version: found.version, fileName: found.fileName };
        }
    }
    for (const suffix of suffixes) {
      const ending = "/" + suffix;
      const matches = this.db
        .prepare("SELECT path,version FROM files WHERE path=? OR substr(path,-length(?))=? LIMIT 2")
        .all(this.prefix + suffix, ending, ending) as { path: string; version: string }[];
      if (matches.length === 1) {
        await this.verify(
          { kind: "source", path: matches[0].path.slice(this.prefix.length) },
          matches[0].version
        );
        return resource(matches[0].path, matches[0].version);
      }
      if (matches.length > 1) throw new Error("来源附件名称不唯一，无法确定目标：" + suffix);
    }
    return undefined;
  }
  async registerParserAsset(path: string, fileName: string) {
    this.abort.signal.throwIfAborted();
    const directory = await this.parserDirectory(),
      base = await realpath(directory),
      file = await realpath(path),
      within = relative(base, file);
    if (!within || isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`))
      throw new Error("生成附件不属于当前来源会话");
    const info = await stat(file);
    if (!info.isFile()) throw new Error("生成附件不是文件");
    this.abort.signal.throwIfAborted();
    const version = this.versionOf(info),
      name = basename(fileName),
      resourcePath = `@generated/${randomUUID()}/${name}`;
    this.db
      .prepare("INSERT INTO files VALUES(?,?,?,?,?)")
      .run(this.prefix + resourcePath, null, file, info.size, version);
    return { path: resourcePath, fileName: name, version };
  }
  openNative(
    importer: string,
    files: readonly ImportFile[],
    databases: readonly string[] = []
  ): string {
    this.abort.signal.throwIfAborted();
    if (
      typeof importer !== "string" ||
      !/^[a-z0-9][a-z0-9-]*$/.test(importer) ||
      !Array.isArray(files) ||
      !files.length ||
      files.some(file => typeof file.path !== "string" || typeof file.version !== "string") ||
      !Array.isArray(databases) ||
      databases.some(path => typeof path !== "string" || !files.some(file => file.path === path))
    )
      throw new Error("无效的本地解析请求");
    if (this.nativeReaders.size) throw new Error("当前来源已有进行中的本地解析");
    if (
      (importer.endsWith("-api") || this.online) &&
      (!this.online || importer !== `${this.online.provider}-api`)
    )
      throw new Error("在线导入需要重新连接来源");
    const id = randomUUID();
    this.nativeReaders.set(id, new NativeImportJob(this, importer, files, databases, this.online));
    return id;
  }
  nativeNext(id: string) {
    const reader = this.nativeReaders.get(id);
    if (!reader) throw new Error("来源解析已关闭");
    return reader.next();
  }
  async closeNative(id: string) {
    const reader = this.nativeReaders.get(id);
    this.nativeReaders.delete(id);
    await reader?.close();
  }
  async beginStage(fileName: string) {
    this.abort.signal.throwIfAborted();
    if (typeof fileName !== "string" || !fileName || fileName.length > 1024)
      throw new Error("无效的暂存资源名称");
    if (this.writers.size + this.openingWriters >= 16)
      throw new Error("暂存资源并发超过 16 项预算");
    this.openingWriters++;
    let finished!: () => void;
    const pending = new Promise<void>(resolve => {
      finished = resolve;
    });
    this.pendingWriters.add(pending);
    try {
      this.staging ??= mkdtemp(join(tmpdir(), "tau-import-"));
      const directory = await this.staging;
      this.abort.signal.throwIfAborted();
      const id = randomUUID();
      const path = join(directory, id);
      const handle = await open(path, "wx");
      if (this.abort.signal.aborted) {
        await handle.close();
        await rm(path, { force: true });
        this.abort.signal.throwIfAborted();
      }
      this.writers.set(id, {
        handle,
        path,
        fileName: basename(fileName),
        size: 0,
        hash: createHash("md5"),
      });
      return id;
    } finally {
      this.openingWriters--;
      this.pendingWriters.delete(pending);
      finished();
    }
  }
  async writeStage(id: string, bytes: Uint8Array) {
    this.abort.signal.throwIfAborted();
    const writer = this.writers.get(id);
    if (!writer || bytes.byteLength > 256 * 1024) throw new Error("无效的暂存数据块");
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesWritten } = await writer.handle.write(bytes, offset, bytes.length - offset);
      if (!bytesWritten) throw new Error("暂存资源写入失败");
      offset += bytesWritten;
    }
    writer.size += bytes.byteLength;
    writer.hash.update(bytes);
  }
  async finishStage(id: string) {
    const writer = this.writers.get(id);
    if (!writer) throw new Error("暂存资源已关闭");
    await writer.handle.close();
    this.writers.delete(id);
    this.abort.signal.throwIfAborted();
    const version = this.versionOf(await stat(writer.path));
    const path = `@generated/${id}/${writer.fileName}`;
    this.db
      .prepare("INSERT INTO files VALUES (?,?,?,?,?)")
      .run(this.prefix + path, null, writer.path, writer.size, version);
    return { path, fileName: writer.fileName, version, contentHash: writer.hash.digest("hex") };
  }
  async discardStage(id: string) {
    const writer = this.writers.get(id);
    this.writers.delete(id);
    if (writer) {
      await writer.handle.close();
      await rm(writer.path, { force: true });
    }
  }
  async bytes(location: AssetLocation, maxBytes: number, version?: string) {
    await this.verify(location, version);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of await this.stream(location)) {
      this.abort.signal.throwIfAborted();
      size += chunk.length;
      if (size > maxBytes)
        throw new Error(
          location.path + " 超出单文件处理内存预算（" + maxBytes / 1048576 + " MiB）"
        );
      chunks.push(chunk);
    }
    await this.verify(location, version);
    return Buffer.concat(chunks, size);
  }
  private resourceUrl(path: string) {
    return toLibraryResourceReference(
      path,
      this.destination ?? libraryExecution.paths().location.root
    );
  }
  async copyAsset(location: AssetLocation, name: string, compress = false, version?: string) {
    await this.verify(location, version);
    const dir = join(this.destination ?? libraryExecution.paths().location.root, "resources");
    await mkdir(dir, { recursive: true });
    const target = join(dir, randomUUID() + extname(basename(name)));
    const temp = target + ".tmp";
    try {
      await pipeline(await this.stream(location), createWriteStream(temp, { flags: "wx" }), {
        signal: this.abort.signal,
      });
      await this.verify(location, version);
      if (compress) {
        const webp = target + ".webp";
        try {
          await sharp(temp).webp({ quality: 80 }).toFile(webp);
          return this.resourceUrl(webp);
        } catch {
          await rm(webp, { force: true });
        }
      }
      await rename(temp, target);
      return this.resourceUrl(target);
    } finally {
      await rm(temp, { force: true });
    }
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.abort.abort();
    for (const id of this.databaseReaders.keys()) this.closeDatabase(id);
    const parsers = [...this.nativeReaders.values()].map(reader => reader.close());
    this.nativeReaders.clear();
    const readers = [...this.readers.keys()].map(id => this.closeReader(id));
    const writers = [...this.writers.keys()].map(id => this.discardStage(id));
    const archives = [...this.openArchives].map(zip => this.closeArchive(zip));
    this.archives.clear();
    if (this.db.open) this.db.close();
    this.closing = (async () => {
      await Promise.allSettled([
        ...readers,
        ...parsers,
        ...writers,
        ...this.pendingWriters,
        ...archives,
        ...this.openingArchives,
        ...this.archiveExpansions.values(),
        ...this.sourceFiles.values(),
        ...this.databaseFiles.values(),
      ]);
      if (this.staging) await rm(await this.staging, { recursive: true, force: true });
    })().catch(error => console.warn("[transfer] 清理来源会话失败", error));
    return this.closing;
  }
}
