import fs from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isMissingFile, LibraryStorageError } from "./error";
import { containsPath, isAbsoluteDirectory } from "./files";
import { copyLibraryPermissions, makeLibraryDirectoryPrivate } from "./platform-directories";
import { isAppleDoubleFile } from "../appledouble";

export interface LibraryFile {
  relative: string;
  size: number;
  mode: number;
  atimeMs: number;
  mtimeMs: number;
  identity: string;
  digest?: string;
}

export interface LibraryTree {
  files: LibraryFile[];
  directories: string[];
}

function validateTreePaths(root: string, tree: LibraryTree): void {
  const files = new Set<string>();
  const directories = new Set<string>();
  for (const [relative, isFile] of [
    ...tree.directories.map(relative => [relative, false] as const),
    ...tree.files.map(file => [file.relative, true] as const),
  ]) {
    if (
      typeof relative !== "string" ||
      relative.includes("\0") ||
      path.isAbsolute(relative) ||
      (isFile && !relative) ||
      (relative !== "" && path.normalize(relative) !== relative) ||
      !containsPath(root, path.resolve(root, relative)) ||
      files.has(relative) ||
      directories.has(relative)
    )
      throw new LibraryStorageError("invalid-path", "迁移清单包含重复或目录以外的路径");
    (isFile ? files : directories).add(relative);
  }
  if (!directories.has("")) throw new LibraryStorageError("invalid-path", "迁移清单缺少根目录");
}

const identity = (info: Awaited<ReturnType<typeof fs.lstat>>) =>
  [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");
const inode = (info: Awaited<ReturnType<typeof fs.lstat>>) => [info.dev, info.ino].join(":");

async function rootDirectory(root: string): Promise<string> {
  if (!isAbsoluteDirectory(root))
    throw new LibraryStorageError("invalid-path", "数据库目录必须是绝对路径");
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new LibraryStorageError("invalid-path", "数据库根必须为普通目录");
  return fs.realpath(root);
}

export async function collectLibraryTree(root: string): Promise<LibraryTree> {
  const directory = await rootDirectory(root);
  const tree: LibraryTree = { files: [], directories: [] };
  const visit = async (relative: string): Promise<void> => {
    const filename = path.join(directory, relative);
    if (await isAppleDoubleFile(filename)) return;
    const info = await fs.lstat(filename);
    if (info.isSymbolicLink())
      throw new LibraryStorageError("invalid-path", "数据库目录包含链接，不能自动复制或清理");
    if (info.isDirectory()) {
      tree.directories.push(relative);
      for (const name of (await fs.readdir(filename)).sort())
        await visit(path.join(relative, name));
    } else if (info.isFile()) {
      tree.files.push({
        relative,
        size: info.size,
        mode: info.mode & 0o777,
        atimeMs: info.atimeMs,
        mtimeMs: info.mtimeMs,
        identity: identity(info),
      });
    } else throw new LibraryStorageError("invalid-path", "数据库目录包含不支持的特殊文件");
  };
  await visit("");
  return tree;
}

/** 本进程内刚按摘要校验过的文件（键为绝对路径），身份未变时可复用摘要；不落盘，重启后为空。 */
export type VerifiedFiles = Map<string, { identity: string; digest: string }>;

export async function fingerprintLibraryTree(
  root: string,
  report?: (hashedBytes: number, totalBytes: number) => void,
  verified?: VerifiedFiles
): Promise<LibraryTree> {
  const directory = await rootDirectory(root);
  const tree = await collectLibraryTree(directory);
  const pending: LibraryFile[] = [];
  for (const file of tree.files) {
    const known = verified?.get(path.join(directory, file.relative));
    if (known && known.identity === file.identity) file.digest = known.digest;
    else pending.push(file);
  }
  const total = pending.reduce((sum, file) => sum + file.size, 0);
  let hashed = 0;
  report?.(0, total);
  for (const file of pending) {
    const filename = await assertRealFile(directory, file.relative);
    file.digest = await hashFile(filename, undefined, bytes => {
      hashed += bytes;
      report?.(hashed, total);
    });
    if (identity(await fs.lstat(filename)) !== file.identity)
      throw new LibraryStorageError("source-changed", "计算摘要期间文件发生变化");
  }
  return tree;
}

/** 读取进度回调收到的是本次新读入的字节数，调用方可跨多个文件累加。 */
export type HashedBytes = (bytes: number) => void;

async function hashFile(filename: string, bytes?: number, onBytes?: HashedBytes): Promise<string> {
  const hash = createHash("sha256");
  if (bytes !== 0)
    for await (const chunk of createReadStream(
      filename,
      bytes === undefined ? {} : { end: bytes - 1 }
    ) as AsyncIterable<Buffer>) {
      hash.update(chunk);
      onBytes?.(chunk.length);
    }
  return hash.digest("hex");
}

async function assertRealFile(root: string, relative: string): Promise<string> {
  const filename = path.join(root, relative);
  const info = await fs.lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || (await fs.realpath(filename)) !== filename)
    throw new LibraryStorageError("source-changed", "复制期间文件或目录的真实位置发生变化");
  return filename;
}

