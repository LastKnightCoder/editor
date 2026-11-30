import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { basename, join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import type { BackendContext } from "@tau/plugins/backend";
import { installerCode, installerMetadata, installerWorkerCode } from "../generated/pi-installer";
import {
  object,
  text,
  parseInstallRequest,
  parseSnapshot,
  resourceKinds,
  sourceOf,
  type InstalledPackage,
  type InstallRequest,
  type ResourceKind,
} from "./model";
import { digest, readPackage } from "./snapshot";

export function defaultCacheRoot(pluginId: string): string {
  const base =
    process.env.XDG_CACHE_HOME ??
    (process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData/Local"))
      : process.platform === "darwin"
        ? join(homedir(), "Library/Caches")
        : join(homedir(), ".cache"));
  return resolve(process.env.TAU_PI_EXTENSION_CACHE ?? join(base, "taunote", pluginId));
}
export function publishFile(file: string, contents: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}
function immutableFile(file: string, contents: string): void {
  if (existsSync(file)) {
    if (readFileSync(file, "utf8") !== contents) throw new Error("安装工具缓存内容不一致");
    return;
  }
  publishFile(file, contents);
}
function displaySource(source: string): string {
  return source.replace(/((?:https?|ssh):\/\/)[^/\s@]+@/g, "$1[credentials]@");
}

export class PiInstaller {
  private readonly library: string;
  private readonly worker: string;
  constructor(
    readonly cacheRoot: string,
    private readonly tools: BackendContext["process"]
  ) {
    const metadata = JSON.stringify(installerMetadata);
    const toolchain = join(
      cacheRoot,
      "toolchains",
      digest(installerCode + metadata + installerWorkerCode)
    );
    this.library = join(toolchain, "installer.mjs");
    this.worker = join(toolchain, "worker.mjs");
    immutableFile(this.library, installerCode);
    immutableFile(join(toolchain, "package.json"), metadata);
    immutableFile(this.worker, installerWorkerCode);
  }
  rootFor(operationId: string): string {
    return join(this.cacheRoot, "installations", digest(text(operationId)));
  }
  assertRequest(operationId: string, value: unknown): void {
    const request = parseInstallRequest(value);
    const fingerprint = digest(JSON.stringify(request));
    const root = this.rootFor(operationId);
    for (const name of ["job.json", "snapshot.json", "failure.json"]) {
      const file = join(root, name);
      if (
        existsSync(file) &&
        object(JSON.parse(readFileSync(file, "utf8"))).fingerprint !== fingerprint
      )
        throw new Error("同一安装身份不能替换来源");
    }
  }
  async install(
    operationId: string,
    value: InstallRequest,
    signal: AbortSignal
  ): Promise<InstalledPackage> {
    const request = parseInstallRequest(value),
      fingerprint = digest(JSON.stringify(request));
    this.assertRequest(operationId, request);
    const root = this.rootFor(operationId),
      installationId = basename(root);
    const startedAt = Date.now();
    const fields = { operationId, installationId };
    signal.throwIfAborted();
    if (existsSync(join(root, "snapshot.json"))) {
      const snapshot = parseSnapshot(JSON.parse(readFileSync(join(root, "snapshot.json"), "utf8")));
      if (snapshot.fingerprint !== fingerprint) throw new Error("同一安装身份不能替换来源");
      const reference = {
        installationId,
        root,
        revision: snapshot.revision,
        summary: snapshot.summary,
      };
      readPackage(reference);
      console.info("[pi-extension] install.snapshot.reused", {
        ...fields,
        revision: reference.revision,
      });
      return reference;
    }
    mkdirSync(dirname(root), { recursive: true, mode: 0o700 });
    try {
      mkdirSync(root, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error("安装身份已有未完成任务，请查询原任务或使用新身份重试");
      throw error;
    }
    publishFile(
      join(root, "job.json"),
      JSON.stringify({ operationId, fingerprint, pid: process.pid })
    );
    publishFile(
      join(root, "request.json"),
      JSON.stringify({ root, library: this.library, request })
    );
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      );
      console.info("[pi-extension] install.worker.start", fields);
      const result = await this.tools.run("node", [this.worker, join(root, "request.json")], {
        signal,
        timeoutMs: 0,
        env,
      });
      console.info("[pi-extension] install.worker.exit", {
        ...fields,
        exitCode: result.exitCode,
        elapsedMs: Date.now() - startedAt,
      });
      signal.throwIfAborted();
      if (!existsSync(join(root, "result.json")))
        throw new Error(displaySource(result.stderr || result.stdout || "Pi 安装进程未返回结果"));
      const prepared = object(JSON.parse(readFileSync(join(root, "result.json"), "utf8")));
      if (!prepared.ok || result.exitCode !== 0)
        throw new Error(
          displaySource(
            [typeof prepared.error === "string" ? prepared.error : "Pi 安装程序失败", result.stderr]
              .filter(Boolean)
              .join("\n")
          )
        );
      const body = object(prepared.value),
        paths = object(body.resources);
      const resources = {} as Record<ResourceKind, string[]>;
      for (const kind of resourceKinds) {
        if (!Array.isArray(paths[kind])) throw new Error("Pi 资源解析结果无效");
        resources[kind] = paths[kind].map(text);
      }
      if (!Array.isArray(body.packageRoots)) throw new Error("Pi 包目录无效");
      const info =
        Array.isArray(body.packageInfo) && body.packageInfo[0] ? object(body.packageInfo[0]) : {};
      const source = displaySource(sourceOf(request.spec));
      const payload = {
        formatVersion: 1 as const,
        installationId,
        fingerprint,
        summary: {
          name: typeof info.name === "string" && info.name ? info.name : basename(source),
          version: typeof info.version === "string" ? info.version : "",
          source,
          counts: Object.fromEntries(
            resourceKinds.map(kind => [kind, resources[kind].length])
          ) as Record<ResourceKind, number>,
        },
        resources,
        packageRoots: body.packageRoots.map(text),
      };
      const revision = digest(JSON.stringify(payload));
      const snapshot = parseSnapshot({ ...payload, revision });
      signal.throwIfAborted();
      publishFile(join(root, "snapshot.json"), JSON.stringify(snapshot));
      console.info("[pi-extension] install.snapshot.published", {
        ...fields,
        revision,
        resourceCounts: snapshot.summary.counts,
        packageCount: snapshot.packageRoots.length,
        elapsedMs: Date.now() - startedAt,
      });
      return { installationId, root, revision, summary: snapshot.summary };
    } catch (error) {
      console.warn("[pi-extension] install.snapshot.unpublished", {
        ...fields,
        canceled: signal.aborted,
        elapsedMs: Date.now() - startedAt,
        errorType: error instanceof Error ? "Error" : typeof error,
      });
      try {
        publishFile(
          join(root, "failure.json"),
          JSON.stringify({
            cancelled: signal.aborted,
            fingerprint,
            error: displaySource(error instanceof Error ? error.message : String(error)),
          })
        );
      } catch {
        /* 安装失败时可能已无可用磁盘空间。 */
      }
      throw error;
    }
  }
}
