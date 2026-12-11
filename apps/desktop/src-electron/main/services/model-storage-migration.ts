import fs from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import type { ModelStorageKind } from "@/commands/contracts/model-storage";
import type { StoredModel } from "./model-storage-catalog";
import { isMissingFile, ModelStorageError } from "./model-storage-error";
import { supportsFileMode } from "./filesystem-permissions";
import { isAppleDoubleFile } from "./appledouble";

interface ModelFile {
  name: string;
  size: number;
  identity: string;
  mode: number;
  digest?: string;
}

export interface ModelFiles {
  name: string;
  files: ModelFile[];
}

const identity = (info: Awaited<ReturnType<typeof fs.lstat>>) =>
  [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(":");

async function optionalStat(filename: string, followLinks = false) {
  try {
    return await (followLinks ? fs.stat(filename) : fs.lstat(filename));
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

export async function canonicalDirectory(directory: string): Promise<string> {
  if (typeof directory !== "string" || !path.isAbsolute(directory) || directory.includes("\0"))
    throw new ModelStorageError("invalid-path", "请选择一个绝对目录路径");
  try {
    return await fs.realpath(directory);
  } catch (error) {
    if (!isMissingFile(error)) throw error;
    const parent = path.dirname(directory);
    if (parent === directory) throw new ModelStorageError("unavailable", "模型所在磁盘不可用");
    return path.join(await canonicalDirectory(parent), path.basename(directory));
  }
}

function contains(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
  );
}

export function assertModelRootSeparation(a: string, b: string) {
  if (path.relative(a, b) !== "" && (contains(a, b) || contains(b, a)))
    throw new ModelStorageError("invalid-path", "语音与向量模型目录不能互相包含");
}

export async function validateModelDirectories(
  source: string,
  target: string,
  allowUnavailableSource = false
) {
  const sourcePath = canonicalDirectory(source).catch(error => {
    if (
      !allowUnavailableSource ||
      typeof source !== "string" ||
      !path.isAbsolute(source) ||
      source.includes("\0")
    )
      throw error;
    return path.resolve(source);
  });
  const [from, to] = await Promise.all([sourcePath, canonicalDirectory(target)]);
  if (contains(from, to) || contains(to, from))
    throw new ModelStorageError("invalid-path", "新旧模型目录不能相同，也不能互相包含");
  const info = await optionalStat(to);
  if (!info?.isDirectory())
    throw new ModelStorageError("unavailable", "目标目录不可用，请重新选择");
  return { source: from, target: to };
}

export async function recognizedModels(
  directory: string,
  catalog: StoredModel[]
): Promise<string[]> {
  const result: string[] = [];
  for (const model of catalog) {
    const root = path.join(directory, model.name);
    const rootInfo = await optionalStat(root, true);
    if (!rootInfo) continue;
    if (!rootInfo.isDirectory()) continue;
    let ready = true;
    for (const file of model.files) {
      const info = await optionalStat(path.join(root, file), true);
      if (
        !info?.isFile() ||
        info.isSymbolicLink() ||
        info.size <= 0 ||
        (model.marker?.file === file && info.size !== model.marker.bytes)
      ) {
        ready = false;
        break;
      }
    }
    if (ready) result.push(model.name);
  }
  return result;
}

async function modelFiles(directory: string, name: string): Promise<ModelFile[]> {
  const root = path.join(directory, name);
  const result: ModelFile[] = [];
  const visit = async (relative: string) => {
    const filename = path.join(root, relative);
    if (await isAppleDoubleFile(filename)) return;
    const info = await fs.lstat(filename);
    if (info.isSymbolicLink())
      throw new ModelStorageError(
        "invalid-path",
        "模型目录内存在链接，请使用普通文件目录：" + filename
      );
    if (info.isDirectory()) {
      for (const entry of (await fs.readdir(filename)).sort())
        await visit(path.join(relative, entry));
    } else if (info.isFile())
      result.push({
        name: relative,
        size: info.size,
        identity: identity(info),
        mode: info.mode & 0o777,
      });
    else throw new ModelStorageError("invalid-path", "模型目录包含不支持的文件：" + filename);
  };
  await visit("");
  return result;
}

export async function collectModelFiles(directory: string, names: string[]): Promise<ModelFiles[]> {
  const result: ModelFiles[] = [];
  for (const name of names) result.push({ name, files: await modelFiles(directory, name) });
  return result;
}

async function digest(filename: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyModel(directory: string, model: ModelFiles, sameIdentity: boolean) {
  const actual = await modelFiles(directory, model.name);
  if (actual.length !== model.files.length)
    throw new ModelStorageError("source-changed", "模型文件在操作期间发生变化：" + model.name);
  for (let i = 0; i < actual.length; i++) {
    const expected = model.files[i];
    const file = actual[i];
    if (
      file.name !== expected.name ||
      file.size !== expected.size ||
      (sameIdentity && file.identity !== expected.identity) ||
      (expected.digest &&
        (await digest(path.join(directory, model.name, file.name))) !== expected.digest)
    )
      throw new ModelStorageError("source-changed", "模型文件在操作期间发生变化：" + model.name);
  }
}

/** 只撤销本次创建且身份未变的文件，不递归删除用户目录。 */
async function removeCreated(
  files: Array<{ filename: string; identity: string }>,
  directories: string[]
) {
  for (const file of files) {
    const info = await optionalStat(file.filename);
    if (info && identity(info) === file.identity) await fs.unlink(file.filename);
  }
  for (const directory of [...new Set(directories)].sort((a, b) => b.length - a.length)) {
    try {
      await fs.rmdir(directory);
    } catch (error) {
      if (
        !isMissingFile(error) &&
        !(
          error instanceof Error &&
          "code" in error &&
          ["ENOTEMPTY", "EEXIST"].includes(String(error.code))
        )
      )
        throw error;
    }
  }
}

export async function stageModelMigration(
  source: string,
  target: string,
  models: ModelFiles[],
  report: (phase: "copying" | "verifying", bytes: number) => void,
  kind: ModelStorageKind
) {
  let staging: string | undefined;
  const createdFiles: Array<{ filename: string; identity: string }> = [];
  const createdDirectories: string[] = [];
  let copied = 0;
  const rollback = () => removeCreated(createdFiles, createdDirectories);
  try {
    await reclaimStaging(source, target, kind);
    const space = await fs.statfs(target);
    const required = models.reduce(
      (sum, model) => sum + model.files.reduce((n, file) => n + file.size, 0),
      0
    );
    if (space.bavail * space.bsize < required)
      throw new ModelStorageError("no-space", "目标磁盘剩余空间不足");
    staging = await fs.mkdtemp(path.join(target, ".tau-model-move-"));
    const preserveModes = await supportsFileMode(staging);
    await fs.writeFile(
      path.join(staging, "owner.json"),
      JSON.stringify({
        format: "tau-model-move-v1",
        source,
        target,
        kind,
        pid: process.pid,
        name: path.basename(staging),
      }),
      { flag: "wx", mode: 0o600 }
    );
    for (const model of models) {
      const existing = await optionalStat(path.join(target, model.name));
      if (existing && (!existing.isDirectory() || existing.isSymbolicLink()))
        throw new ModelStorageError("conflict", "目标已存在同名文件或链接：" + model.name);
      for (const file of model.files) {
        const input = path.join(source, model.name, file.name);
        const before = await fs.lstat(input);
        if (identity(before) !== file.identity || before.isSymbolicLink())
          throw new ModelStorageError("source-changed", "原模型文件已发生变化：" + input);
        if (existing) {
          file.digest = await digest(input);
          copied += file.size;
          report("verifying", copied);
        } else {
          const output = path.join(staging, model.name, file.name);
          await fs.mkdir(path.dirname(output), { recursive: true });
          const hash = createHash("sha256");
          await pipeline(
            createReadStream(input),
            new Transform({
              transform(chunk, _encoding, callback) {
                hash.update(chunk);
                copied += chunk.length;
                report("copying", copied);
                callback(null, chunk);
              },
            }),
            createWriteStream(output, { flags: "wx" })
          );
          file.digest = hash.digest("hex");
          report("verifying", copied);
          if ((await digest(output)) !== file.digest)
            throw new ModelStorageError("io", "复制后的模型校验失败：" + model.name);
          if (preserveModes) await fs.chmod(output, file.mode);
        }
      }
      await verifyModel(source, model, true);
      if (existing) {
        try {
          await verifyModel(target, model, false);
        } catch (error) {
          throw new ModelStorageError(
            "conflict",
            "目标已有内容不同或不完整的模型：" + model.name + "（" + String(error) + "）"
          );
        }
        continue;
      }
      // 暂存与目标位于同一磁盘，逐模型原子发布；进程中断不会留下半个正式模型。
      const root = path.join(target, model.name);
      if (await optionalStat(root))
        throw new ModelStorageError("conflict", "发布时目标目录出现同名模型：" + model.name);
      await fs.rename(path.join(staging, model.name), root);
      createdDirectories.push(root);
      for (const file of model.files) {
        const destination = path.join(root, file.name);
        createdFiles.push({
          filename: destination,
          identity: identity(await fs.lstat(destination)),
        });
        let parent = path.dirname(destination);
        while (parent !== root) {
          createdDirectories.push(parent);
          parent = path.dirname(parent);
        }
      }
    }
    const stage = staging;
    return {
      async verify() {
        for (const model of models) {
          await verifyModel(source, model, true);
          await verifyModel(target, model, false);
        }
      },
      rollback,
      dispose: () => fs.rm(stage, { recursive: true, force: true }),
    };
  } catch (error) {
    await rollback().catch(cleanupError =>
      console.warn("[ModelStorage] 目标临时文件清理失败", cleanupError)
    );
    if (staging)
      await fs
        .rm(staging, { recursive: true, force: true })
        .catch(cleanupError => console.warn("[ModelStorage] 暂存目录清理失败", cleanupError));
    throw error;
  }
}

/** 仅回收有本机迁移归属记录的暂存目录，活动的其他进程与未知目录不动。 */
async function reclaimStaging(source: string, target: string, kind: ModelStorageKind) {
  for (const entry of await fs.readdir(target, { withFileTypes: true })) {
    if (
      !entry.name.startsWith(".tau-model-move-") ||
      !entry.isDirectory() ||
      entry.isSymbolicLink()
    )
      continue;
    const directory = path.join(target, entry.name);
    try {
      const value: unknown = JSON.parse(
        await fs.readFile(path.join(directory, "owner.json"), "utf8")
      );
      if (!value || typeof value !== "object") continue;
      const owner = value as Record<string, unknown>;
      if (
        owner.format !== "tau-model-move-v1" ||
        owner.source !== source ||
        owner.target !== target ||
        owner.kind !== kind ||
        owner.name !== entry.name ||
        typeof owner.pid !== "number" ||
        !Number.isInteger(owner.pid) ||
        owner.pid <= 0
      )
        continue;
      if (owner.pid !== process.pid) {
        try {
          process.kill(owner.pid, 0);
          continue;
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") continue;
        }
      }
      if ((await fs.realpath(directory)) !== directory) continue;
      await fs.rm(directory, { recursive: true, force: true });
    } catch (error) {
      if (!isMissingFile(error))
        console.warn("[ModelStorage] 保留无法确认归属的暂存目录", directory, error);
    }
  }
}

export async function cleanupSourceModels(
  source: string,
  target: string,
  models: ModelFiles[]
): Promise<string[]> {
  const retained: string[] = [];
  for (const model of models) {
    try {
      await verifyModel(target, model, false);
      await verifyModel(source, model, true);
      const directories = [path.join(source, model.name)];
      for (const file of model.files) {
        const filename = path.join(source, model.name, file.name);
        if (
          identity(await fs.lstat(filename)) !== file.identity ||
          (await fs.realpath(filename)) !== filename
        )
          throw new ModelStorageError("source-changed", "原模型文件已发生变化：" + filename);
        await fs.unlink(filename);
        let parent = path.dirname(filename);
        while (parent !== path.join(source, model.name)) {
          directories.push(parent);
          parent = path.dirname(parent);
        }
      }
      await removeCreated([], directories);
      if (await optionalStat(path.join(source, model.name)))
        retained.push(path.join(source, model.name));
    } catch (error) {
      console.warn("[ModelStorage] 已切换目录，保留未能清理的原模型", error);
      retained.push(path.join(source, model.name));
    }
  }
  return retained;
}
