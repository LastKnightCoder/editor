import type { D1Database, D1PreparedStatement, R2Bucket } from "@cloudflare/workers-types";
import { createHash, randomBytes } from "node:crypto";
import type { ShareErrorBody, ShareErrorCode } from "../contracts";

interface RateLimiter {
  limit(input: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  OBJECTS: R2Bucket;
  /** 插件中心 D1（只读使用）。 */
  CENTER_DB: D1Database;
  /** 插件中心正式发行包（只读使用）。 */
  CENTER_RELEASES: R2Bucket;
  ASSETS: { fetch(request: Request): Promise<Response> };
  PUBLIC_ORIGIN: string;
  /** 全站对象存储上限（字节），缺省 5 GB。 */
  TOTAL_STORAGE_CAP_BYTES?: string;
  DEVICE_LIMITER?: RateLimiter;
  REPORT_LIMITER?: RateLimiter;
  PAIRING_LIMITER?: RateLimiter;
  /** 公开读取（正文、资源、插件文件）按 IP 限流。 */
  READ_LIMITER?: RateLimiter;
}

export interface BackgroundTasks {
  waitUntil(promise: Promise<unknown>): void;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ShareErrorCode,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
  }
}

export function fail(
  status: number,
  code: ShareErrorCode,
  message: string,
  details?: unknown
): never {
  throw new HttpError(status, code, message, details);
}

export function json<T>(data: T, status = 200): Response {
  return Response.json({ data }, { status });
}

export function errorResponse(error: HttpError): Response {
  return Response.json(
    {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    } satisfies ShareErrorBody,
    { status: error.status }
  );
}

/** 按实际读到的字节数限制请求体；超过 limit 立即中止，不相信 Content-Length。 */
export async function readLimited(request: Request, limit: number): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      fail(413, "LIMIT_EXCEEDED", "请求超过大小限制");
    }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export async function body(request: Request, limit = 512_000): Promise<Record<string, unknown>> {
  const bytes = await readLimited(request, limit);
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    return fail(400, "INVALID_INPUT", "请求必须是 JSON 对象");
  }
}

export const sha256Hex = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

export const newId = () => crypto.randomUUID();
/** 公开链接里的分享 ID：16 位 base64url，不可枚举。 */
export const newShareId = () => randomBytes(12).toString("base64url");
export const newSecret = () => randomBytes(32).toString("base64url");

export const SHA256 = /^[a-f0-9]{64}$/;

export function text(value: unknown, field: string, max: number, min = 1): string {
  if (typeof value !== "string" || value.length < min || value.length > max)
    fail(400, "INVALID_INPUT", `${field} 无效`);
  return value;
}

export function digest(value: unknown, field: string): string {
  if (typeof value !== "string" || !SHA256.test(value))
    fail(400, "INVALID_INPUT", `${field} 必须是 SHA-256`);
  return value;
}

export function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    fail(400, "INVALID_INPUT", `${field} 无效`);
  return value;
}

export const OPERATION_ID = /^[A-Za-z0-9_-]{8,100}$/;

/** batch 内的原子断言：条件不成立时子查询为 NULL，触发 NOT NULL 约束回滚整个批次。 */
export class Guards {
  readonly ids: string[] = [];
  constructor(private readonly db: D1Database) {}
  check(condition: string, ...args: unknown[]): D1PreparedStatement {
    const id = newId();
    this.ids.push(id);
    return this.db
      .prepare(`INSERT INTO batch_guards(id,ok) SELECT ?, (SELECT 1 WHERE ${condition})`)
      .bind(id, ...args);
  }
  cleanup(): D1PreparedStatement {
    return this.db
      .prepare("DELETE FROM batch_guards WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(this.ids));
  }
}

export const isGuardFailure = (error: unknown) =>
  error instanceof Error && /batch_guards\.ok/.test(error.message);

/** 执行带断言的批次；断言失败时调用 explain 给出具体原因（它应抛出 HttpError）。 */
export async function guardedBatch(
  db: D1Database,
  guards: Guards,
  statements: D1PreparedStatement[],
  explain: () => Promise<never>
) {
  try {
    return await db.batch([...statements, guards.cleanup()]);
  } catch (error) {
    if (isGuardFailure(error)) return explain();
    throw error;
  }
}

export function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}

export async function enforceLimit(
  request: Request,
  limiter: RateLimiter | undefined,
  scope: string
) {
  if (limiter && !(await limiter.limit({ key: `${scope}:${clientIp(request)}` })).success)
    fail(429, "RATE_LIMITED", "请求过于频繁，请稍后重试");
}

/** D1 计数窗口：同一 key 在窗口内达到上限即拒绝，原子条件 UPSERT。 */
export async function consumeCounter(
  db: D1Database,
  key: string,
  windowStart: number,
  limit: number
) {
  const result = await db
    .prepare(
      "INSERT INTO rate_counters(key,window_start,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET count=count+1 WHERE count<?"
    )
    .bind(key, windowStart, limit)
    .run();
  return result.meta.changes > 0;
}

export function statusCache(): Cache | null {
  const storage = (globalThis as { caches?: { default?: Cache } }).caches;
  return storage?.default ?? null;
}
