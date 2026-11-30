import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { ensureMainSchema } from "../../modules/main-schema";
import { ContentIdentityTable } from "../../modules/tables/content-identity";
import { isMissingFile, LibraryStorageError } from "./error";
import { requireRegularFile } from "./files";

export interface LibraryDatabaseIdentity {
  sourceId: string;
}

export interface LibraryDatabaseFiles {
  create(filename: string): Promise<LibraryDatabaseIdentity>;
  inspect(filename: string): Promise<LibraryDatabaseIdentity>;
}

function validate(db: Database.Database): LibraryDatabaseIdentity {
  if (db.pragma("quick_check", { simple: true }) !== "ok")
    throw new LibraryStorageError("io", "数据库完整性检查未通过，已保留原文件");
  const source = ContentIdentityTable.library(db);
  if (!source) throw new LibraryStorageError("identity-mismatch", "数据库缺少来源身份");
  return { sourceId: source.sourceId };
}

const identity = (info: Awaited<ReturnType<typeof fs.lstat>> | null) =>
  info ? [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":") : "";

export async function withLibraryDatabaseSnapshot<T>(
  filename: string,
  read: (db: Database.Database) => T,
  options: { writableCopy?: boolean } = {}
): Promise<T> {
  await requireRegularFile(filename);
  // SQLite 的只读 WAL 连接仍会创建/修改 -shm，在私有副本校验避免改变源清单。
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-inspect-"));
  const copy = path.join(directory, "data.db");
  let db: Database.Database | undefined;
  try {
    const sources = [];
    for (const suffix of ["", "-wal"]) {
      const source = filename + suffix;
      const before = await fs.lstat(source).catch(error => {
        if (suffix && isMissingFile(error)) return null;
        throw error;
      });
      sources.push({ source, suffix, before });
    }
    for (const file of sources) {
      if (!file.before) continue;
      await requireRegularFile(file.source);
      await fs.copyFile(file.source, copy + file.suffix);
    }
    for (const file of sources) {
      const after = await fs.lstat(file.source).catch(error => {
        if (file.suffix && isMissingFile(error)) return null;
        throw error;
      });
      if (identity(file.before) !== identity(after))
        throw new LibraryStorageError("source-changed", "数据库在校验期间发生变化，请稍后重试");
    }
    db = new Database(copy, { readonly: !options.writableCopy, fileMustExist: true });
    return read(db);
  } finally {
    db?.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      await fs
        .rm(copy + suffix, { force: true })
        .catch(error => console.warn("[LibraryStorage] 校验副本暂未清理", error));
    await fs
      .rmdir(directory)
      .catch(error => console.warn("[LibraryStorage] 校验临时目录暂未清理", error));
  }
}

export async function probeLegacyLibrary(filename: string): Promise<{ sourceId?: string } | null> {
  return withLibraryDatabaseSnapshot(filename, db => {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    if (!table.get("contents") || !table.get("cards")) return null;
    if (db.pragma("quick_check", { simple: true }) !== "ok")
      throw new LibraryStorageError("io", "旧数据库完整性检查失败，请先处理原文件");
    const source = table.get("library_identity") ? ContentIdentityTable.library(db) : null;
    return source ? { sourceId: source.sourceId } : {};
  });
}

export const libraryDatabaseFiles: LibraryDatabaseFiles = {
  async create(filename) {
    const file = await fs.open(filename, "wx", 0o600);
    await file.close();
    const db = new Database(filename);
    try {
      ensureMainSchema(db);
      ContentIdentityTable.establishBaseline(db);
      const result = validate(db);
      db.pragma("wal_checkpoint(TRUNCATE)");
      return result;
    } finally {
      db.close();
    }
  },
  inspect: filename => withLibraryDatabaseSnapshot(filename, validate),
};
