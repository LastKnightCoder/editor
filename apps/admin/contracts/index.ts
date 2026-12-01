/**
 * 统一管理后台（admin.taunote.app）浏览器与 Worker 之间的协议。
 * 响应统一为 `{ data: T, meta? }` 或 `{ error: { code, message } }`；
 * 非 GET 请求需要同源 Origin 与 `X-CSRF-Token`（取自 GET /v1/session）。
 * 各板块的数据结构以对应服务的契约为准：分享 `@tau/share-cloudflare/contracts`、
 * 埋点 `@tau/analytics/contracts`、反馈 `@tau/plugin-portal/contracts`。
 */

export const ADMIN_SESSION_HOURS = 8;

export interface AdminUser {
  githubId: string;
  login: string;
  avatarUrl: string;
}

/** GET /v1/session：未登录或已移出白名单时 user 为 null。 */
export interface AdminSession {
  user: AdminUser | null;
  csrfToken: string | null;
}

export type AdminErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "UPSTREAM_ERROR"
  | "SERVICE_UNAVAILABLE";

/** 各服务返回的错误码原样透传，所以 code 不限于 AdminErrorCode。 */
export interface AdminErrorBody {
  error: { code: AdminErrorCode | (string & Record<never, never>); message: string };
}

/** 登录失败回到 /login 时的 error 参数。 */
export type LoginError = "oauth_failed" | "forbidden";
