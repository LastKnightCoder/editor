import fs from "node:fs/promises";
import { existsSync, lstatSync, createReadStream } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { LibraryLocation } from "@/commands/contracts/library-storage";
import { ModelStorageError, isMissingFile } from "./model-storage-error";
import type { LibraryRegistry } from "./library-storage/registry";
import { containsPath } from "./library-storage/files";
import { supportsFileMode } from "./filesystem-permissions";
import { isAppleDoubleFile } from "./appledouble";
import {
  whisperRuntimeAssets,
  runtimeExecutable,
  runtimeMutableFile,
} from "./transcription-runtime-catalog";

const RECEIPT = ".tau-runtime.json";
const idValid = (value: string) =>
  Boolean(value) &&
  path.basename(value) === value &&
  value !== "." &&
  value !== ".." &&
  !/[\\/\0]/.test(value);
const stamp = (value: Awaited<ReturnType<typeof fs.stat>>) =>
  [value.dev, value.ino, value.size, value.mtimeMs, value.ctimeMs].join(":");
const inode = (value: Awaited<ReturnType<typeof fs.stat>>) => [value.dev, value.ino].join(":");
interface Asset {
  id: string;
  source: string;
  fileName?: string;
  directoryPrefix?: string;
  legacy: boolean;
}
interface PayloadFile {
  relative: string;
  source: string;
  size: number;
  mode: number;
  identity: string;
  digest: string;
}
interface Payload {
  files: PayloadFile[];
  directories: string[];
  links: Array<{ path: string; identity: string; target: string }>;
}
interface RuntimeFileReceipt {
  path: string;
  size: number;
  mode: number;
  sha256: string;
}
function validFileReceipt(value: unknown): value is RuntimeFileReceipt {
  if (!value || typeof value !== "object") return false;
  const file = value as Partial<RuntimeFileReceipt>;
  return (
    typeof file.path === "string" &&
    !/[\\\0]/.test(file.path) &&
    file.path.split("/").every(part => part && part !== "." && part !== "..") &&
    typeof file.size === "number" &&
    Number.isSafeInteger(file.size) &&
    file.size >= 0 &&
    typeof file.mode === "number" &&
    Number.isInteger(file.mode) &&
    file.mode >= 0 &&
    file.mode <= 0o777 &&
    typeof file.sha256 === "string" &&
    /^[a-f\d]{64}$/.test(file.sha256)
  );
}
export interface RuntimeSourceReceipt {
  id: string;
  source: string;
  fileName?: string;
  directoryPrefix?: string;
  legacy: boolean;
  signature: string;
}
export interface RuntimePreparation {
  verify(): Promise<void>;
  retainedDirectories: string[];
  sources: RuntimeSourceReceipt[];
}
type Progress = (phase: "copying" | "verifying", copied: number, total: number) => void;

