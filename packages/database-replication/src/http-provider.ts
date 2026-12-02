import {
  ReplicaProviderCursorExpired,
  type ReplicaObjectProvider,
  type ReplicaObjectChanges,
} from "./transport";
async function responseBytes(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > limit) throw new Error("同步响应超过接纳预算");
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
const responseJson = async (response: Response): Promise<unknown> =>
  JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(await responseBytes(response, 4 * 1024 * 1024))
  );
export class HttpReplicaProvider implements ReplicaObjectProvider {
  protected readonly headers: Record<string, string>;
  readonly #timeout: number;
  readonly #maxBytes: number;
  readonly #abortController: () => AbortController;
  constructor(
    readonly url: string,
    token: string,
    options: {
      readonly timeoutMilliseconds?: number;
      readonly maxObjectBytes?: number;
      readonly createAbortController?: () => AbortController;
    } = {}
  ) {
    const address = new URL(url);
    if (!["http:", "https:"].includes(address.protocol) || address.username || address.password)
      throw new Error("同步提供方地址无效");
    this.#abortController = options.createAbortController ?? (() => new AbortController());
    this.headers = { authorization: `Bearer ${token}` };
    this.#timeout = options.timeoutMilliseconds ?? 10000;
    this.#maxBytes = options.maxObjectBytes ?? 128 * 1024 * 1024;
    if (
      !Number.isSafeInteger(this.#timeout) ||
      this.#timeout < 1 ||
      this.#timeout > 2147483647 ||
      !Number.isSafeInteger(this.#maxBytes) ||
      this.#maxBytes < 1 ||
      this.#maxBytes > 128 * 1024 * 1024
    )
      throw new Error("本地同步传输预算无效");
  }
  private async request<T>(
    path: string,
    init: RequestInit,
    consume: (response: Response) => Promise<T>
  ): Promise<T> {
    const controller = this.#abortController(),
      timer = setTimeout(() => controller.abort(new Error("本地同步请求超时")), this.#timeout);
    try {
      const response = await fetch(new URL(path, this.url), {
        ...init,
        headers: { ...this.headers, ...init.headers },
        signal: controller.signal,
      });
      return await consume(response);
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      controller.abort();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  async get(name: string): Promise<Uint8Array | undefined> {
    return this.request(`/objects/${encodeURIComponent(name)}`, {}, async response => {
      const bytes = await responseBytes(response, response.ok ? this.#maxBytes : 4096);
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`同步读取失败: ${response.status}`);
      return bytes;
    });
  }
  async putImmutable(name: string, bytes: Uint8Array): Promise<void> {
    await this.request(
      `/objects/${encodeURIComponent(name)}`,
      {
        method: "PUT",
        body: Uint8Array.from(bytes).buffer,
      },
      async response => {
        await responseBytes(response, 4096);
        if (response.status === 409) throw new Error("同步基线或不可变对象发生冲突，原对象未覆盖");
        if (!response.ok) throw new Error(`同步写入失败: ${response.status}`);
      }
    );
  }
  async list(prefix: string, after?: string): Promise<{ names: string[]; next?: string }> {
    const url = new URL("/objects", this.url);
    url.searchParams.set("prefix", prefix);
    if (after) url.searchParams.set("after", after);
    const value = await this.request(url.pathname + url.search, {}, async response => {
      if (!response.ok) throw new Error(`同步列举失败: ${response.status}`);
      return responseJson(response);
    });
    if (!value || typeof value !== "object" || !Array.isArray(Reflect.get(value, "names")))
      throw new Error("同步列举回执无效");
    const names: unknown[] = Reflect.get(value, "names"),
      next: unknown = Reflect.get(value, "next");
    if (
      !names.every(name => typeof name === "string") ||
      (next !== undefined && typeof next !== "string")
    )
      throw new Error("同步列举游标无效");
    return { names: names as string[], ...(typeof next === "string" ? { next } : {}) };
  }
  async changes(prefix: string, cursor?: string): Promise<ReplicaObjectChanges> {
    const url = new URL("/changes", this.url);
    url.searchParams.set("prefix", prefix);
    if (cursor) url.searchParams.set("cursor", cursor);
    const value = await this.request(url.pathname + url.search, {}, async response => {
      if (response.status === 410)
        throw new ReplicaProviderCursorExpired("同步服务的变更游标已过期，重新补拉");
      if (!response.ok) throw new Error(`同步变更读取失败: ${response.status}`);
      return responseJson(response);
    });
    if (!value || typeof value !== "object") throw new Error("同步变更回执无效");
    const names: unknown = Reflect.get(value, "names"),
      next: unknown = Reflect.get(value, "cursor"),
      hasMore: unknown = Reflect.get(value, "hasMore");
    if (
      !Array.isArray(names) ||
      !names.every(name => typeof name === "string") ||
      typeof next !== "string" ||
      !next ||
      next.length > 4096 ||
      typeof hasMore !== "boolean"
    )
      throw new Error("同步变更游标无效");
    return { names, cursor: next, hasMore };
  }
}
