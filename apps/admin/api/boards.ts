import type { AnalyticsQuery, BreakdownDimension } from "@tau/analytics/contracts";
import type { AppFeedbackStaffReplyInput, AppFeedbackUpdate } from "@tau/plugin-portal/contracts";
import {
  isShareAdminError,
  type AdminActor,
  type AdminReportFilter,
  type AdminShareFilter,
  type ReportReason,
  type ShareErrorCode,
} from "@tau/share-cloudflare/contracts";
import {
  HttpError,
  errorResponse,
  fail,
  json,
  readJson,
  requireId,
  requireReason,
  type Env,
} from "./platform";

type ServiceResult<T> =
  | { data: T; meta?: unknown }
  | { error: { status: number; code: string; message: string } };

/** 埋点与反馈服务返回结构化结果，原样转成 HTTP 响应。 */
function fromResult<T>(result: ServiceResult<T>): Response {
  if ("error" in result)
    return errorResponse(result.error.status, result.error.code, result.error.message);
  return json(result.data, { meta: result.meta });
}

/** 分享服务错误码 → 后台 HTTP 状态；码原样透传给前端，未登记的码按上游错误处理。 */
const SHARE_ERROR_STATUS: Partial<Record<ShareErrorCode, number>> = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  SHARE_CANCELLED: 409,
  SHARE_DISABLED: 409,
  SPACE_BANNED: 409,
  REVISION_CONFLICT: 409,
  RATE_LIMITED: 429,
  SERVICE_UNAVAILABLE: 503,
};

/** 服务绑定调用失败：分享服务抛出带 code 的结构化错误，按 code 映射状态；其余按上游错误返回。 */
async function call<T>(service: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isShareAdminError(error)) {
      const status = SHARE_ERROR_STATUS[error.code];
      if (status) throw new HttpError(status, error.code, error.message);
    }
    console.error({ event: "admin_upstream_failed", service });
    return fail(
      502,
      "UPSTREAM_ERROR",
      error instanceof Error && error.message ? error.message : `${service}暂时不可用，请稍后重试`
    );
  }
}

const param = (url: URL, name: string) => url.searchParams.get(name) ?? undefined;

async function analyticsRoute(request: Request, env: Env, actor: AdminActor, rest: string) {
  if (request.method !== "GET") return fail(405, "INVALID_INPUT", "请求方法不支持");
  const url = new URL(request.url);
  const query: AnalyticsQuery = {
    from: param(url, "from"),
    to: param(url, "to"),
    environment: param(url, "environment"),
  };
  const service = "统计服务";
  if (rest === "/overview")
    return fromResult(await call(service, () => env.ANALYTICS.overview(actor, query)));
  if (rest === "/timeseries")
    return fromResult(await call(service, () => env.ANALYTICS.timeseries(actor, query)));
  if (rest === "/breakdown") {
    const dimension = (param(url, "dimension") ?? "versions") as BreakdownDimension;
    return fromResult(
      await call(service, () => env.ANALYTICS.breakdown(actor, { ...query, dimension }))
    );
  }
  return null;
}

async function feedbackRoute(request: Request, env: Env, actor: AdminActor, rest: string) {
  const url = new URL(request.url);
  const service = "反馈服务";
  if (rest === "" && request.method === "GET") {
    const input = {
      status: (param(url, "status") ?? "new") as never,
      kind: (param(url, "kind") ?? "all") as never,
      visitorId: param(url, "visitorId") ?? "",
      cursor: param(url, "cursor") ?? null,
    };
    return fromResult(await call(service, () => env.FEEDBACK.listFeedback(actor, input)));
  }
  const attachment = /^\/([^/]+)\/attachments\/([^/]+)$/.exec(rest);
  if (attachment && request.method === "GET") {
    const feedbackId = requireId(attachment[1], "反馈 ID");
    const attachmentId = requireId(attachment[2], "附件 ID");
    const result = await call(service, () =>
      env.FEEDBACK.getAttachment(actor, feedbackId, attachmentId)
    );
    if ("error" in result) return fromResult(result);
    const file = result.data;
    return new Response(file.body, {
      headers: {
        "Content-Type": file.mime,
        "Content-Length": String(file.size),
        // 附件来自匿名用户：沙箱化，图片之外一律按下载处理
        "Content-Security-Policy": "sandbox",
        "Content-Disposition": `${file.inline ? "inline" : "attachment"}; filename="${file.filename.replace(/[^\w.-]/g, "_")}"`,
      },
    });
  }
  const reply = /^\/([^/]+)\/replies$/.exec(rest);
  if (reply && request.method === "POST") {
    const id = requireId(reply[1], "反馈 ID");
    const input = (await readJson(request)) as unknown as AppFeedbackStaffReplyInput;
    return fromResult(await call(service, () => env.FEEDBACK.replyFeedback(actor, id, input)));
  }
  const item = /^\/([^/]+)$/.exec(rest);
  if (item && request.method === "GET") {
    const id = requireId(item[1], "反馈 ID");
    return fromResult(await call(service, () => env.FEEDBACK.getFeedback(actor, id)));
  }
  if (item && request.method === "PATCH") {
    const id = requireId(item[1], "反馈 ID");
    const input = (await readJson(request)) as unknown as AppFeedbackUpdate;
    return fromResult(await call(service, () => env.FEEDBACK.updateFeedback(actor, id, input)));
  }
  return null;
}

const SHARE_STATES = ["public", "disabled", "cancelled"] as const;
const REPORT_STATES = ["open", "resolved", "dismissed"] as const;
const REPORT_REASONS = ["copyright", "illegal", "spam", "other"] as const;