async function optionalStat(filename: string) {
  try {
    return await fs.lstat(filename);
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}
async function digest(filename: string, length?: number) {
  const hash = createHash("sha256");
  if (length !== 0)
    for await (const chunk of createReadStream(
      filename,
      length === undefined ? {} : { end: length - 1 }
    ))
      hash.update(chunk);
  return hash.digest("hex");
}

/** 运行包可有指向包内的链接；目标实化为普通文件，迁址后不依赖旧绝对路径。 */
async function payload(asset: Asset, hash = true): Promise<Payload> {
  const rootInfo = await fs.lstat(asset.source);
  if (rootInfo.isSymbolicLink() && (!asset.legacy || asset.fileName))
    throw new ModelStorageError("invalid-path", "运行包根不能是链接，已保留原安装");
  const base = await fs.realpath(asset.fileName ? path.dirname(asset.source) : asset.source);
  const result: Payload = { files: [], directories: [""], links: [] };
  const visit = async (
    filename: string,
    relative: string,
    parents: ReadonlySet<string>
  ): Promise<void> => {
    if (await isAppleDoubleFile(filename)) return;
    const info = await fs.lstat(filename),
      actual = await fs.realpath(filename);
    if (!containsPath(base, actual))
      throw new ModelStorageError("invalid-path", "运行包链接越出自身目录，已保留原文件");
    if (info.isSymbolicLink())
      result.links.push({
        path: filename,
        identity: stamp(info),
        target: await fs.readlink(filename),
      });
    const target = await fs.stat(actual);
    if (target.isDirectory()) {
      if (parents.has(actual))
        throw new ModelStorageError("invalid-path", "运行包存在循环目录链接");
      if (relative) result.directories.push(relative);
      const ancestry = new Set(parents);
      ancestry.add(actual);
      for (const name of (await fs.readdir(actual)).sort())
        if (name !== RECEIPT && name !== ".tau-runtime-removing.json")
          await visit(path.join(actual, name), path.join(relative, name), ancestry);
    } else if (target.isFile()) {
      const checksum = hash ? await digest(actual) : "";
      if (stamp(await fs.stat(actual)) !== stamp(target))
        throw new ModelStorageError("source-changed", "运行包在读取期间发生变化");
      result.files.push({
        relative,
        source: actual,
        size: target.size,
        mode: target.mode & 0o777,
        identity: stamp(target),
        digest: checksum,
      });
    } else throw new ModelStorageError("invalid-path", "运行包包含不支持的特殊文件");
  };
  await visit(asset.source, asset.fileName ?? asset.directoryPrefix ?? "", new Set());
  return result;
}
const contentKey = (value: Payload, compareModes = true) =>
  JSON.stringify({
    directories: [...value.directories].sort(),
    files: value.files
      .map(file => [file.relative, file.size, compareModes ? file.mode : null, file.digest])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  });
async function unchanged(asset: Asset, before: Payload) {
  const current = await payload(asset);
  if (
    contentKey(before) !== contentKey(current) ||
    before.files.some((file, index) => file.identity !== current.files[index]?.identity) ||
    JSON.stringify(before.links) !== JSON.stringify(current.links)
  )
    throw new ModelStorageError("source-changed", "运行包在复制期间发生变化，请重试");
}
const sourceSignature = (value: Payload) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function validRuntimeSources(value: unknown): value is RuntimeSourceReceipt[] {
  return (
    Array.isArray(value) &&
    value.every(
      item =>
        item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        idValid(item.id) &&
        typeof item.source === "string" &&
        path.isAbsolute(item.source) &&
        !item.source.includes("\0") &&
        typeof item.legacy === "boolean" &&
        typeof item.signature === "string" &&
        /^[a-f\d]{64}$/.test(item.signature) &&
        (item.fileName === undefined ||
          (typeof item.fileName === "string" && idValid(item.fileName))) &&
        (item.directoryPrefix === undefined ||
          (typeof item.directoryPrefix === "string" && idValid(item.directoryPrefix)))
    )
  );
}

export class RuntimeAssets {
  constructor(private readonly registry: LibraryRegistry) {}
  directory(modelDirectory: string): string {
    return path.join(modelDirectory, "runtime-packages");
  }
  packageDirectory(modelDirectory: string, id: string): string {
    if (!idValid(id)) throw new ModelStorageError("invalid-path", "运行包标识无效");
    return path.join(this.directory(modelDirectory), id);
  }
  private legacyFile(
    location: LibraryLocation,
    id: string,
    executable: string
  ): string | undefined {
    const bin = this.registry.legacyRuntimeDirectory(location);
    if (!bin) return undefined;
    const whisper = Object.values(whisperRuntimeAssets).find(value => value.id === id);
    return whisper
      ? path.join(bin, whisper.directory ? executable : whisper.legacyName)
      : /^qwen-(?:cpu|gpu|mlx)-[a-f\d]{64}$/.test(id)
        ? path.join(bin, id, executable)
        : undefined;
  }
  executable(
    location: LibraryLocation,
    modelDirectory: string,
    id: string,
    executable: string
  ): string {
    const expected = runtimeExecutable(id);
    if (!expected || expected !== executable.replace(/\\/g, "/"))
      throw new ModelStorageError("invalid-path", "运行包程序路径无效");
    const own = path.join(this.packageDirectory(modelDirectory, id), executable);
    const valid = (filename: string) => {
      try {
        const info = lstatSync(filename);
        return info.isFile() && !info.isSymbolicLink() && info.size > 0;
      } catch {
        return false;
      }
    };
    if (valid(own)) return own;
    const managed = path.join(
      this.packageDirectory(this.registry.defaultModelDirectory(location, "transcription"), id),
      executable
    );
    if (valid(managed)) return managed;
    const old = this.legacyFile(location, id, executable);
    return old && valid(old) ? old : own;
  }
  assertNotSharedLegacy(location: LibraryLocation, id: string): void {
    const executable = runtimeExecutable(id);
    if (!executable) return;
    const old = this.legacyFile(location, id, executable);
    if (old && existsSync(old))
      throw new ModelStorageError(
        "busy",
        "此运行包仍在旧共用目录，迁移本库后才可移除；原安装已保留"
      );
  }
  private async assets(
    location: LibraryLocation,
    modelDirectory: string
  ): Promise<{ assets: Asset[]; retained: string[] }> {
    const assets = new Map<string, Asset>(),
      retained: string[] = [];
    for (const root of new Set([
      this.directory(modelDirectory),
      this.directory(this.registry.defaultModelDirectory(location, "transcription")),
    ])) {
      const info = await optionalStat(root).catch(error => {
        if (
          ["ENODEV", "EIO", "EACCES", "EPERM"].includes(
            String((error as NodeJS.ErrnoException).code)
          )
        )
          return null;
        throw error;
      });
      if (!info) continue;
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new ModelStorageError("invalid-path", "运行包目录不能是文件或链接");
      for (const name of (await fs.readdir(root)).sort()) {
        const filename = path.join(root, name),
          metadata = await fs.lstat(filename);
        if (await isAppleDoubleFile(filename)) continue;
        if (name.startsWith(".tau-runtime-")) {
          retained.push(filename);
          continue;
        }
        if (metadata.isDirectory() && runtimeExecutable(name) && !assets.has(name))
          assets.set(name, { id: name, source: filename, legacy: false });
        else if (name !== "installed.json") retained.push(filename);
      }
    }
    const bin = this.registry.legacyRuntimeDirectory(location);
    if (bin && (await optionalStat(bin))) {
      for (const entry of Object.values(whisperRuntimeAssets)) {
        if (assets.has(entry.id)) continue;
        const source = path.join(bin, entry.legacyName),
          check = entry.directory ? path.join(bin, entry.executable) : source;
        const metadata = await optionalStat(check);
        if (metadata?.isFile() && metadata.size)
          assets.set(entry.id, {
            id: entry.id,
            source,
            ...(entry.directory
              ? { directoryPrefix: entry.legacyName }
              : { fileName: entry.executable }),
            legacy: true,
          });
      }
      for (const name of (await fs.readdir(bin)).sort())
        if (/^qwen-(?:cpu|gpu|mlx)-[a-f\d]{64}$/.test(name) && !assets.has(name)) {
          const executable = runtimeExecutable(name);
          if (!executable) continue;
          const source = path.join(bin, name),
            metadata = await optionalStat(path.join(source, executable));
          if (metadata?.isFile() && metadata.size)
            assets.set(name, { id: name, source, legacy: true });
        }
    }
    return { assets: [...assets.values()], retained };
  }
  async bytes(location: LibraryLocation, modelDirectory: string): Promise<number> {
    let bytes = 0;
    for (const asset of (await this.assets(location, modelDirectory)).assets)
      for (const file of (await payload(asset, false)).files) bytes += file.size;
    return bytes;
  }
  async inspect(location: LibraryLocation, modelDirectory: string, target: string) {
    let totalBytes = 0,
      copyBytes = 0;
    const conflicts: string[] = [];
    for (const asset of (await this.assets(location, modelDirectory)).assets) {
      const size = (await payload(asset, false)).files.reduce((sum, file) => sum + file.size, 0);
      totalBytes += size;
      const targetRoot = this.packageDirectory(target, asset.id),
        exists = await optionalStat(targetRoot);
      if (!exists) copyBytes += size;
      else if (
        !exists.isDirectory() ||
        exists.isSymbolicLink() ||
        (runtimeExecutable(asset.id) &&
          !existsSync(path.join(targetRoot, runtimeExecutable(asset.id) ?? "")))
      )
        conflicts.push(asset.id);
    }
    return { totalBytes, copyBytes, conflicts };
  }
  async record(directory: string, id: string): Promise<void> {
    const value = await payload({ id, source: directory, legacy: false });
    await fs.writeFile(
      path.join(directory, RECEIPT),
      JSON.stringify({
        format: "tau-runtime",
        version: 1,
        id,
        files: value.files.map(file => ({
          path: file.relative.replace(/\\/g, "/"),
          size: file.size,
          mode: file.mode,
          sha256: file.digest,
        })),
      }),
      { flag: "wx", mode: 0o600 }
    );
  }

  async verifySources(
    location: LibraryLocation,
    source: string,
    expected: RuntimeSourceReceipt[]
  ): Promise<void> {
    const receipts: RuntimeSourceReceipt[] = [];
    for (const asset of (await this.assets(location, source)).assets)
      receipts.push({ ...asset, signature: sourceSignature(await payload(asset)) });
    if (JSON.stringify(receipts) !== JSON.stringify(expected))
      throw new ModelStorageError("source-changed", "运行包的来源或内容已改变，请重新复制最新安装");
  }

  async installPrepared(
    location: LibraryLocation,
    modelDirectory: string,
    id: string,
    directory: string
  ): Promise<string> {
    const executable = runtimeExecutable(id);
    if (!executable) throw new ModelStorageError("invalid-path", "运行包类型无效");
    const file = await optionalStat(path.join(directory, executable));
    if (!file?.isFile() || !file.size)
      throw new ModelStorageError("unavailable", "运行包尚未完整准备，未发布");
    const asset: Asset = { id, source: directory, legacy: false },
      snapshot = await payload(asset);
    const target = this.packageDirectory(modelDirectory, id),
      root = this.directory(modelDirectory),
      info = await optionalStat(root);
    if (info && (!info.isDirectory() || info.isSymbolicLink()))
      throw new ModelStorageError("invalid-path", "运行包目录不是普通目录");
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    if ((await fs.realpath(root)) !== path.resolve(root))
      throw new ModelStorageError("invalid-path", "运行包目录经过链接");
    const existing = await optionalStat(target);
    if (existing) {
      if (
        !existing.isDirectory() ||
        existing.isSymbolicLink() ||
        contentKey(await payload({ ...asset, source: target }), false) !==
          contentKey(snapshot, false)
      )
        throw new ModelStorageError("conflict", "目标运行包已有其他内容，未覆盖");
      return target;
    }
    const space = await fs.statfs(root);
    if (space.bavail * space.bsize < snapshot.files.reduce((sum, file) => sum + file.size, 0))
      throw new ModelStorageError("no-space", "磁盘不足以发布完整运行包");
    await this.install(asset, snapshot, target, () => undefined);
    this.registry.location(location.name, location.locationId);
    return target;
  }

  async remove(location: LibraryLocation, modelDirectory: string, id: string): Promise<boolean> {
    const executable = runtimeExecutable(id);
    if (!executable) throw new ModelStorageError("invalid-path", "运行包类型无效");
    this.assertNotSharedLegacy(location, id);
    const resolved = this.executable(location, modelDirectory, id, executable);
    const suffix = executable.split("/").length;
    let target = resolved;
    for (let index = 0; index < suffix; index++) target = path.dirname(target);
    const info = await optionalStat(target);
    if (!info) return false;
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new ModelStorageError("invalid-path", "运行包目录不是普通目录");
    for (const other of this.registry.snapshot().libraries) {
      if (other.id === location.id) continue;
      for (const root of [
        this.registry.modelDirectoryForLocation(other, "transcription"),
        this.registry.defaultModelDirectory(other, "transcription"),
      ]) {
        const directory = this.packageDirectory(root, id);
        if (containsPath(directory, target) || containsPath(target, directory))
          throw new ModelStorageError("busy", "其他数据库仍引用此运行包，未删除共享安装");
      }
    }
    const asset: Asset = { id, source: target, legacy: false },
      snapshot = await payload(asset);
    if (snapshot.links.length)
      throw new ModelStorageError("invalid-path", "运行包包含链接，已保留当前安装");
    const marker = path.join(target, RECEIPT),
      markerInfo = await fs.lstat(marker).catch(() => null);
    if (!markerInfo?.isFile() || markerInfo.isSymbolicLink())
      throw new ModelStorageError("conflict", "未能确认运行包文件归属，已保留安装");
    const markerBytes = await fs.readFile(marker);
    let receipt: { format?: unknown; version?: unknown; id?: unknown; files?: unknown };
    try {
      receipt = JSON.parse(markerBytes.toString("utf8"));
    } catch {
      console.warn("[RuntimeAssets] Remove conflict:", { id, reason: "invalid-receipt" });
      throw new ModelStorageError("conflict", "运行包安装记录损坏，已保留当前文件");
    }
    const expectedFiles = snapshot.files.map(file => ({
      path: file.relative.replace(/\\/g, "/"),
      size: file.size,
      mode: file.mode,
      sha256: file.digest,
    }));
    if (
      !receipt ||
      receipt.format !== "tau-runtime" ||
      receipt.version !== 1 ||
      receipt.id !== id ||
      !Array.isArray(receipt.files) ||
      !receipt.files.every(validFileReceipt)
    ) {
      console.warn("[RuntimeAssets] Remove conflict:", { id, reason: "invalid-receipt" });
      throw new ModelStorageError("conflict", "运行包已被修改，已保留当前文件");
    }
    const recorded = new Map(
      receipt.files
        .filter(file => !runtimeMutableFile(id, file.path))
        .map(file => [file.path, file])
    );
    const current = new Map(
      expectedFiles
        .filter(file => !runtimeMutableFile(id, file.path))
        .map(file => [file.path, file])
    );
    const differences = {
      added: 0,
      missing: 0,
      contentChanged: 0,
      pythonBytecodeAdded: 0,
      cacheFiles: expectedFiles.filter(file => runtimeMutableFile(id, file.path)).length,
    };
    for (const [filename, file] of current) {
      const original = recorded.get(filename);
      if (!original) {
        differences.added++;
        if (/(?:^|\/)__pycache__\/|\.pyc$/i.test(filename)) differences.pythonBytecodeAdded++;
      } else {
        if (original.size !== file.size || original.sha256 !== file.sha256)
          differences.contentChanged++;
      }
    }
    for (const filename of recorded.keys()) if (!current.has(filename)) differences.missing++;
    if (
      recorded.size !== receipt.files.filter(file => !runtimeMutableFile(id, file.path)).length ||
      differences.added ||
      differences.missing ||
      differences.contentChanged
    ) {
      console.warn("[RuntimeAssets] Remove conflict:", {
        id,
        reason: "files-changed",
        differences,
      });
      throw new ModelStorageError("conflict", "运行包已被修改，已保留当前文件");
    }
    if (differences.cacheFiles)
      console.info("[RuntimeAssets] Removing generated cache:", {
        id,
        files: differences.cacheFiles,
      });
    await unchanged(asset, snapshot);
    this.registry.location(location.name, location.locationId);
    for (const file of snapshot.files) {
      if (
        stamp(await fs.lstat(file.source)) !== file.identity ||
        (await digest(file.source)) !== file.digest
      )
        throw new ModelStorageError("source-changed", "运行包已变化，停止移除");
      await fs.unlink(file.source);
    }
    if (
      stamp(await fs.lstat(marker)) !== stamp(markerInfo) ||
      !(await fs.readFile(marker)).equals(markerBytes)
    )
      throw new ModelStorageError("source-changed", "运行包安装记录已变化，停止移除");
    await fs.unlink(marker);
    for (const relative of [...snapshot.directories].reverse())
      await fs.rmdir(path.join(target, relative));
    return true;
  }

  async prepare(
    location: LibraryLocation,
    source: string,
    target: string,
    mode: "move" | "use",
    report: Progress = () => undefined
  ): Promise<RuntimePreparation> {
    if (path.basename(target) === "runtime-packages")
      throw new ModelStorageError("invalid-path", "请选择模型父目录，不能直接选择运行包目录");
    const discovered = await this.assets(location, source),
      retained = [...discovered.retained];
    const planned: Array<{ asset: Asset; source: Payload; target: string; installed?: Payload }> =
      [];
    let total = 0,
      copied = 0;
    for (const asset of discovered.assets) {
      console.info("[RuntimeAssets] 检查迁移运行包", {
        id: asset.id,
        source: asset.source,
        legacy: asset.legacy,
      });
      const value = await payload(asset),
        destination = this.packageDirectory(target, asset.id),
        exists = await optionalStat(destination);
      if (exists) {
        if (!exists.isDirectory() || exists.isSymbolicLink())
          throw new ModelStorageError("conflict", "目标已存在同名文件或链接：" + asset.id);
        const installed = await payload({ id: asset.id, source: destination, legacy: false });
        if (contentKey(installed, false) !== contentKey(value, false)) {
          const executable = runtimeExecutable(asset.id);
          if (
            !(mode === "use" || asset.legacy) ||
            !executable ||
            !existsSync(path.join(destination, executable))
          )
            throw new ModelStorageError(
              "conflict",
              "目标运行包与原安装不同，未覆盖任一份文件：" + asset.id
            );
        }
        planned.push({ asset, source: value, target: destination, installed });
      } else {
        total += value.files.reduce((sum, file) => sum + file.size, 0);
        planned.push({ asset, source: value, target: destination });
      }
      if (path.relative(asset.source, destination) !== "") retained.push(asset.source);
    }
    if (planned.some(item => !item.installed)) {
      const directory = this.directory(target);
      const info = await optionalStat(directory);
      if (info && (!info.isDirectory() || info.isSymbolicLink()))
        throw new ModelStorageError("invalid-path", "目标运行包根不是普通目录");
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      if ((await fs.realpath(directory)) !== path.resolve(directory))
        throw new ModelStorageError("invalid-path", "目标运行包根经过目录链接");
      const space = await fs.statfs(directory);
      if (space.bavail * space.bsize < total)
        throw new ModelStorageError("no-space", "目标磁盘不足以复制现有运行包");
    }
    report("copying", 0, total);
    for (const item of planned)
      if (!item.installed) {
        await this.install(item.asset, item.source, item.target, bytes => {
          copied += bytes;
          report("copying", copied, total);
        });
        item.installed = await payload({ id: item.asset.id, source: item.target, legacy: false });
      }
    const verify = async () => {
      for (const item of planned) {
        if (!item.installed) throw new ModelStorageError("source-changed", "运行包复制未完成");
        if (path.relative(item.asset.source, item.target) !== "")
          await unchanged(item.asset, item.source);
        await unchanged({ id: item.asset.id, source: item.target, legacy: false }, item.installed);
      }
    };
    await verify();
    report("verifying", copied, total);
    return {
      verify,
      retainedDirectories: [...new Set(retained)],
      sources: planned.map(item => ({ ...item.asset, signature: sourceSignature(item.source) })),
    };
  }

  private async install(
    asset: Asset,
    value: Payload,
    target: string,
    progress: (bytes: number) => void
  ): Promise<void> {
    const staging = await fs.mkdtemp(path.join(path.dirname(target), ".tau-runtime-copy-"));
    const created: Array<{ path: string; inode: string; source?: PayloadFile; bytes?: Buffer }> =
      [];
    const directories = [staging];
    let published = false;
    try {
      const preserveModes = await supportsFileMode(staging);
      for (const relative of value.directories)
        if (relative) {
          const directory = path.join(staging, relative);
          await fs.mkdir(directory);
          directories.push(directory);
        }
      for (const file of value.files) {
        const filename = path.join(staging, file.relative),
          reader = await fs.open(file.source, "r");
        try {
          if (stamp(await reader.stat()) !== file.identity)
            throw new ModelStorageError("source-changed", "运行包源文件已经变化");
          const writer = await fs.open(filename, "wx", 0o600);
          created.push({ path: filename, inode: inode(await writer.stat()), source: file });
          try {
            const buffer = Buffer.allocUnsafe(Math.max(1, Math.min(file.size, 256 * 1024)));
            let offset = 0;
            while (offset < file.size) {
              const { bytesRead } = await reader.read(
                buffer,
                0,
                Math.min(buffer.length, file.size - offset),
                offset
              );
              if (!bytesRead) throw new ModelStorageError("source-changed", "运行包源文件提前结束");
              let written = 0;
              while (written < bytesRead) {
                const result = await writer.write(
                  buffer,
                  written,
                  bytesRead - written,
                  offset + written
                );
                if (!result.bytesWritten) throw new Error("运行包目标写入失败");
                written += result.bytesWritten;
              }
              offset += bytesRead;
              progress(bytesRead);
            }
            await writer.sync();
          } finally {
            await writer.close();
          }
          if (preserveModes) await fs.chmod(filename, file.mode);
          if (
            stamp(await reader.stat()) !== file.identity ||
            (await digest(filename)) !== file.digest
          )
            throw new ModelStorageError("source-changed", "运行包文件校验不一致");
        } finally {
          await reader.close();
        }
      }
      const receipt = Buffer.from(
        JSON.stringify({
          format: "tau-runtime",
          version: 1,
          id: asset.id,
          files: value.files.map(file => ({
            path: file.relative.replace(/\\/g, "/"),
            size: file.size,
            mode: file.mode,
            sha256: file.digest,
          })),
        })
      );
      const marker = path.join(staging, RECEIPT),
        handle = await fs.open(marker, "wx", 0o600);
      created.push({ path: marker, inode: inode(await handle.stat()), bytes: receipt });
      try {
        await handle.writeFile(receipt);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await unchanged(asset, value);
      if (await optionalStat(target))
        throw new ModelStorageError("conflict", "目标运行包在复制期间出现其他内容，未覆盖");
      await fs.rename(staging, target);
      published = true;
    } finally {
      if (!published) {
        for (const file of created.reverse())
          try {
            const info = await fs.lstat(file.path);
            if (!info.isFile() || info.isSymbolicLink() || inode(info) !== file.inode) continue;
            if (file.source) {
              if (
                info.size > file.source.size ||
                stamp(await fs.stat(file.source.source)) !== file.source.identity ||
                (await digest(file.path)) !== (await digest(file.source.source, info.size))
              )
                continue;
            } else if (
              !file.bytes ||
              info.size > file.bytes.length ||
              (await digest(file.path)) !==
                createHash("sha256").update(file.bytes.subarray(0, info.size)).digest("hex")
            )
              continue;
            await fs.unlink(file.path);
          } catch (error) {
            if (!isMissingFile(error))
              console.warn("[RuntimeAssets] 保留未能安全回收的暂存文件", file.path);
          }
        for (const directory of directories.reverse())
          await fs.rmdir(directory).catch(() => undefined);
      }
    }
  }
}
