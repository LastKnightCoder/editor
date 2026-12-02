import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  readDesktopPluginManifest,
  assertDesktopPluginCompatibility,
  type DesktopPluginPackage as DevelopmentPluginPackage,
} from "../../../shared/plugin-package";
import client from "../../../package.json";
import type {
  PackageFileFingerprint,
  PluginPackageIntegrityCache,
} from "./plugin-package-integrity-cache";
import {
  validateDistributionManifest,
  isSkillPackageManifest,
  isTemplateManifest,
  assertSkillPackageCompatibility,
  type SkillPackageManifest,
  type TemplateManifest,
  type TemplateI18nResources,
} from "@tau/plugins/template";
import { readTemplatePackage } from "./template-package";
import { assertPluginCompatibility } from "@tau/plugins/host";

const MAX_CONCURRENT_INTEGRITY_READS = 8;
let sharedIntegrityCache: PluginPackageIntegrityCache | undefined;

export function setPluginPackageIntegrityCache(cache: PluginPackageIntegrityCache | undefined) {
  sharedIntegrityCache = cache;
}

export type DistributionPackage =
  | DevelopmentPluginPackage
  | { manifest: TemplateManifest; messages?: TemplateI18nResources }
  | { manifest: SkillPackageManifest };
export const isTemplatePackage = (
  artifact: DistributionPackage
): artifact is { manifest: TemplateManifest; messages?: TemplateI18nResources } =>
  isTemplateManifest(artifact.manifest);
export const isSkillPackage = (
  artifact: DistributionPackage
): artifact is { manifest: SkillPackageManifest } => isSkillPackageManifest(artifact.manifest);

/** 安装事务与扫描共用静态分发校验；纯模板不进入代码包求值链。 */
export async function readDistributionPackage(
  directory: string,
  clientVersion = client.version,
  cache?: PluginPackageIntegrityCache
): Promise<DistributionPackage> {
  cache ??= sharedIntegrityCache;
  const value = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
  const manifest = readDesktopDistributionManifest(value);
  if (isTemplateManifest(manifest)) {
    const template = await readTemplatePackage(directory, clientVersion);
    return {
      manifest: template.manifest,
      ...(template.messages ? { messages: template.messages } : {}),
    };
  }
  if (isSkillPackageManifest(manifest)) return readSkillPackage(directory, clientVersion, cache);
  return readPluginPackage(directory, clientVersion, cache);
}

export function readDesktopDistributionManifest(value: unknown) {
  return validateDistributionManifest(value);
}

export async function readDistributionManifest(directory: string, clientVersion = client.version) {
  const read = packageReader(await realpath(directory));
  const manifest = readDesktopDistributionManifest(
    JSON.parse((await read("manifest.json")).toString("utf8"))
  );
  if (isTemplateManifest(manifest)) assertPluginCompatibility(manifest, clientVersion);
  else if (isSkillPackageManifest(manifest))
    assertSkillPackageCompatibility(manifest, { platform: "desktop", appVersion: clientVersion });
  else {
    const application = readDesktopPluginManifest(manifest);
    assertDesktopPluginCompatibility(application, clientVersion);
    return application;
  }
  return manifest;
}

export interface PluginPackageReadMetrics {
  files: number;
  bytes: number;
  readMs: number;
  hashMs: number;
}

/** 读取包内文件只经此函数：解析真实路径后必须仍在包目录内，且是普通文件。 */
interface PackageFileLocation {
  path: string;
  fingerprint: PackageFileFingerprint;
}

type PackageReader = ((relative: string) => Promise<Buffer>) & {
  inspect: (relative: string) => Promise<PackageFileLocation>;
};

function packageReader(root: string): PackageReader {
  const inspect = async (relative: string): Promise<PackageFileLocation> => {
    const target = await realpath(path.resolve(root, relative));
    const contained = path.relative(root, target);
    const info = await stat(target);
    if (
      !contained ||
      contained.startsWith(".." + path.sep) ||
      path.isAbsolute(contained) ||
      !info.isFile()
    )
      throw new Error("插件文件必须位于插件目录内");
    return {
      path: target,
      fingerprint: {
        size: info.size,
        mtimeMs: info.mtimeMs,
        ctimeMs: info.ctimeMs,
        birthtimeMs: info.birthtimeMs,
        dev: info.dev,
        ino: info.ino,
      },
    };
  };
  const read = Object.assign(
    async (relative: string) => {
      const location = await inspect(relative);
      return readFile(location.path);
    },
    { inspect }
  );
  return read;
}

