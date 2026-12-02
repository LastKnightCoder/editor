import { request } from "node:https";
import { lookup } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { OnlineImportProvider } from "../../../../shared/content-import-online";
import { assertImportJsonBudget } from "../json-budget";

export interface OnlineResponse {
  status: number;
  header(name: string): string | undefined;
  body: AsyncIterable<Uint8Array>;
  cancel(): void;
}
export type OnlineTransport = (
  url: URL,
  options: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
  }
) => Promise<OnlineResponse>;

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(network, prefix);

export function publicOnlineAddress(address: string) {
  if (isIP(address) === 4) return !blocked.check(address);
  // Only global IPv6 unicast is eligible; mapped/private/link-local addresses are excluded.
  return isIP(address) === 6 && /^[23]/i.test(address) && !/^2001:db8:/i.test(address);
}

export function onlineUrl(value: string | URL): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    url.href.length > 16384
  )
    throw new Error("在线附件必须使用不含凭据的 HTTPS 地址");
  const name = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(name) && !publicOnlineAddress(name)) throw new Error("在线来源不能访问本机或私有网络");
  if (!name.includes(".") || /(?:^|\.)(localhost|local|internal|home|lan)$/i.test(name))
    throw new Error("在线来源不能访问本机或私有网络");
  return url;
}

/** Pin a checked public address per request, including each redirect. No proxy credentials or cookies. */
export const requestOnlineHttps: OnlineTransport = async (input, options) => {
  const url = onlineUrl(input);
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true });
  if (!addresses.length || addresses.some(item => !publicOnlineAddress(item.address)))
    throw new Error("在线来源不能访问本机或私有网络");
  const address = addresses[0];
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        method: options.method,
        headers: options.headers,
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
        family: address.family,
        agent: false,
      },
      incoming => {
        resolve({
          status: incoming.statusCode ?? 0,
          header: name => {
            const value = incoming.headers[name.toLowerCase()];
            return Array.isArray(value) ? value[0] : value;
          },
          body: incoming,
          cancel: () => incoming.destroy(),
        });
      }
    );
    outgoing.setTimeout(30_000, () => outgoing.destroy(new Error("在线来源请求超时")));
    outgoing.once("error", () => reject(new Error("无法连接在线来源，请检查网络后重试")));
    outgoing.end(options.body);
  });
};

