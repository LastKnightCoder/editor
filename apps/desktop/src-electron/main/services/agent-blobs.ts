import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, unlink, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentProtocolPeer, AgentMethodContext } from "@tau/plugins/agent-peer";
import type { AgentBlobOwner, AgentBlobReference } from "@tau/plugins/agent-blobs";
import { parseAgentBlobReference } from "@tau/plugins/agent-blobs";
import type { Disposable } from "@tau/plugins";
import { AgentProtocolError, agentJson } from "@tau/plugins/agent-protocol";
import { runtimeRecord, runtimeString } from "../modules/agent-runtime/validation";
import { AgentHostServiceRegistry } from "@tau/plugins/agent-host";

interface Scope {
  readonly owner: AgentBlobOwner;
  readonly controller: AbortController;
  readonly pending: Set<Promise<unknown>>;
  readonly uploads: Set<string>;
  readonly leases: Set<string>;
  closing?: Promise<void>;
}
interface Upload {
  removing?: Promise<void>;
  handleClosed?: boolean;
  unwatch?(): void;
  state: "open" | "sealing" | "canceling";
  controller: AbortController;
  id: string;
  scope: Scope;
  file: string;
  handle: FileHandle;
  size: number;
  type: string;
  name?: string;
  lastModified?: number;
  offset: number;
  tail: Promise<unknown>;
  chunks: Map<number, string>;
}
interface Entry {
  id: string;
  file: string;
  size: number;
  type: string;
  name?: string;
  lastModified?: number;
  leases: Set<string>;
  readers: number;
  deleting?: Promise<void>;
}
interface Lease {
  readonly reference: AgentBlobReference;
  readonly entry: Entry;
  readonly scope: Scope;
  unwatch?(): void;
}
const chunkSize = 64 * 1024;
const scopeKey = (owner: AgentBlobOwner) =>
  JSON.stringify([
    owner.runtimeId,
    owner.generation,
    owner.workspaceId,
    owner.sessionId,
    owner.epoch,
  ]);
const sameRuntime = (a: AgentBlobOwner, b: AgentBlobOwner) =>
  a.runtimeId === b.runtimeId && a.generation === b.generation;

export function createAgentBlobHost(source: string | AgentBlobStore) {
  const store = typeof source === "string" ? new AgentBlobStore(source) : source;
  const services = new AgentHostServiceRegistry({ connect: peer => store.connect(peer) });
  for (const method of [
    "begin",
    "append",
    "seal",
    "cancel",
    "retain",
    "claim",
    "read",
    "release",
  ]) {
    services.register(
      { domain: "tau.blobs", method, payloadVersion: { major: 1, minor: 0 } },
      async (value, context) => agentJson(await store.invoke(method, value, context)),
      { replay: method === "append" || method === "read" ? "repeatable" : "retain" }
    );
  }
  return { store, services };
}

/** 主进程持有真实文件；租约随会话作用域释放，跨作用域保留必须显式建立新租约。 */
export class AgentBlobStore {
  private readonly scopes = new Map<string, Scope>();
  private readonly uploads = new Map<string, Upload>();
  private readonly leases = new Map<string, Lease>();
  private readonly entries = new Set<Entry>();
  private readonly directory: string;
  private ready: Promise<unknown> | undefined;

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  async readBytes(input: AgentBlobReference, context: AgentMethodContext): Promise<Uint8Array> {
    const reference = parseAgentBlobReference(input);
    const scope = this.scopes.get(scopeKey(context.execution));
    if (!scope) throw new AgentProtocolError("RESOURCE_SCOPE_CLOSED", "二进制资源作用域已关闭");
    const signal = AbortSignal.any([context.signal, scope.controller.signal]);
    const pending = Promise.resolve().then(async () => {
      signal.throwIfAborted();
      const entry = this.lease(reference).entry;
      entry.readers++;
      try {
        const bytes = await readFile(entry.file, { signal });
        if (bytes.length !== entry.size)
          throw new AgentProtocolError("RESOURCE_TRUNCATED", "二进制资源内容长度不一致", "unknown");
        return new Uint8Array(bytes);
      } finally {
        entry.readers--;
        await this.collect(entry);
      }
    });
    scope.pending.add(pending);
    void pending.then(
      () => scope.pending.delete(pending),
      () => scope.pending.delete(pending)
    );
    return pending;
  }

