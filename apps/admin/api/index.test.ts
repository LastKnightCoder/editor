import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handle } from "./index";
import { testEnvironment } from "./testing";

const ORIGIN = "https://admin.taunote.app";
let fixture: ReturnType<typeof testEnvironment>;
beforeEach(() => {
  fixture = testEnvironment();
});
afterEach(() => {
  fixture.sqlite.close();
  vi.unstubAllGlobals();
});

const request = (path: string, init: RequestInit = {}) =>
  handle(new Request(ORIGIN + path, init), fixture.env);
const cookieValue = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .find(item => item.startsWith(name + "="))
    ?.split(";")[0]
    .slice(name.length + 1) ?? "";
const sessionCount = () =>
  Number(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n);

/** 走完整 OAuth 回调；GitHub 是传输边界，只替换 fetch。 */
async function signIn(githubId: number, login = "lastknightcoder") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) =>
      String(input).includes("access_token")
        ? Response.json({ access_token: "gho_test" })
        : Response.json({ id: githubId, login, avatar_url: "" })
    )
  );
  const start = await request("/v1/auth/github");
  const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
  const callback = await request(`/v1/auth/github/callback?code=c&state=${state}`, {
    headers: { Cookie: `tau_admin_oauth=${cookieValue(start, "tau_admin_oauth")}` },
  });
  const token = cookieValue(callback, "tau_admin_session");
  const session = token
    ? await (
        await request("/v1/session", { headers: { Cookie: `tau_admin_session=${token}` } })
      ).json()
    : null;
  return { callback, token, csrf: session?.data.csrfToken as string | undefined };
}

it("白名单外的 GitHub 账号回调后不建会话，白名单内的会话只存哈希", async () => {
  const outsider = await signIn(2002, "someone");
  expect(outsider.callback.headers.get("Location")).toBe(`${ORIGIN}/login?error=forbidden`);
  expect(outsider.token).toBe("");
  expect(sessionCount()).toBe(0);

  const admin = await signIn(1001);
  expect(admin.callback.headers.get("Location")).toBe(`${ORIGIN}/`);
  expect(admin.token).not.toBe("");
  expect(sessionCount()).toBe(1);
  const stored = fixture.sqlite.prepare("SELECT * FROM sessions").get();
  expect(Object.values(stored ?? {})).not.toContain(admin.token);
  expect(Object.values(stored ?? {})).not.toContain("gho_test");
});

it("移出白名单后已有会话立即被拒，会话接口也不再返回用户", async () => {
  const { token } = await signIn(1001);
  const headers = { Cookie: `tau_admin_session=${token}` };
  expect((await request("/v1/analytics/overview", { headers })).status).toBe(200);
  fixture.env.ADMIN_GITHUB_IDS = "3003";
  expect((await request("/v1/analytics/overview", { headers })).status).toBe(401);
  expect((await (await request("/v1/session", { headers })).json()).data.user).toBeNull();
  expect(fixture.calls.filter(call => call.service === "analytics")).toHaveLength(1);
});

it("跨源或缺 CSRF 的写请求被拒，不调用服务", async () => {
  const { token, csrf } = await signIn(1001);
  const write = (headers: Record<string, string>) =>
    request("/v1/feedback/f1", {
      method: "PATCH",
      headers: {
        Cookie: `tau_admin_session=${token}`,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ status: "doing", revision: 0 }),
    });
  expect((await write({ Origin: "https://evil.test", "X-CSRF-Token": csrf ?? "" })).status).toBe(
    403
  );
  expect((await write({ Origin: ORIGIN })).status).toBe(403);
  expect((await write({ Origin: ORIGIN, "X-CSRF-Token": "forged" })).status).toBe(403);
  expect(fixture.calls).toEqual([]);
  expect((await write({ Origin: ORIGIN, "X-CSRF-Token": csrf ?? "" })).status).toBe(200);
  expect(fixture.calls.map(call => call.method)).toEqual(["updateFeedback"]);
});

it("服务绑定收到的 actor 取自会话，不接受请求里自报的身份", async () => {
  const { token, csrf } = await signIn(1001, "lastknightcoder");
  const response = await request("/v1/share/shares/s1/disable", {
    method: "POST",
    headers: {
      Cookie: `tau_admin_session=${token}`,
      Origin: ORIGIN,
      "X-CSRF-Token": csrf ?? "",
      "Content-Type": "application/json",
      "X-Admin-Login": "intruder",
    },
    body: JSON.stringify({
      reason: "涉嫌侵犯他人版权",
      keepReviewMaterial: true,
      actor: { githubId: "9", login: "intruder" },
    }),
  });
  expect(response.status).toBe(200);
  expect(fixture.calls).toEqual([
    {
      service: "share",
      method: "disableShare",
      args: [
        { githubId: "1001", login: "lastknightcoder" },
        { shareId: "s1", reason: "涉嫌侵犯他人版权", keepReviewMaterial: true },
      ],
    },
  ]);

  // 反馈附件以流转发并沙箱化
  const attachment = await request("/v1/feedback/f1/attachments/a1", {
    headers: { Cookie: `tau_admin_session=${token}` },
  });
  expect(attachment.headers.get("Content-Security-Policy")).toBe("sandbox");
  expect(await attachment.text()).toBe("png");
  expect(fixture.calls.at(-1)?.args[0]).toEqual({ githubId: "1001", login: "lastknightcoder" });
});

it("分享服务的结构化错误按错误码映射状态，未知失败按上游错误返回", async () => {
  const { token } = await signIn(1001);
  const headers = { Cookie: `tau_admin_session=${token}` };
  // 服务绑定 RPC 只保留 Error 的 name、message 与自有属性，这里按同样形状构造。
  const rpcError = (code: string, message: string) =>
    Object.assign(new Error(message), { name: "ShareAdminError", code });
  let failure: Error = rpcError("INVALID_INPUT", "cursor 无效");
  fixture.env.SHARE = new Proxy(fixture.env.SHARE, {
    get: () => async () => {
      throw failure;
    },
  });
  const read = async () => {
    const response = await request("/v1/share/reports?state=open", { headers });
    return [response.status, (await response.json()).error] as const;
  };
  expect(await read()).toEqual([400, { code: "INVALID_INPUT", message: "cursor 无效" }]);
  failure = rpcError("NOT_FOUND", "分享不存在");
  expect((await read())[0]).toBe(404);
  failure = new Error("Network connection lost");
  expect((await read())[1].code).toBe("UPSTREAM_ERROR");
});
