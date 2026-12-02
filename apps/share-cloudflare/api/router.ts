import { authenticate, registerDevice, requireSpace } from "./auth";
import { commitPublish, operationStatus, stopPublish } from "./commit";
import { preparePublish } from "./prepare";
import { publicRoute } from "./public";
import { maintenance } from "./reclaim";
import { cancelShare, listShares } from "./shares";
import {
  claimSpace,
  createPairing,
  decidePairing,
  listDevices,
  lookupSpace,
  mergeSpaces,
  pairingStatus,
  pendingPairings,
  revokeDevice,
  spaceInfo,
} from "./spaces";
import { uploadObject } from "./uploads";
import { HttpError, errorResponse, fail, json, type BackgroundTasks, type Env } from "./platform";

/** 阅读页 HTML 的 CSP：插件经 new Function 求值，需 'unsafe-eval'；可连接公共 CDN 取字体/WASM。 */
export const READER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src * data: blob:",
  "media-src * data: blob:",
  "font-src 'self' data: https://cdn.jsdelivr.net https://unpkg.com",
  "connect-src 'self' https://cdn.jsdelivr.net https://unpkg.com",
  "worker-src blob: 'self'",
  "frame-src blob: 'self' https:",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

async function privateRoute(
  request: Request,
  env: Env,
  segments: string[],
  tasks?: BackgroundTasks
): Promise<Response | null> {
  const method = request.method;
  const [head, id, sub, subId, action] = segments;
  if (head === "devices" && segments.length === 1 && method === "POST")
    return registerDevice(request, env);
  const device = await authenticate(request, env);
  if (head === "spaces") {
    if (id === "claim" && segments.length === 2 && method === "POST")
      return claimSpace(request, env, device);
    if (id === "merge" && segments.length === 2 && method === "POST")
      return mergeSpaces(request, env, device);
    if (id === "lookup" && segments.length === 2 && method === "GET")
      return lookupSpace(request, env, device);
    if (!id) return null;
    if (segments.length === 2 && method === "GET") {
      const space = await requireSpace(env, id, device);
      return json(await spaceInfo(env, space.id));
    }
    if (sub === "shares" && segments.length === 3 && method === "GET")
      return listShares(env, device, id, new URL(request.url).searchParams.get("cursor"));
    if (
      sub === "shares" &&
      subId &&
      action === "cancel" &&
      segments.length === 5 &&
      method === "POST"
    )
      return cancelShare(request, env, device, id, subId, tasks);
    if (sub === "publishes" && segments.length === 3 && method === "POST")
      return preparePublish(request, env, device, id);
    if (sub === "pairings" && segments.length === 3 && method === "GET")
      return pendingPairings(env, device, id);
    if (
      sub === "pairings" &&
      subId &&
      (action === "approve" || action === "reject") &&
      segments.length === 5 &&
      method === "POST"
    )
      return decidePairing(request, env, device, id, subId, action);
    if (sub === "devices" && segments.length === 3 && method === "GET")
      return listDevices(env, device, id);
    if (sub === "devices" && subId && segments.length === 4 && method === "DELETE")
      return revokeDevice(env, device, id, subId);
    return null;
  }
  if (head === "pairings") {
    if (segments.length === 1 && method === "POST") return createPairing(request, env, device);
    if (id && segments.length === 2 && method === "GET") return pairingStatus(env, device, id);
    return null;
  }
  if (head === "publishes" && id) {
    if (sub === "objects" && subId && segments.length === 4 && method === "PUT")
      return uploadObject(request, env, device, id, subId);
    if (sub === "commit" && segments.length === 3 && method === "POST")
      return commitPublish(env, device, id);
    if (segments.length === 2 && method === "DELETE") return stopPublish(env, device, id);
    return null;
  }
  if (head === "operations" && id && segments.length === 2 && method === "GET")
    return operationStatus(env, device, id);
  return null;
}

async function api(
  request: Request,
  env: Env,
  path: string,
  tasks?: BackgroundTasks
): Promise<Response> {
  try {
    if (path === "/api/health") return json({ ok: true });
    if (!path.startsWith("/api/v1/")) fail(404, "NOT_FOUND", "接口不存在");
    const segments = path
      .slice("/api/v1/".length)
      .split("/")
      .filter(Boolean)
      .map(decodeURIComponent);
    const open = await publicRoute(request, env, segments);
    if (open) return open;
    // 管理接口只服务桌面主进程（无 Origin）；浏览器跨源请求一律拒绝。
    const origin = request.headers.get("Origin");
    if (segments[0] !== "public" && origin && origin !== env.PUBLIC_ORIGIN)
      fail(403, "FORBIDDEN", "不允许的请求来源");
    return (
      (await privateRoute(request, env, segments, tasks)) ?? fail(404, "NOT_FOUND", "接口不存在")
    );
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    console.error({
      event: "share_api_error",
      path,
      message: error instanceof Error ? error.message : String(error),
    });
    return errorResponse(new HttpError(500, "SERVICE_UNAVAILABLE", "服务处理失败，请重试"));
  }
}

function secure(response: Response, html: boolean): Response {
  const result = new Response(response.body, response);
  result.headers.delete("Set-Cookie");
  result.headers.set("X-Content-Type-Options", "nosniff");
  result.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (html) result.headers.set("Content-Security-Policy", READER_CSP);
  return result;
}

export async function handle(
  request: Request,
  env: Env,
  tasks?: BackgroundTasks
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === "/api" || path.startsWith("/api/")) {
    const response = await api(request, env, path, tasks);
    if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
    return secure(response, false);
  }
  // 其余路径交给阅读页静态资源；/:shareId 由 SPA 回退到 index.html。
  const asset = await env.ASSETS.fetch(request);
  return secure(asset, (asset.headers.get("Content-Type") ?? "").includes("text/html"));
}

export const scheduled = (env: Env) => maintenance(env);
