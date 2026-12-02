import { authRoute, cleanupAuth, requireAdmin } from "./auth";
import { boardFor } from "./boards";
import { errorResponse, HttpError, type Env } from "./platform";

export async function handle(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/v1/")) return env.ASSETS.fetch(request);
  let response: Response;
  try {
    const board = boardFor(path);
    if (board) {
      const session = await requireAdmin(request, env);
      // actor 只取自服务端会话，不接受请求里自报的身份
      response =
        (await board(request, env, { githubId: session.github_id, login: session.login })) ??
        errorResponse(404, "NOT_FOUND", "接口不存在");
    } else
      response =
        (await authRoute(request, env, path)) ?? errorResponse(404, "NOT_FOUND", "接口不存在");
  } catch (error) {
    if (!(error instanceof HttpError)) console.error({ event: "admin_request_failed" });
    response =
      error instanceof HttpError
        ? errorResponse(error.status, error.code, error.message)
        : errorResponse(500, "SERVICE_UNAVAILABLE", "管理后台处理失败，请重试");
  }
  response = new Response(response.body, response);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  if (!response.headers.has("Content-Security-Policy"))
    response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  return response;
}

export default {
  fetch: handle,
  scheduled: (_event: unknown, env: Env) => cleanupAuth(env),
};