  async putBytes(
    bytes: Uint8Array,
    metadata: { type: string; name?: string; lastModified?: number },
    context: AgentMethodContext
  ): Promise<AgentBlobReference> {
    const begun = (await this.invoke("begin", { size: bytes.length, ...metadata }, context)) as {
      uploadId: string;
      chunkSize: number;
    };
    try {
      for (let offset = 0; offset < bytes.length; offset += begun.chunkSize) {
        context.signal.throwIfAborted();
        await this.invoke(
          "append",
          {
            uploadId: begun.uploadId,
            offset,
            data: Buffer.from(bytes.subarray(offset, offset + begun.chunkSize)).toString("base64"),
          },
          context
        );
      }
      return parseAgentBlobReference(
        await this.invoke("seal", { uploadId: begun.uploadId }, context)
      );
    } catch (error) {
      await this.invoke("cancel", { uploadId: begun.uploadId }, context).catch(() => {});
      throw error;
    }
  }

  connect(peer: AgentProtocolPeer): Disposable {
    const retired = new Set<Promise<void>>();
    const errors: unknown[] = [];
    const create = () => {
      const owner = { ...peer.runtimeIdentity, ...peer.sessionContext };
      const key = scopeKey(owner);
      if (this.scopes.has(key))
        throw new AgentProtocolError("RESOURCE_SCOPE_CONFLICT", "二进制资源作用域已存在");
      const scope: Scope = {
        owner,
        controller: new AbortController(),
        pending: new Set(),
        uploads: new Set(),
        leases: new Set(),
      };
      this.scopes.set(key, scope);
      return scope;
    };
    let current = create();
    const changed = peer.onSessionChanged(() => {
      const cleanup = this.closeScope(current);
      retired.add(cleanup);
      void cleanup.then(
        () => retired.delete(cleanup),
        error => {
          retired.delete(cleanup);
          errors.push(error);
        }
      );
      current = create();
    });
    return {
      dispose: async () => {
        changed.dispose();
        const results = await Promise.allSettled([this.closeScope(current), ...retired]);
        for (const result of results) if (result.status === "rejected") errors.push(result.reason);
        if (errors.length) throw new AggregateError(errors, "二进制资源作用域清理失败");
      },
    };
  }

  async invoke(method: string, input: unknown, context: AgentMethodContext) {
    const value = runtimeRecord(input, "二进制资源操作");
    const owner = { ...context.execution };
    if (method === "release") {
      const reference = parseAgentBlobReference(value.reference);
      if (!sameRuntime(reference.owner, owner))
        throw new AgentProtocolError("RESOURCE_OWNER_MISMATCH", "不能释放其他运行时的租约");
      await this.release(reference);
      return null;
    }
    if (method === "cancel") {
      const id = runtimeString(value.uploadId, "上传身份");
      const upload = this.uploads.get(id);
      if (!upload) return null;
      if (!sameRuntime(upload.scope.owner, owner))
        throw new AgentProtocolError("RESOURCE_OWNER_MISMATCH", "上传属于其他运行时");
      upload.state = "canceling";
      upload.controller.abort();
      await upload.tail;
      await this.removeUpload(upload);
      return null;
    }
    const scope = this.scopes.get(scopeKey(owner));
    if (!scope || scope.controller.signal.aborted)
      throw new AgentProtocolError("RESOURCE_SCOPE_CLOSED", "二进制资源作用域已关闭");
    const signal = AbortSignal.any([context.signal, scope.controller.signal]);
    const run = async () => {
      signal.throwIfAborted();
      if (method === "begin") return this.begin(value, scope, signal);
      if (method === "append") return this.append(value, scope, signal);
      if (method === "seal") return this.seal(value, scope, signal);
      const reference = parseAgentBlobReference(value.reference);
      const lease = this.lease(reference);
      if (method === "retain") return agentJson(this.addLease(lease.entry, scope));
      if (scopeKey(reference.owner) !== scopeKey(owner))
        throw new AgentProtocolError("RESOURCE_OWNER_MISMATCH", "请先为当前作用域保留资源");
      if (method === "claim") {
        lease.unwatch?.();
        return null;
      }
      if (method === "read") return this.read(lease.entry, value, signal);
      throw new AgentProtocolError("UNKNOWN_METHOD", "二进制资源方法尚未实现");
    };
    const pending = Promise.resolve().then(run);
    scope.pending.add(pending);
    void pending.then(
      () => scope.pending.delete(pending),
      () => scope.pending.delete(pending)
    );
    return pending;
  }