function shareFilter(url: URL): AdminShareFilter {
  const state = param(url, "state");
  const updatedAfter = Number(param(url, "updatedAfter"));
  const query = param(url, "query")?.trim().slice(0, 500);
  const spaceId = param(url, "spaceId");
  if (state && !SHARE_STATES.includes(state as never)) fail(400, "INVALID_INPUT", "分享状态无效");
  return {
    ...(query ? { query } : {}),
    ...(state ? { state: state as AdminShareFilter["state"] } : {}),
    ...(param(url, "reported") === "true" ? { reported: true } : {}),
    ...(Number.isSafeInteger(updatedAfter) && updatedAfter > 0 ? { updatedAfter } : {}),
    ...(spaceId ? { spaceId: requireId(spaceId, "空间 ID") } : {}),
    ...(param(url, "cursor") ? { cursor: param(url, "cursor") } : {}),
  };
}

async function shareRoute(request: Request, env: Env, actor: AdminActor, rest: string) {
  const url = new URL(request.url);
  const service = "分享服务";
  const share = env.SHARE;
  const get = request.method === "GET";
  const post = request.method === "POST";
  if (rest === "/shares" && get)
    return json(await call(service, () => share.listShares(actor, shareFilter(url))));
  let match = /^\/shares\/([^/]+)$/.exec(rest);
  if (match && get) {
    const shareId = requireId(match[1], "分享 ID");
    const detail = await call(service, () => share.getShare(actor, shareId));
    return detail ? json(detail) : fail(404, "NOT_FOUND", "分享不存在");
  }
  match = /^\/shares\/([^/]+)\/(disable|restore)$/.exec(rest);
  if (match && post) {
    const shareId = requireId(match[1], "分享 ID");
    const input = await readJson(request);
    const reason = requireReason(input.reason);
    if (match[2] === "restore")
      return json(await call(service, () => share.restoreShare(actor, { shareId, reason })));
    const note =
      typeof input.note === "string" && input.note.trim() ? input.note.trim() : undefined;
    if (note && note.length > 2000) fail(400, "INVALID_INPUT", "内部备注过长");
    return json(
      await call(service, () =>
        share.disableShare(actor, {
          shareId,
          reason,
          ...(note ? { note } : {}),
          keepReviewMaterial: input.keepReviewMaterial === true,
        })
      )
    );
  }
  if (rest === "/reports" && get) {
    const state = param(url, "state") ?? "open";
    if (!REPORT_STATES.includes(state as never)) fail(400, "INVALID_INPUT", "举报状态无效");
    const reason = param(url, "reason");
    if (reason && !REPORT_REASONS.includes(reason as never))
      fail(400, "INVALID_INPUT", "举报类型无效");
    const cursor = param(url, "cursor");
    const filter: AdminReportFilter = {
      state: state as AdminReportFilter["state"],
      ...(reason ? { reason: reason as ReportReason } : {}),
      ...(cursor ? { cursor } : {}),
    };
    return json(await call(service, () => share.listReports(actor, filter)));
  }
  match = /^\/reports\/([^/]+)\/dismiss$/.exec(rest);
  if (match && post) {
    const shareId = requireId(match[1], "分享 ID");
    const reason = requireReason((await readJson(request)).reason);
    await call(service, () => share.dismissReports(actor, { shareId, reason }));
    return json({ dismissed: true });
  }
  match = /^\/spaces\/([^/]+)$/.exec(rest);
  if (match && get) {
    const spaceId = requireId(match[1], "空间 ID");
    const detail = await call(service, () => share.getSpace(actor, spaceId));
    return detail ? json(detail) : fail(404, "NOT_FOUND", "空间不存在");
  }
  match = /^\/spaces\/([^/]+)\/(ban|unban)$/.exec(rest);
  if (match && post) {
    const spaceId = requireId(match[1], "空间 ID");
    const input = await readJson(request);
    const reason = requireReason(input.reason);
    if (match[2] === "unban")
      return json(await call(service, () => share.unbanSpace(actor, { spaceId, reason })));
    return json(
      await call(service, () =>
        share.banSpace(actor, {
          spaceId,
          reason,
          disableShares: input.disableShares === true,
          restrictDevices: input.restrictDevices === true,
        })
      )
    );
  }
  if (rest === "/audit" && get) {
    const target = param(url, "target");
    const cursor = param(url, "cursor");
    return json(
      await call(service, () =>
        share.listAudit(actor, {
          ...(target ? { target: requireId(target, "处置对象") } : {}),
          ...(cursor ? { cursor } : {}),
        })
      )
    );
  }
  if (rest === "/limits" && get) return json(await call(service, () => share.getLimits(actor)));
  if (rest === "/limits/uploads" && post) {
    const input = await readJson(request);
    if (typeof input.paused !== "boolean") fail(400, "INVALID_INPUT", "缺少暂停状态");
    const reason = requireReason(input.reason);
    return json(
      await call(service, () =>
        share.setUploadsPaused(actor, { paused: input.paused as boolean, reason })
      )
    );
  }
  return null;
}

const BOARDS = [
  ["/v1/share", shareRoute],
  ["/v1/analytics", analyticsRoute],
  ["/v1/feedback", feedbackRoute],
] as const;

export function boardFor(path: string) {
  for (const [prefix, route] of BOARDS)
    if (path === prefix || path.startsWith(prefix + "/"))
      return (request: Request, env: Env, actor: AdminActor) =>
        route(request, env, actor, path.slice(prefix.length));
  return null;
}
