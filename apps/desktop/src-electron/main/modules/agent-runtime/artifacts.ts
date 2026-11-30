import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  toNamespacedPath,
} from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Disposable } from "@tau/plugins";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";

export interface AgentArtifactSource {
  readonly identity: string;
  readonly directory: string;
  readonly files: Readonly<Record<string, { readonly sha256: string; readonly mode?: number }>>;
  readonly links?: Readonly<
    Record<string, { readonly target: string; readonly directory: boolean }>
  >;
}

export interface AgentArtifactLease extends Disposable {
  readonly digest: string;
  readonly directory: string;
}

function artifactPath(value: string): void {
  if (
    !value ||
    value.includes("\0") ||
    value.includes("\\") ||
    isAbsolute(value) ||
    (process.platform === "win32" && /^[a-z]:/i.test(value)) ||
    value.split("/").some(part => !part || part === "." || part === "..")
  )
    throw new AgentProtocolError("INVALID_ARTIFACT", "产物需要规范的相对文件路径");
}

interface Descriptor {
  source: AgentArtifactSource;
  digest: string;
  record: string;
}
interface Artifact {
  digest: string;
  directory: string;
  references: number;
}
interface Preparation {
  controller: AbortController;
  ready: Promise<Artifact>;
  waiters: number;
  settled: boolean;
  failed: boolean;
  artifact?: Artifact;
}

function descriptor(input: AgentArtifactSource): Descriptor {
  if (!input.identity.trim() || !Object.keys(input.files).length)
    throw new AgentProtocolError("INVALID_ARTIFACT", "产物缺少身份或文件");
  const compare = ([left]: readonly [string, unknown], [right]: readonly [string, unknown]) =>
    left < right ? -1 : left > right ? 1 : 0;
  const files = Object.fromEntries(
    Object.entries(input.files)
      .sort(compare)
      .map(([path, file]) => {
        artifactPath(path);
        if (
          !/^[a-f0-9]{64}$/.test(file.sha256) ||
          (file.mode !== undefined &&
            (!Number.isSafeInteger(file.mode) || file.mode < 0 || file.mode > 0o7777))
        )
          throw new AgentProtocolError("INVALID_ARTIFACT", "产物文件摘要或模式无效");
        return [
          path,
          { sha256: file.sha256, ...(file.mode === undefined ? {} : { mode: file.mode }) },
        ];
      })
  );
  const links = Object.fromEntries(
    Object.entries(input.links ?? {})
      .sort(compare)
      .map(([path, link]) => {
        artifactPath(path);
        if (link.target !== ".") artifactPath(link.target);
        if (typeof link.directory !== "boolean")
          throw new AgentProtocolError("INVALID_ARTIFACT", "产物链接类型无效");
        return [path, { target: link.target, directory: link.directory }];
      })
  );
  const names = [...Object.keys(files), ...Object.keys(links)];
  const canonical = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  if (
    new Set(names.map(canonical)).size !== names.length ||
    Object.keys(links).some(link =>
      names.some(name => canonical(name).startsWith(canonical(link) + "/"))
    )
  )
    throw new AgentProtocolError("ARTIFACT_PATH_CONFLICT", "产物文件与链接路径冲突");
  const record = JSON.stringify({ version: 1, identity: input.identity, files, links });
  return {
    source: { identity: input.identity, directory: resolve(input.directory), files, links },
    digest: createHash("sha256").update(record).digest("hex"),
    record,
  };
}

function aborted(): AgentProtocolError {
  return new AgentProtocolError("ABORTED", "产物准备已取消", "not-started");
}
function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw aborted();
}

async function waiting<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  check(signal);
  if (!signal) return promise;
  let rejectCanceled: (error: Error) => void = () => {};
  const canceled = new Promise<never>((_resolve, reject) => {
    rejectCanceled = reject;
  });
  const abort = () => rejectCanceled(aborted());
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([promise, canceled]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function fileDigest(path: string, signal: AbortSignal): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) digest.update(chunk);
  return digest.digest("hex");
}

