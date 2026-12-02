import type { SyncProvider } from "@tau/plugins/sync";
import { bytesHash } from "@tau/database-replication/transport";
import type { ReplicaObjectProvider } from "@tau/database-replication/transport";

type Call = (
  method: Exclude<keyof SyncProvider, "uploadFile">,
  args: unknown[]
) => Promise<unknown>;

export class PluginReplicaProvider implements ReplicaObjectProvider {
  #closed = false;
  #closing: Promise<void> | undefined;
  constructor(
    readonly root: string,
    private readonly call: Call,
    private readonly release: () => Promise<void>,
    readonly maxObjectBytes = 128 * 1024 * 1024
  ) {
    if (!/^tau-replica-v1\/[a-f0-9]{64}\/$/.test(root)) throw new Error("插件复制资料库范围无效");
    if (!Number.isSafeInteger(maxObjectBytes) || maxObjectBytes < 1)
      throw new Error("插件复制对象预算无效");
  }
  private name(name: string, prefix = false): void {
    const tail = name.slice(this.root.length);
    if (
      !name.startsWith(this.root) ||
      name.length > 4096 ||
      !/^[a-zA-Z0-9._/-]*$/.test(tail) ||
      (!prefix && (!tail || tail.endsWith("/"))) ||
      tail
        .split("/")
        .some(
          (part, index, parts) =>
            part === "." || part === ".." || (!part && !(prefix && index === parts.length - 1))
        )
    )
      throw new Error("同步对象越出插件资料库范围或名称无效");
  }
  private async request(method: Parameters<Call>[0], args: unknown[]): Promise<unknown> {
    if (this.#closed) throw new DOMException("插件复制会话已结束", "AbortError");
    const value = await this.call(method, args);
    if (this.#closed) throw new DOMException("插件复制会话已结束", "AbortError");
    return value;
  }
  async get(name: string): Promise<Uint8Array | undefined> {
    this.name(name);
    const exists = await this.request("fileExists", [name]);
    if (typeof exists !== "boolean") throw new Error("同步插件必须返回布尔状态");
    if (!exists) return;
    const value = await this.request("downloadFile", [name]);
    if (!(value instanceof Uint8Array)) throw new Error("同步插件必须返回文件字节");
    if (value.byteLength > this.maxObjectBytes) throw new Error("同步对象超过接纳预算");
    return new Uint8Array(value);
  }
  async putImmutable(name: string, bytes: Uint8Array): Promise<void> {
    this.name(name);
    if (bytes.byteLength > this.maxObjectBytes) throw new Error("同步对象超过接纳预算");
    const expected = bytesHash(bytes);
    let result: unknown, writeError: unknown;
    let completed = false;
    try {
      result = await this.request("createFileIfAbsent", [name, new Uint8Array(bytes)]);
      completed = true;
    } catch (error) {
      writeError = error;
    }
    if (completed && typeof result !== "boolean") throw new Error("同步插件必须返回布尔状态");
    if (result === true) return;
    // false 也可能表示网络失败；只有回读相同字节才能确认原上传。
    const stored = await this.get(name);
    if (!stored) throw new Error("同步提供方未能确认对象已保存", { cause: writeError });
    if (bytesHash(stored) !== expected) throw new Error("不可变同步对象内容冲突");
  }
  async list(prefix: string, after?: string): Promise<{ names: string[] }> {
    this.name(prefix, true);
    if (after !== undefined) {
      this.name(after);
      if (!after.startsWith(prefix)) throw new Error("同步对象游标越出列举范围");
    }
    const files = await this.request("listFiles", [prefix]);
    if (!Array.isArray(files)) throw new Error("同步插件必须返回文件列表");
    const entries: readonly unknown[] = files;
    const seen = new Set<string>();
    for (const file of entries) {
      if (!file || typeof file !== "object" || !("path" in file) || typeof file.path !== "string")
        throw new Error("同步插件返回的对象描述无效");
      this.name(file.path);
      if (!file.path.startsWith(prefix)) throw new Error("同步对象越出列举范围");
      if (seen.has(file.path)) throw new Error("同步插件返回重复对象");
      seen.add(file.path);
    }
    // 现有 SDK 在插件内完成分页；这里不把完整列举伪装成远端增量游标。
    return { names: [...seen].filter(name => after === undefined || name > after).sort() };
  }
  close(): Promise<void> {
    this.#closed = true;
    this.#closing ??= this.release();
    return this.#closing;
  }
}