export interface VerifyTreeOptions {
  ignoredEmptyDirectories?: readonly string[];
  onBytes?: HashedBytes;
  /** false 时只比清单、大小与身份，不重读内容；由调用方保证之后仍有全量摘要闸门。 */
  hash?: boolean;
  /** 摘要校验通过的文件记入此表，供后续指纹复用。 */
  verified?: VerifiedFiles;
}

export async function verifyLibraryTree(
  root: string,
  expected: LibraryTree,
  requireSourceIdentity = false,
  { ignoredEmptyDirectories = [], onBytes, hash = true, verified }: VerifyTreeOptions = {}
): Promise<void> {
  const directory = await rootDirectory(root);
  validateTreePaths(directory, expected);
  const actual = await collectLibraryTree(directory);
  for (const relative of ignoredEmptyDirectories) {
    if (
      path.basename(relative) !== relative ||
      !relative.endsWith(".db.lock") ||
      actual.files.some(file => containsPath(relative, file.relative)) ||
      actual.directories.some(item => item !== relative && containsPath(relative, item))
    )
      throw new LibraryStorageError("conflict", "同步锁目录包含其他内容，已保留目录");
    actual.directories = actual.directories.filter(item => item !== relative);
  }
  if (
    actual.files.length !== expected.files.length ||
    JSON.stringify([...actual.directories].sort()) !==
      JSON.stringify([...expected.directories].sort())
  )
    throw new LibraryStorageError("source-changed", "目录中的文件清单发生变化");
  const expectedFiles = new Map(expected.files.map(file => [file.relative, file]));
  for (const file of actual.files) {
    const original = expectedFiles.get(file.relative);
    if (
      !original ||
      file.size !== original.size ||
      (requireSourceIdentity && file.identity !== original.identity)
    )
      throw new LibraryStorageError("source-changed", "目录中的文件发生变化");
    const filename = await assertRealFile(directory, file.relative);
    const digest = hash ? original.digest : undefined;
    if (digest && (await hashFile(filename, undefined, onBytes)) !== digest)
      throw new LibraryStorageError("source-changed", "文件内容校验不一致");
    if (identity(await fs.lstat(filename)) !== file.identity)
      throw new LibraryStorageError("source-changed", "校验期间文件发生变化");
    if (digest) verified?.set(filename, { identity: file.identity, digest });
  }
}

/** 共享源目录允许其他库的文件存在，但选中文件必须仍是同一份字节。 */
export async function verifyLibrarySelection(
  root: string,
  expected: LibraryTree,
  { onBytes, hash = true }: Pick<VerifyTreeOptions, "onBytes" | "hash"> = {}
): Promise<void> {
  const directory = await rootDirectory(root);
  validateTreePaths(directory, expected);
  for (const file of expected.files) {
    const filename = await assertRealFile(directory, file.relative);
    if (
      identity(await fs.lstat(filename)) !== file.identity ||
      (hash && file.digest && (await hashFile(filename, undefined, onBytes)) !== file.digest)
    )
      throw new LibraryStorageError("source-changed", "共享源中属于本库的文件发生变化");
    if (identity(await fs.lstat(filename)) !== file.identity)
      throw new LibraryStorageError("source-changed", "校验期间源文件发生变化");
  }
}

interface CreatedFile {
  file: LibraryFile;
  inode: string;
}