async function readVerifiedFiles(
  read: (relative: string) => Promise<Buffer>,
  integrity: Record<string, string>,
  retainedFiles: readonly string[] = [],
  cache?: PluginPackageIntegrityCache,
  metrics?: PluginPackageReadMetrics
) {
  const files = new Map<string, Buffer>();
  const names = Object.keys(integrity);
  const retained = new Set(retainedFiles);
  let nextIndex = 0;
  let failed = false;
  let failure: unknown;
  const verifyNext = async () => {
    while (!failed) {
      const index = nextIndex++;
      if (index >= names.length) return;
      const name = names[index];
      try {
        const location = await (read as PackageReader).inspect(name);
        let content: Buffer | undefined;
        if (!cache?.has(location.path, integrity[name], location.fingerprint)) {
          const started = performance.now();
          content = await readFile(location.path);
          if (metrics) {
            metrics.files++;
            metrics.bytes += content.byteLength;
            metrics.readMs += performance.now() - started;
          }
          const afterRead = await (read as PackageReader).inspect(name);
          if (
            location.path !== afterRead.path ||
            JSON.stringify(location.fingerprint) !== JSON.stringify(afterRead.fingerprint)
          )
            throw new Error("插件产物在校验期间发生变化");
          const hashStarted = performance.now();
          const digest = createHash("sha256").update(content).digest("hex");
          if (metrics) metrics.hashMs += performance.now() - hashStarted;
          if (digest !== integrity[name])
            throw new Error("插件产物不完整或已变化，请完成构建后刷新列表");
          cache?.set(afterRead.path, integrity[name], afterRead.fingerprint);
        }
        if (retained.has(name)) {
          if (!content) {
            content = await readFile(location.path);
            const afterRead = await (read as PackageReader).inspect(name);
            if (
              location.path !== afterRead.path ||
              JSON.stringify(location.fingerprint) !== JSON.stringify(afterRead.fingerprint)
            )
              throw new Error("插件产物在读取期间发生变化");
          }
          files.set(name, content);
        }
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
      }
    }
  };
  const workerCount = Math.min(MAX_CONCURRENT_INTEGRITY_READS, names.length);
  await Promise.all(Array.from({ length: workerCount }, verifyNext));
  if (failed) throw failure;
  return files;
}

/** Skill 包只做静态校验：文件齐全且摘要一致，正文由 Skill 模块按需读取。 */
async function readSkillPackage(
  directory: string,
  clientVersion: string,
  cache?: PluginPackageIntegrityCache
): Promise<{ manifest: SkillPackageManifest }> {
  cache ??= sharedIntegrityCache;
  const read = packageReader(await realpath(directory));
  const manifestText = (await read("manifest.json")).toString("utf8");
  const manifest = validateDistributionManifest(JSON.parse(manifestText));
  if (!isSkillPackageManifest(manifest)) throw new Error("插件包类型已变化，请重试");
  assertSkillPackageCompatibility(manifest, { platform: "desktop", appVersion: clientVersion });
  await readVerifiedFiles(read, manifest.integrity, [], cache);
  if ((await read("manifest.json")).toString("utf8") !== manifestText)
    throw new Error("插件构建仍在变化，请构建完成后重试");
  return { manifest };
}

export async function readPluginPackage(
  directory: string,
  clientVersion = client.version,
  cache?: PluginPackageIntegrityCache,
  metrics?: PluginPackageReadMetrics
): Promise<DevelopmentPluginPackage> {
  cache ??= sharedIntegrityCache;
  const read = packageReader(await realpath(directory));
  const manifestText = (await read("manifest.json")).toString("utf8");
  const manifest = readDesktopPluginManifest(JSON.parse(manifestText));
  assertDesktopPluginCompatibility(manifest, clientVersion);
  const files = await readVerifiedFiles(
    read,
    manifest.integrity,
    [
      manifest.main,
      ...(manifest.styles ? [manifest.styles] : []),
      ...(manifest.backend ? [manifest.backend.entry] : []),
    ],
    cache,
    metrics
  );
  const codeFile = files.get(manifest.main);
  if (!codeFile) throw new Error(`插件入口文件缺失：${manifest.main}`);
  const stylesFile = manifest.styles ? files.get(manifest.styles) : undefined;
  const code = codeFile.toString("utf8");
  const css = stylesFile?.toString("utf8");
  if (!code.trim()) throw new Error("插件入口为空");
  if (manifest.backend) {
    const backendFile = files.get(manifest.backend.entry);
    if (!backendFile) throw new Error(`插件后台入口文件缺失：${manifest.backend.entry}`);
    if (!backendFile.toString("utf8").trim()) throw new Error("插件后台入口为空");
  }
  if ((await read("manifest.json")).toString("utf8") !== manifestText)
    throw new Error("插件构建仍在变化，请构建完成后重试");
  return { manifest, code, css };
}

export async function verifyPluginPackage(
  directory: string,
  manifest: DevelopmentPluginPackage["manifest"],
  cache: PluginPackageIntegrityCache
) {
  const read = packageReader(await realpath(directory));
  const expected = JSON.stringify(manifest);
  const before = (await read("manifest.json")).toString("utf8");
  if (JSON.stringify(readDesktopPluginManifest(JSON.parse(before))) !== expected)
    throw new Error("插件包已变化，请刷新后重试");
  await readVerifiedFiles(read, manifest.integrity, [], cache);
  if ((await read("manifest.json")).toString("utf8") !== before)
    throw new Error("插件构建仍在变化，请构建完成后重试");
}