  private async begin(value: Record<string, unknown>, scope: Scope, signal: AbortSignal) {
    if (
      !Number.isSafeInteger(value.size) ||
      (value.size as number) < 0 ||
      typeof value.type !== "string" ||
      (value.name !== undefined && typeof value.name !== "string") ||
      (value.lastModified !== undefined && !Number.isFinite(value.lastModified))
    )
      throw new AgentProtocolError("INVALID_BLOB", "二进制资源元数据无效");
    this.ready ??= mkdir(this.directory, { recursive: true }).catch(error => {
      this.ready = undefined;
      throw error;
    });
    await this.ready;
    signal.throwIfAborted();
    const id = randomUUID();
    const file = join(this.directory, id + ".blob");
    const handle = await open(file, "wx", 0o600);
    try {
      signal.throwIfAborted();
      this.uploads.set(id, {
        state: "open",
        controller: new AbortController(),
        id,
        scope,
        file,
        handle,
        size: value.size as number,
        type: new Blob([], { type: value.type }).type,
        ...(typeof value.name === "string" ? { name: value.name } : {}),
        ...(typeof value.lastModified === "number" ? { lastModified: value.lastModified } : {}),
        offset: 0,
        tail: Promise.resolve(),
        chunks: new Map(),
      });
      scope.uploads.add(id);
      const upload = this.uploads.get(id)!;
      const abort = () => {
        upload.state = "canceling";
        upload.controller.abort();
        void upload.tail.then(() => this.removeUpload(upload)).catch(() => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      upload.unwatch = () => signal.removeEventListener("abort", abort);
      return { uploadId: id, chunkSize };
    } catch (error) {
      await handle.close();
      await unlink(file);
      throw error;
    }
  }

  private upload(value: Record<string, unknown>, scope: Scope): Upload {
    const id = runtimeString(value.uploadId, "上传身份");
    const upload = this.uploads.get(id);
    if (!upload || upload.scope !== scope || upload.state !== "open")
      throw new AgentProtocolError("UPLOAD_CLOSED", "上传已结束或属于其他作用域");
    return upload;
  }

  private append(value: Record<string, unknown>, scope: Scope, signal: AbortSignal) {
    const upload = this.upload(value, scope);
    signal = AbortSignal.any([signal, upload.controller.signal]);
    if (
      !Number.isSafeInteger(value.offset) ||
      (value.offset as number) < 0 ||
      typeof value.data !== "string"
    )
      throw new AgentProtocolError("INVALID_CHUNK", "二进制数据块无效");
    const bytes = Buffer.from(value.data, "base64");
    if (!bytes.length || bytes.length > chunkSize || bytes.toString("base64") !== value.data)
      throw new AgentProtocolError("INVALID_CHUNK", "二进制数据块编码或分块长度无效");
    const offset = value.offset as number;
    const hash = createHash("sha256").update(bytes).digest("hex");
    const pending = upload.tail.then(async () => {
      signal.throwIfAborted();
      if (offset < upload.offset) {
        if (upload.chunks.get(offset) !== hash)
          throw new AgentProtocolError("CHUNK_CONFLICT", "重复的数据块与原内容不一致", "unknown");
        return { offset: offset + bytes.length };
      }
      if (offset !== upload.offset || offset + bytes.length > upload.size)
        throw new AgentProtocolError("CHUNK_ORDER_CONFLICT", "数据块位置与上传进度不一致");
      let written = 0;
      while (written < bytes.length) {
        signal.throwIfAborted();
        const next = await upload.handle.write(
          bytes,
          written,
          bytes.length - written,
          offset + written
        );
        if (!next.bytesWritten) throw new Error("二进制资源写入未取得进展");
        written += next.bytesWritten;
      }
      signal.throwIfAborted();
      upload.chunks.set(offset, hash);
      upload.offset += bytes.length;
      return { offset: upload.offset };
    });
    upload.tail = pending.catch(() => {});
    return pending;
  }

  private seal(value: Record<string, unknown>, scope: Scope, signal: AbortSignal) {
    const upload = this.upload(value, scope);
    upload.state = "sealing";
    signal = AbortSignal.any([signal, upload.controller.signal]);
    const pending = upload.tail.then(async () => {
      signal.throwIfAborted();
      if (upload.offset !== upload.size) {
        upload.state = "open";
        throw new AgentProtocolError("UPLOAD_INCOMPLETE", "上传内容尚未完整，不能发布");
      }
      await upload.handle.close();
      upload.handleClosed = true;
      signal.throwIfAborted();
      this.uploads.delete(upload.id);
      scope.uploads.delete(upload.id);
      upload.unwatch?.();
      const entry: Entry = {
        id: upload.id,
        file: upload.file,
        size: upload.size,
        type: upload.type,
        name: upload.name,
        lastModified: upload.lastModified,
        leases: new Set(),
        readers: 0,
      };
      this.entries.add(entry);
      return agentJson(this.addLease(entry, scope, signal));
    });
    upload.tail = pending.catch(() => {});
    return pending;
  }

  private addLease(entry: Entry, scope: Scope, signal?: AbortSignal): AgentBlobReference {
    scope.controller.signal.throwIfAborted();
    const reference = parseAgentBlobReference({
      kind: "tau.blob.v1",
      id: entry.id,
      leaseId: randomUUID(),
      owner: scope.owner,
      size: entry.size,
      type: entry.type,
      ...(entry.name === undefined ? {} : { name: entry.name }),
      ...(entry.lastModified === undefined ? {} : { lastModified: entry.lastModified }),
    });
    const lease: Lease = { reference, entry, scope };
    this.leases.set(reference.leaseId, lease);
    entry.leases.add(reference.leaseId);
    scope.leases.add(reference.leaseId);
    if (signal) {
      const abort = () => {
        void this.release(reference).catch(() => {});
      };
      signal.addEventListener("abort", abort, { once: true });
      lease.unwatch = () => signal.removeEventListener("abort", abort);
      if (signal.aborted) abort();
    }
    return reference;
  }

  private lease(reference: AgentBlobReference): Lease {
    const lease = this.leases.get(reference.leaseId);
    if (!lease || JSON.stringify(lease.reference) !== JSON.stringify(reference))
      throw new AgentProtocolError("RESOURCE_RELEASED", "二进制资源引用已释放或不匹配");
    return lease;
  }

  private async read(entry: Entry, value: Record<string, unknown>, signal: AbortSignal) {
    if (
      !Number.isSafeInteger(value.offset) ||
      (value.offset as number) < 0 ||
      (value.offset as number) > entry.size
    )
      throw new AgentProtocolError("INVALID_CHUNK", "读取位置无效");
    entry.readers++;
    try {
      const offset = value.offset as number;
      const length = Math.min(chunkSize, entry.size - offset);
      const handle = await open(entry.file, "r");
      try {
        const bytes = Buffer.alloc(length);
        let total = 0;
        while (total < length) {
          signal.throwIfAborted();
          const next = await handle.read(bytes, total, length - total, offset + total);
          if (!next.bytesRead) throw new Error("二进制资源内容被截断");
          total += next.bytesRead;
        }
        signal.throwIfAborted();
        return { offset, nextOffset: offset + length, data: bytes.toString("base64") };
      } finally {
        await handle.close();
      }
    } finally {
      entry.readers--;
      await this.collect(entry);
    }
  }

  private async release(reference: AgentBlobReference) {
    const lease = this.leases.get(reference.leaseId);
    if (!lease) return;
    this.lease(reference);
    this.leases.delete(reference.leaseId);
    lease.unwatch?.();
    lease.scope.leases.delete(reference.leaseId);
    lease.entry.leases.delete(reference.leaseId);
    await this.collect(lease.entry);
  }

  private collect(entry: Entry): Promise<void> {
    if (entry.leases.size || entry.readers) return Promise.resolve();
    entry.deleting ??= this.unlink(entry.file)
      .then(() => {
        this.entries.delete(entry);
      })
      .catch(error => {
        entry.deleting = undefined;
        throw error;
      });
    return entry.deleting;
  }

  private removeUpload(upload: Upload): Promise<void> {
    if (this.uploads.get(upload.id) !== upload) return Promise.resolve();
    upload.removing ??= (async () => {
      await upload.tail;
      if (!upload.handleClosed) {
        await upload.handle.close();
        upload.handleClosed = true;
      }
      await this.unlink(upload.file);
      this.uploads.delete(upload.id);
      upload.scope.uploads.delete(upload.id);
      upload.unwatch?.();
    })().catch(error => {
      upload.removing = undefined;
      throw error;
    });
    return upload.removing;
  }

  private closeScope(scope: Scope): Promise<void> {
    if (scope.closing) return scope.closing;
    scope.controller.abort(
      new AgentProtocolError("RESOURCE_SCOPE_CLOSED", "资源作用域已关闭", "unknown")
    );
    this.scopes.delete(scopeKey(scope.owner));
    scope.closing = (async () => {
      await Promise.allSettled([...scope.pending]);
      const results = await Promise.allSettled([
        ...[...scope.uploads]
          .map(id => this.uploads.get(id))
          .filter((value): value is Upload => !!value)
          .map(upload => this.removeUpload(upload)),
        ...[...scope.leases]
          .map(id => this.leases.get(id))
          .filter((value): value is Lease => !!value)
          .map(lease => this.release(lease.reference)),
      ]);
      const errors = results
        .filter(result => result.status === "rejected")
        .map(result => result.reason);
      if (errors.length) throw new AggregateError(errors, "二进制资源清理失败");
    })();
    return scope.closing;
  }

  async collectUnused(): Promise<void> {
    const results = await Promise.allSettled([
      ...[...this.entries].map(entry => this.collect(entry)),
      ...[...this.uploads.values()]
        .filter(upload => upload.scope.controller.signal.aborted)
        .map(upload => this.removeUpload(upload)),
    ]);
    const errors = results
      .filter(result => result.status === "rejected")
      .map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "未使用二进制资源回收失败");
  }

  private async unlink(file: string): Promise<void> {
    try {
      await unlink(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
