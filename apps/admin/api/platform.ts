import type { D1Database } from "@cloudflare/workers-types";
import type { AnalyticsAdminApi } from "@tau/analytics/contracts";
import type { FeedbackAdminApi } from "@tau/plugin-portal/contracts";
import type { ShareAdminApi } from "@tau/share-cloudflare/contracts";
import type { AdminErrorBody, AdminErrorCode } from "../contracts";

export interface Env {
  DB: D1Database;
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** 服务绑定（entrypoint AdminApi）：tau-share、tau-analytics、tau-plugin-portal-api */
  SHARE: ShareAdminApi;
  ANALYTICS: AnalyticsAdminApi;
  FEEDBACK: FeedbackAdminApi;
  /** 后台自身的源，写请求的 Origin 必须与之相同，也用于拼 OAuth 回调地址 */
  ADMIN_ORIGIN: string;
  /** GitHub 数字 id，逗号分隔 */
  ADMIN_GITHUB_IDS: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    /** 后台自有错误码，或按原码透传的服务错误码 */
    readonly code: AdminErrorBody["error"]["code"],
    message: string
  ) {
    super(message);
  }
}
export function fail(status: number, code: AdminErrorCode, message: string): never {
  throw new HttpError(status, code, message);
}
export function json(data: unknown, init: { status?: number; meta?: unknown } = {}): Response {
  return Response.json(
    { data, ...(init.meta === undefined ? {} : { meta: init.meta }) },
    { status: init.status ?? 200 }
  );
}
export function errorResponse(
  status: number,
  code: AdminErrorBody["error"]["code"],
  message: string
): Response {
  return Response.json({ error: { code, message } } satisfies AdminErrorBody, { status });
}

export async function readJson(request: Request, limit = 65536): Promise<Record<string, unknown>> {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))
    fail(415, "INVALID_INPUT", "请使用 application/json");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > limit)
    fail(413, "INVALID_INPUT", "请求超过大小限制");
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    return fail(400, "INVALID_INPUT", "请求必须是 JSON 对象");
  }
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
export const randomToken = () =>
  crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");

export function cookie(request: Request, name: string): string | null {
  return (
    request.headers
      .get("Cookie")
      ?.split(";")
      .map(item => item.trim())
      .find(item => item.startsWith(name + "="))
      ?.slice(name.length + 1) ?? null
  );
}
/** 本地 wrangler dev 为 http，按请求协议决定是否加 Secure。 */
export function setCookie(
  request: Request,
  name: string,
  value: string,
  seconds: number,
  sameSite: "Strict" | "Lax" = "Strict"
): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${name}=${value}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${seconds}${secure}`;
}

export const ID = /^[\w-]{1,80}$/;
export function requireId(value: string | undefined, label: string): string {
  const decoded = value ? decodeURIComponent(value) : "";
  if (!ID.test(decoded)) fail(400, "INVALID_INPUT", `${label}无效`);
  return decoded;
}
export function requireReason(value: unknown, max = 500): string {
  const reason = typeof value === "string" ? value.trim() : "";
  if (!reason || reason.length > max) fail(400, "INVALID_INPUT", `请填写不超过${max}字的原因`);
  return reason;
}
