import { cleanup } from "./cleanup";
import { download } from "./downloads";
import { reportVersion } from "./versions";
import { fail, HttpError, json, type Env } from "./platform";

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  const allowed = origin === url.origin || env.ALLOWED_ORIGINS.split(",").includes(origin ?? "");
  let response: Response;
  try {
    if (origin && !allowed) fail(403, "ORIGIN", "不允许的请求来源");
    if (request.method === "OPTIONS") {
      response = new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Methods": "GET,HEAD,POST,OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type,Authorization",
          "Access-Control-Max-Age": "600",
        },
      });
    } else if (url.pathname === "/health" && request.method === "GET") {
      await env.DB.prepare("SELECT 1 FROM installation_versions LIMIT 1").first();
      response = json({ ok: true, schema_version: 1 });
    } else if (url.pathname === "/v1/events/batch")
      response = fail(410, "COLLECTION_RETIRED", "行为采集已停用，请升级客户端");
    else if (url.pathname === "/v1/versions" && request.method === "POST")
      response = await reportVersion(request, env);
    else if (url.pathname.startsWith("/v1/downloads/") && ["GET", "HEAD"].includes(request.method))
      response = await download(
        request,
        env,
        decodeURIComponent(url.pathname.slice("/v1/downloads/".length))
      );
    else response = fail(404, "NOT_FOUND", "接口不存在");
  } catch (error) {
    const issue =
      error instanceof HttpError
        ? error
        : new HttpError(503, "SERVICE_UNAVAILABLE", "统计服务暂时不可用，请稍后重试");
    if (!(error instanceof HttpError)) console.error("analytics_request_failed");
    response = Response.json(
      { error: { code: issue.code, message: issue.message } },
      { status: issue.status }
    );
    if (issue.status === 429) response.headers.set("Retry-After", "60");
  }
  response = new Response(response.body, response);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Vary", "Origin");
  response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (origin && allowed) response.headers.set("Access-Control-Allow-Origin", origin);
  return response;
}
export default { fetch: handle, scheduled: (_event: unknown, env: Env) => cleanup(env) };