/** 主进程持有内容寻址的代码副本；引用覆盖真实进程寿命，回收与取得引用使用同一屏障。 */
export class AgentArtifactStore implements Disposable {
  private readonly root: string;
  private readonly preparations = new Map<string, Preparation>();
  private readonly stages = new Set<string>();
  private maintenance: Promise<void> = Promise.resolve();
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(root: string) {
    this.root = resolve(root);
  }

  async acquire(
    source: AgentArtifactSource,
    options: { signal?: AbortSignal } = {}
  ): Promise<AgentArtifactLease> {
    const input = descriptor(source);
    check(options.signal);
    await waiting(this.maintenance, options.signal);
    this.assertOpen();
    check(options.signal);
    let preparation = this.preparations.get(input.digest);
    const previous =
      preparation?.controller.signal.aborted && !preparation.settled ? preparation : undefined;
    if (!preparation || previous) {
      const controller = new AbortController();
      const pending: Preparation = {
        controller,
        waiters: 0,
        settled: false,
        failed: false,
        ready: Promise.resolve()
          .then(async () => {
            try {
              await previous?.ready;
            } catch {
              // A canceled preparation must finish before its replacement starts.
            }
            return this.prepare(input, controller.signal);
          })
          .then(
            artifact => {
              pending.artifact = artifact;
              pending.settled = true;
              return artifact;
            },
            error => {
              pending.settled = true;
              pending.failed = true;
              if (!pending.waiters && this.preparations.get(input.digest) === pending)
                this.preparations.delete(input.digest);
              throw error;
            }
          ),
      };
      void pending.ready.catch(() => {});
      this.preparations.set(input.digest, pending);
      preparation = pending;
    }
    const pending = preparation;
    pending.waiters++;
    try {
      const artifact = await waiting(pending.ready, options.signal);
      await waiting(this.maintenance, options.signal);
      this.assertOpen();
      check(options.signal);
      artifact.references++;
      let released = false;
      return Object.freeze({
        digest: artifact.digest,
        directory: artifact.directory,
        dispose: () => {
          if (!released) {
            released = true;
            artifact.references--;
          }
        },
      });
    } finally {
      pending.waiters--;
      if (!pending.waiters && !pending.settled) pending.controller.abort();
      if (!pending.waiters && pending.failed && this.preparations.get(input.digest) === pending)
        this.preparations.delete(input.digest);
    }
  }