export class OnlineHttp {
  private nextRequest = 0;
  constructor(
    private readonly provider: OnlineImportProvider,
    private readonly token: string,
    private readonly checkpoint: () => void,
    private readonly transport: OnlineTransport = requestOnlineHttps,
    private readonly pause: (milliseconds: number) => Promise<void> = delay,
    private readonly interval = provider === "airtable" ? 225 : 350
  ) {}
  private async wait(milliseconds: number) {
    this.checkpoint();
    if (milliseconds > 300_000)
      throw new Error("ONLINE_RATE_LIMIT: 在线服务要求较长等待，请稍后重新导入");
    if (milliseconds > 0) await this.pause(milliseconds);
    this.checkpoint();
  }
  private async response(url: URL, body?: object): Promise<OnlineResponse> {
    const host = this.provider === "airtable" ? "api.airtable.com" : "api.notion.com";
    if (url.origin !== `https://${host}`) throw new Error("无效的在线 API 地址");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/json",
    };
    if (this.provider === "notion") headers["Notion-Version"] = "2026-03-11";
    if (body) headers["Content-Type"] = "application/json";
    for (let attempt = 0; ; attempt++) {
      await this.wait(Math.max(0, this.nextRequest - Date.now()));
      this.nextRequest = Date.now() + this.interval;
      const response = await this.transport(url, {
        method: body ? "POST" : "GET",
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.status >= 200 && response.status < 300) return response;
      let errorData: Record<string, unknown> = {};
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response.body) {
          this.checkpoint();
          if ((size += chunk.length) > 65536) break;
          chunks.push(Buffer.from(chunk));
        }
        if (size <= 65536) {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (parsed?.additional_data && typeof parsed.additional_data === "object")
            errorData = parsed.additional_data;
        }
      } catch {
        this.checkpoint();
      } finally {
        response.cancel();
      }
      if (errorData.rate_limit_reason === "public_api_request_blocked")
        throw new Error(
          "ONLINE_RATE_LIMIT: 在线来源已限制此连接的访问，请先在来源服务检查连接状态"
        );
      const retry = [429, 500, 502, 503, 504, 529].includes(response.status);
      const retryHeader = response.header("retry-after") ?? errorData.retry_after,
        seconds = retryHeader === undefined ? NaN : Number(retryHeader);
      if (retry && attempt < 5) {
        const backoff = Math.min(
          60_000,
          (this.provider === "airtable" && response.status === 429 ? 30000 : 1000) * 2 ** attempt
        );
        const wait =
          Number.isFinite(seconds) && seconds >= 0
            ? Math.max(seconds * 1000, attempt ? backoff : 0)
            : backoff;
        await this.wait(wait);
        continue;
      }
      throw new OnlineApiError(response.status);
    }
  }
  async json(path: string, body?: object): Promise<unknown> {
    const base =
      this.provider === "airtable" ? "https://api.airtable.com" : "https://api.notion.com";
    const response = await this.response(new URL(path, base), body);
    let size = 0;
    const chunks: Buffer[] = [];
    try {
      const length = Number(response.header("content-length"));
      if (length > 8 * 1024 * 1024)
        throw new Error("在线来源单页响应超过 8 MiB 预算，请缩小来源范围");
      for await (const chunk of response.body) {
        this.checkpoint();
        size += chunk.length;
        if (size > 8 * 1024 * 1024)
          throw new Error("在线来源单页响应超过 8 MiB 预算，请缩小来源范围");
        chunks.push(Buffer.from(chunk));
      }
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
      assertImportJsonBudget(text);
      try {
        return JSON.parse(text);
      } catch {
        throw new Error("在线来源返回了无效 JSON");
      }
    } finally {
      response.cancel();
    }
  }
  async download(value: string, path: string) {
    let url = onlineUrl(value);
    let response: OnlineResponse | undefined;
    for (let redirects = 0; redirects <= 5; redirects++) {
      this.checkpoint();
      // Never forward API credentials, even when the resource points back at an API host.
      response = await this.transport(url, { method: "GET", headers: { Accept: "*/*" } });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.header("location");
      response.cancel();
      response = undefined;
      if (!location) throw new Error("在线附件重定向缺少地址");
      url = onlineUrl(new URL(location, url));
    }
    if (!response) throw new Error("在线附件重定向过多");
    let size = 0;
    try {
      if (response.status !== 200) throw new Error("在线附件读取失败，请检查来源权限或过期链接");
      if (Number(response.header("content-length")) > 1024 ** 3)
        throw new Error("单个在线附件超过 1 GiB 预算");
      const checkpoint = this.checkpoint;
      const chunks = async function* () {
        for await (const chunk of response.body) {
          checkpoint();
          if ((size += chunk.length) > 1024 ** 3) throw new Error("单个在线附件超过 1 GiB 预算");
          yield chunk;
        }
      };
      await pipeline(Readable.from(chunks()), createWriteStream(path, { flags: "wx" }));
      this.checkpoint();
      return size;
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    } finally {
      response.cancel();
    }
  }
}

/** 消息以稳定代码开头，跨 worker / IPC 后界面据此给出恢复动作 */
export class OnlineApiError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401
        ? "ONLINE_AUTH: 访问令牌无效或已过期，请重新连接"
        : status === 403
          ? "ONLINE_FORBIDDEN: 没有读取权限，请检查令牌范围与来源授权"
          : status === 404
            ? "ONLINE_NOT_FOUND: 找不到来源，或尚未向此连接授予读取权限"
            : status === 429
              ? "ONLINE_RATE_LIMIT: 在线来源持续限流，请稍后重试"
              : `ONLINE_HTTP: 在线来源请求失败（HTTP ${status}）`
    );
  }
}

export const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("在线来源对象结构无效");
  return value as Record<string, unknown>;
};
export const string = (value: unknown, limit = 65536): string => {
  if (typeof value !== "string" || value.length > limit)
    throw new Error("在线来源文字字段无效或超过预算");
  return value;
};
export const array = (value: unknown, limit = 10000): unknown[] => {
  if (!Array.isArray(value) || value.length > limit) throw new Error("在线来源列表无效或超过预算");
  return value;
};
