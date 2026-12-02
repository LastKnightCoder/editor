import { ADMIN_SESSION_HOURS, type AdminSession, type LoginError } from "../contracts";
import { cookie, fail, json, randomToken, setCookie, sha256, type Env } from "./platform";

const SESSION_COOKIE = "tau_admin_session";
const STATE_COOKIE = "tau_admin_oauth";
const SESSION_SECONDS = ADMIN_SESSION_HOURS * 3600;
const STATE_SECONDS = 600;

export interface SessionRow {
  token_hash: string;
  github_id: string;
  login: string;
  avatar_url: string;
  csrf_token: string;
}

export const isAdmin = (env: Env, githubId: string) =>
  (env.ADMIN_GITHUB_IDS ?? "")
    .split(",")
    .map(value => value.trim())
    .filter(value => /^\d+$/.test(value))
    .includes(githubId);

/** 会话有效且账号仍在白名单内才返回；移出白名单的会话当场删除。 */
async function currentSession(request: Request, env: Env): Promise<SessionRow | null> {
  const token = cookie(request, SESSION_COOKIE);
  if (!token || token.length > 128) return null;
  const session = await env.DB.prepare(
    "SELECT token_hash,github_id,login,avatar_url,csrf_token FROM sessions WHERE token_hash=? AND expires_at>?"
  )
    .bind(await sha256(token), Date.now())
    .first<SessionRow>();
  if (!session) return null;
  if (!isAdmin(env, session.github_id)) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(session.token_hash).run();
    return null;
  }
  return session;
}

function sameValue(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

/** 板块接口入口：每个请求重新核对会话与白名单；非 GET 另校验 Origin 与 CSRF。 */
export async function requireAdmin(request: Request, env: Env): Promise<SessionRow> {
  const session = await currentSession(request, env);
  if (!session) fail(401, "UNAUTHENTICATED", "请先使用 GitHub 登录管理后台");
  if (!["GET", "HEAD"].includes(request.method)) {
    const csrf = request.headers.get("X-CSRF-Token") ?? "";
    if (request.headers.get("Origin") !== env.ADMIN_ORIGIN || !sameValue(csrf, session.csrf_token))
      fail(403, "FORBIDDEN", "请求来源或会话校验失败，请刷新后重试");
  }
  return session;
}

function challengeOf(verifier: string): Promise<string> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)).then(digest =>
    btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
  );
}

const callbackUrl = (env: Env) => env.ADMIN_ORIGIN + "/v1/auth/github/callback";

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return new Response(null, { status: 302, headers });
}

async function githubUser(env: Env, code: string, verifier: string) {
  const exchange = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callbackUrl(env),
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const token = ((await exchange.json()) as { access_token?: string }).access_token;
  if (!exchange.ok || !token) throw new Error("token exchange failed");
  // 令牌只用于读取一次 id 与 login，不落库
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "tau-admin",
    },
    signal: AbortSignal.timeout(15000),
  });
  const user = (await response.json()) as { id?: number; login?: string; avatar_url?: string };
  if (!response.ok || !Number.isSafeInteger(user.id) || typeof user.login !== "string")
    throw new Error("user lookup failed");
  return { githubId: String(user.id), login: user.login, avatarUrl: user.avatar_url ?? "" };
}

export async function authRoute(
  request: Request,
  env: Env,
  path: string
): Promise<Response | null> {
  if (path === "/v1/session" && request.method === "GET") {
    const session = await currentSession(request, env);
    return json({
      user: session
        ? { githubId: session.github_id, login: session.login, avatarUrl: session.avatar_url }
        : null,
      csrfToken: session?.csrf_token ?? null,
    } satisfies AdminSession);
  }
  if (path === "/v1/logout" && request.method === "POST") {
    const session = await requireAdmin(request, env);
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(session.token_hash).run();
    const response = json({ loggedOut: true });
    response.headers.set("Set-Cookie", setCookie(request, SESSION_COOKIE, "", 0));
    return response;
  }
  if (path === "/v1/auth/github" && request.method === "GET") {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET)
      fail(503, "SERVICE_UNAVAILABLE", "GitHub 登录尚未配置");
    const state = randomToken();
    const verifier = randomToken();
    await env.DB.prepare("INSERT INTO oauth_states(state_hash,verifier,expires_at) VALUES (?,?,?)")
      .bind(await sha256(state), verifier, Date.now() + STATE_SECONDS * 1000)
      .run();
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: callbackUrl(env),
      state,
      scope: "read:user",
      code_challenge: await challengeOf(verifier),
      code_challenge_method: "S256",
      allow_signup: "false",
    }).toString();
    // 回调是从 github.com 发起的跨站导航，state cookie 需 Lax 才会随回调带上
    return redirect(url.href, [setCookie(request, STATE_COOKIE, state, STATE_SECONDS, "Lax")]);
  }
  if (path === "/v1/auth/github/callback" && request.method === "GET") {
    const clearState = setCookie(request, STATE_COOKIE, "", 0, "Lax");
    const failed = (error: LoginError) =>
      redirect(`${env.ADMIN_ORIGIN}/login?error=${error}`, [clearState]);
    let user: Awaited<ReturnType<typeof githubUser>>;
    try {
      const params = new URL(request.url).searchParams;
      const state = params.get("state");
      const code = params.get("code");
      if (!state || !code || cookie(request, STATE_COOKIE) !== state) throw new Error();
      const stored = await env.DB.prepare(
        "DELETE FROM oauth_states WHERE state_hash=? AND expires_at>? RETURNING verifier"
      )
        .bind(await sha256(state), Date.now())
        .first<{ verifier: string }>();
      if (!stored) throw new Error();
      user = await githubUser(env, code, stored.verifier);
    } catch {
      return failed("oauth_failed");
    }
    if (!isAdmin(env, user.githubId)) return failed("forbidden");
    const token = randomToken();
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(
        await sha256(cookie(request, SESSION_COOKIE) ?? "")
      ),
      env.DB.prepare(
        "INSERT INTO sessions(token_hash,github_id,login,avatar_url,csrf_token,created_at,expires_at) VALUES (?,?,?,?,?,?,?)"
      ).bind(
        await sha256(token),
        user.githubId,
        user.login,
        user.avatarUrl,
        randomToken(),
        now,
        now + SESSION_SECONDS * 1000
      ),
    ]);
    return redirect(env.ADMIN_ORIGIN + "/", [
      setCookie(request, SESSION_COOKIE, token, SESSION_SECONDS),
      clearState,
    ]);
  }
  return null;
}

/** 定时清理过期会话与未完成的登录。 */
export async function cleanupAuth(env: Env): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at<=?").bind(now),
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at<=?").bind(now),
  ]);
}