  collectUnused(): Promise<void> {
    const collected = this.maintenance.then(async () => {
      await mkdir(this.root, { recursive: true });
      for (const entry of await readdir(this.root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const path = join(this.root, entry.name);
        if (entry.name.startsWith("stage-")) {
          if (!this.stages.has(path)) await this.remove(path);
          continue;
        }
        if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
        const pending = this.preparations.get(entry.name);
        if (pending && (!pending.settled || pending.waiters || pending.artifact?.references))
          continue;
        if (this.preparations.get(entry.name) === pending) this.preparations.delete(entry.name);
        await this.remove(path);
      }
    });
    this.maintenance = collected.catch(() => {});
    return collected;
  }

  dispose(): Promise<void> {
    this.closing ??= this.cleanup();
    return this.closing;
  }

  private async prepare(input: Descriptor, signal: AbortSignal): Promise<Artifact> {
    check(signal);
    await mkdir(this.root, { recursive: true });
    const destination = join(this.root, input.digest);
    let exists = false;
    try {
      await lstat(destination);
      exists = true;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    if (exists) return this.verify(input, destination, signal);
    const staging = join(this.root, "stage-" + randomUUID());
    this.stages.add(staging);
    try {
      const directory = join(staging, "files");
      await mkdir(directory, { recursive: true });
      for (const [name, expected] of Object.entries(input.source.files)) {
        check(signal);
        const from = join(input.source.directory, name);
        const to = join(directory, name);
        const mode = expected.mode ?? (await stat(from)).mode & 0o7777;
        await mkdir(dirname(to), { recursive: true });
        const digest = createHash("sha256");
        await pipeline(
          createReadStream(from),
          new Transform({
            transform(chunk, _encoding, next) {
              digest.update(chunk);
              next(null, chunk);
            },
          }),
          createWriteStream(to, { flags: "wx", mode }),
          { signal }
        );
        if (digest.digest("hex") !== expected.sha256)
          throw new AgentProtocolError(
            "ARTIFACT_INTEGRITY_MISMATCH",
            "产物源在准备时变化或摘要不符",
            "not-started",
            true,
            { file: name }
          );
        await chmod(to, mode);
      }
      for (const [name, link] of Object.entries(input.source.links ?? {})) {
        check(signal);
        const to = join(directory, name);
        await mkdir(dirname(to), { recursive: true });
        const target =
          process.platform === "win32" && link.directory
            ? join(destination, "files", link.target)
            : relative(dirname(to), join(directory, link.target)) || ".";
        await symlink(
          target,
          to,
          link.directory ? (process.platform === "win32" ? "junction" : "dir") : "file"
        );
      }
      await writeFile(join(staging, "record.json"), input.record, { flag: "wx" });
      check(signal);
      try {
        await rename(staging, destination);
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          !["EEXIST", "ENOTEMPTY", "EPERM"].includes(String(error.code))
        )
          throw error;
        return await this.verify(input, destination, signal);
      }
      return { digest: input.digest, directory: join(destination, "files"), references: 0 };
    } finally {
      try {
        await this.remove(staging);
      } finally {
        this.stages.delete(staging);
      }
    }
  }

  private async verify(input: Descriptor, path: string, signal: AbortSignal): Promise<Artifact> {
    try {
      return await this.verifyContents(input, path, signal);
    } catch (error) {
      if (error instanceof AgentProtocolError || signal.aborted) throw error;
      throw new AgentProtocolError(
        "ARTIFACT_CORRUPT",
        "已固化产物缺失或无法读取",
        "not-started",
        false
      );
    }
  }

  private async verifyContents(
    input: Descriptor,
    path: string,
    signal: AbortSignal
  ): Promise<Artifact> {
    check(signal);
    if ((await readFile(join(path, "record.json"), "utf8")) !== input.record)
      throw new AgentProtocolError("ARTIFACT_CORRUPT", "已固化产物的记录发生变化");
    const directory = join(path, "files");
    for (const [name, expected] of Object.entries(input.source.files)) {
      check(signal);
      const file = join(directory, name);
      const info = await lstat(file);
      if (
        !info.isFile() ||
        (await fileDigest(file, signal)) !== expected.sha256 ||
        (process.platform !== "win32" &&
          expected.mode !== undefined &&
          (info.mode & 0o7777) !== expected.mode)
      )
        throw new AgentProtocolError(
          "ARTIFACT_CORRUPT",
          "已固化产物文件发生变化",
          "not-started",
          false,
          { file: name }
        );
    }
    const canonical = (value: string) =>
      process.platform === "win32"
        ? toNamespacedPath(resolve(value)).toLowerCase()
        : resolve(value);
    for (const [name, link] of Object.entries(input.source.links ?? {})) {
      const file = join(directory, name);
      if (
        !(await lstat(file)).isSymbolicLink() ||
        canonical(resolve(dirname(file), await readlink(file))) !==
          canonical(join(directory, link.target))
      )
        throw new AgentProtocolError("ARTIFACT_CORRUPT", "已固化产物链接发生变化");
    }
    return { digest: input.digest, directory, references: 0 };
  }

  private async remove(path: string): Promise<void> {
    if (dirname(path) !== this.root || !/^(?:[a-f0-9]{64}|stage-[a-f0-9-]+)$/.test(basename(path)))
      throw new Error("产物回收路径越界");
    await rm(path, { recursive: true, force: true });
  }

  private async cleanup(): Promise<void> {
    this.closed = true;
    for (const pending of this.preparations.values())
      if (!pending.settled) pending.controller.abort();
    await Promise.allSettled([...this.preparations.values()].map(pending => pending.ready));
    await this.maintenance;
  }

  private assertOpen(): void {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "产物存储已关闭");
  }
}