/** 只回收仍是源文件完整内容或前缀的本次创建文件，未知内容留在候选目录。 */
async function discardCreated(
  source: string,
  target: string,
  files: CreatedFile[],
  directories: Array<{ relative: string; inode: string }>
): Promise<void> {
  for (const created of [...files].reverse()) {
    const filename = path.join(target, created.file.relative);
    try {
      const info = await fs.lstat(filename);
      const input = await assertRealFile(source, created.file.relative);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        inode(info) !== created.inode ||
        info.size > created.file.size ||
        identity(await fs.lstat(input)) !== created.file.identity ||
        (await fs.realpath(filename)) !== filename ||
        (await hashFile(filename)) !== (await hashFile(input, info.size))
      )
        continue;
      if (identity(await fs.lstat(filename)) === identity(info)) await fs.unlink(filename);
    } catch (error) {
      if (!isMissingFile(error)) console.warn("[LibraryStorage] 保留未能安全回收的候选文件", error);
    }
  }
  for (const created of [...directories].reverse()) {
    const directory = path.join(target, created.relative);
    try {
      const info = await fs.lstat(directory);
      if (info.isDirectory() && !info.isSymbolicLink() && inode(info) === created.inode)
        await fs.rmdir(directory);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (!isMissingFile(error) && code !== "ENOTEMPTY" && code !== "EEXIST")
        console.warn("[LibraryStorage] 候选目录清理失败", error);
    }
  }
}

export async function copyLibraryTree(
  sourceRoot: string,
  targetRoot: string,
  original: LibraryTree,
  report?: (copiedBytes: number, totalBytes: number) => void,
  options: {
    sourceSelection?: boolean;
    preserveRootPermissions?: boolean;
    /** 复制结束后重读副本全量字节的进度。 */
    verifying?: HashedBytes;
    verified?: VerifiedFiles;
  } = {}
): Promise<LibraryTree> {
  const source = await rootDirectory(sourceRoot);
  const target = await rootDirectory(targetRoot);
  if (containsPath(source, target) || containsPath(target, source))
    throw new LibraryStorageError("invalid-path", "复制源和候选目录不能相同或互相包含");
  validateTreePaths(source, original);
  validateTreePaths(target, original);
  if ((await fs.readdir(target)).length)
    throw new LibraryStorageError("conflict", "候选目录非空，不能覆盖");
  const preserveModes = await makeLibraryDirectoryPrivate(target);
  const total = original.files.reduce((sum, file) => sum + file.size, 0);
  const space = await fs.statfs(target);
  if (space.bavail * space.bsize < total)
    throw new LibraryStorageError("no-space", "目标磁盘剩余空间不足");
  const createdFiles: CreatedFile[] = [];
  const createdDirectories: Array<{ relative: string; inode: string }> = [];
  const copied: LibraryTree = { files: [], directories: [...original.directories] };
  let bytes = 0;
  let copyingFile: string | undefined;
  try {
    for (const relative of original.directories) {
      if (!relative) continue;
      const directory = path.join(target, relative);
      await fs.mkdir(directory, { mode: 0o700 });
      createdDirectories.push({ relative, inode: inode(await fs.lstat(directory)) });
    }
    for (const file of original.files) {
      copyingFile = file.relative;
      const input = await assertRealFile(source, file.relative);
      if (identity(await fs.lstat(input)) !== file.identity)
        throw new LibraryStorageError("source-changed", "原文件已经变化，请重新准备迁移");
      const reader = await fs.open(
        input,
        constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW)
      );
      try {
        if (identity(await reader.stat()) !== file.identity)
          throw new LibraryStorageError("source-changed", "打开的文件与迁移清单不一致");
        const output = path.join(target, file.relative);
        const writer = await fs.open(output, "wx", 0o600);
        createdFiles.push({ file, inode: inode(await writer.stat()) });
        const hash = createHash("sha256");
        try {
          const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, Math.max(1, file.size)));
          let offset = 0;
          while (offset < file.size) {
            const { bytesRead } = await reader.read(
              buffer,
              0,
              Math.min(buffer.length, file.size - offset),
              offset
            );
            if (!bytesRead)
              throw new LibraryStorageError("source-changed", "原文件在复制完成前结束");
            const chunk = buffer.subarray(0, bytesRead);
            let written = 0;
            while (written < bytesRead) {
              const result = await writer.write(
                chunk,
                written,
                bytesRead - written,
                offset + written
              );
              if (!result.bytesWritten) throw new LibraryStorageError("io", "目标文件未能继续写入");
              written += result.bytesWritten;
            }
            hash.update(chunk);
            offset += bytesRead;
            bytes += bytesRead;
            try {
              report?.(bytes, total);
            } catch (error) {
              console.warn("[LibraryStorage] 复制进度通知失败", error);
            }
          }
          await writer.sync();
        } finally {
          await writer.close();
        }
        if (identity(await reader.stat()) !== file.identity)
          throw new LibraryStorageError("source-changed", "复制期间原文件发生变化");
        const digest = hash.digest("hex");
        if (preserveModes) await fs.chmod(output, file.mode);
        await fs.utimes(output, new Date(file.atimeMs), new Date(file.mtimeMs));
        copied.files.push({ ...file, digest });
      } finally {
        await reader.close();
      }
    }
    copyingFile = undefined;
    await copyLibraryPermissions(source, target, [
      ...copied.files.map(file => file.relative),
      ...copied.directories.filter(Boolean).reverse(),
      ...((options.preserveRootPermissions ?? !options.sourceSelection) ? [""] : []),
    ]);
    // 源只复核身份：复制时已按句柄前后身份把关，内容由调用方切换前的全量摘要闸门兜底。
    if (options.sourceSelection) await verifyLibrarySelection(source, copied, { hash: false });
    else await verifyLibraryTree(source, copied, true, { hash: false });
    await verifyLibraryTree(target, copied, false, {
      onBytes: options.verifying,
      verified: options.verified,
    });
    return copied;
  } catch (error) {
    console.error("[LibraryStorage] 复制或逐文件校验失败", {
      source,
      target,
      file: copyingFile,
      copiedBytes: bytes,
      totalBytes: total,
      stack: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
    await discardCreated(source, target, createdFiles, createdDirectories);
    throw error;
  }
}

/** 调用方在写入屏障内完成，只删除目标已校验且源身份与摘要均未变的文件。 */
export async function cleanupLibrarySource(
  sourceRoot: string,
  targetRoot: string,
  original: LibraryTree,
  installed: LibraryTree
): Promise<string[]> {
  const source = await rootDirectory(sourceRoot);
  const target = await rootDirectory(targetRoot);
  if (containsPath(source, target) || containsPath(target, source))
    throw new LibraryStorageError("invalid-path", "清理源和目标目录不能相同或互相包含");
  validateTreePaths(source, original);
  validateTreePaths(target, installed);
  const retained: string[] = [];
  const installedFiles = new Map(installed.files.map(file => [file.relative, file]));
  for (const file of original.files) {
    try {
      const expected = installedFiles.get(file.relative);
      if (!file.digest || !expected?.digest)
        throw new LibraryStorageError("io", "清理缺少已校验文件摘要");
      const from = await assertRealFile(source, file.relative);
      const to = await assertRealFile(target, file.relative);
      const before = await fs.lstat(from);
      const destination = await fs.lstat(to);
      if (
        identity(before) !== file.identity ||
        before.size !== file.size ||
        destination.size !== expected.size ||
        (await hashFile(from)) !== file.digest ||
        (await hashFile(to)) !== expected.digest ||
        identity(await fs.lstat(from)) !== identity(before) ||
        identity(await fs.lstat(to)) !== identity(destination)
      )
        throw new LibraryStorageError("source-changed", "源或目标文件已变化，保留原副本");
      await fs.unlink(from);
    } catch {
      const exists = await fs.lstat(path.join(source, file.relative)).catch(error => {
        if (isMissingFile(error)) return null;
        throw error;
      });
      if (exists) retained.push(file.relative);
    }
  }
  for (const relative of [...original.directories].reverse()) {
    try {
      const directory = path.join(source, relative);
      const info = await fs.lstat(directory);
      if (
        info.isDirectory() &&
        !info.isSymbolicLink() &&
        (await fs.realpath(directory)) === directory
      )
        await fs.rmdir(directory);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (!isMissingFile(error) && code !== "ENOTEMPTY" && code !== "EEXIST")
        retained.push(relative);
    }
  }
  const remaining = await fs.lstat(source).catch(error => {
    if (isMissingFile(error)) return null;
    throw error;
  });
  if (remaining) retained.push("");
  return [...new Set(retained)];
}
