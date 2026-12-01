import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import { APP_FEEDBACK_LIMITS } from "../contracts";
import { testEnvironment } from "./testing";
import { adminResult, sha256 } from "./platform";
import { appFeedbackAdmin, cleanAppFeedback, imageMime } from "./app-feedback";
import { handle } from "./index";

const TOKEN = "v".repeat(72);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

let f: ReturnType<typeof testEnvironment>;
beforeEach(async () => {
  f = testEnvironment();
  f.env.REVIEWER_GITHUB_IDS = "admin";
  f.sqlite.exec(`INSERT INTO publishers VALUES('admin','maintainer',''),('author','author','');`);
  f.sqlite
    .prepare("INSERT INTO visitors(id,token_hash,created_at) VALUES('visitor',?,'2026-10-01')")
    .run(await sha256(TOKEN));
  for (const id of ["admin", "author"])
    f.sqlite
      .prepare("INSERT INTO sessions VALUES(?,?,?,?,?)")
      .run(await sha256(id), id, "unused", "csrf", Date.now() + 3600000);
});
afterEach(() => f.sqlite.close());

function form(
  meta: Record<string, unknown> = {},
  files: Record<string, Uint8Array[]> = {}
): FormData {
  const data = new FormData();
  data.set(
    "meta",
    JSON.stringify({
      kind: "bug",
      message: "白板拖动卡片会卡住",
      contact: null,
      context: { appVersion: "0.59.0", platform: "darwin", page: "whiteboard" },
      clientRequestId: crypto.randomUUID(),
      ...meta,
    })
  );
  for (const [name, list] of Object.entries(files))
    for (const bytes of list) data.append(name, new Blob([new Uint8Array(bytes)]), name);
  return data;
}
const submit = (data: FormData, headers: Record<string, string> = {}) =>
  handle(
    new Request(f.env.API_ORIGIN + "/v1/app-feedback", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "X-Tau-Visitor": "1",
        ...headers,
      },
      body: data,
    }),
    f.env
  );
// 管理端经服务绑定调用，管理员身份由统一管理后台核验
const actor = { githubId: "29890094", login: "maintainer" };
const admin = {
  list: (input = {}) => appFeedbackAdmin.list(f.env, input),
  detail: (id: string) => appFeedbackAdmin.detail(f.env, id),
  update: (id: string, input: unknown) => appFeedbackAdmin.update(f.env, id, input),
  attachment: (id: string, attachmentId: string) =>
    appFeedbackAdmin.attachment(f.env, id, attachmentId),
};
const statusOf = async (task: Promise<unknown>) => {
  const result = await adminResult(() => task);
  return "error" in result ? result.error.status : 200;
};
const bytesOf = async (body: ReadableStream<Uint8Array>) =>
  new Uint8Array(await new Response(body).arrayBuffer());

it("按魔数识别图片，拒绝 SVG", () => {
  expect(imageMime(PNG)).toBe("image/png");
  expect(imageMime(WEBP)).toBe("image/webp");
  expect(imageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(imageMime(SVG)).toBeNull();
});

it("桌面端提交正文、截图与日志，管理员可查看详情和附件", async () => {
  const log = gzipSync("session log");
  const response = await submit(
    form(
      { contact: " me@example.com " },
      { image: [PNG, WEBP], log: [log], perf: [gzipSync("{}")] }
    )
  );
  expect(response.status).toBe(200);
  const { id } = (await response.json()).data;
  expect(f.feedback.size).toBe(4);

  const page = await admin.list();
  expect(page.counts).toEqual({
    new: 1,
    doing: 0,
    waiting_user: 0,
    done: 0,
    ignored: 0,
  });
  expect(page.items[0]).toMatchObject({
    id,
    kind: "bug",
    status: "new",
    visitorId: "visitor",
    appVersion: "0.59.0",
    platform: "darwin",
    imageCount: 2,
    hasLogs: true,
  });

  const detail = await admin.detail(id);
  expect(detail).toMatchObject({
    contact: "me@example.com",
    revision: 0,
    note: "",
  });
  expect(detail.context?.page).toBe("whiteboard");
  expect(detail.attachments.map((a: { kind: string }) => a.kind)).toEqual([
    "image",
    "image",
    "log",
    "perf",
  ]);

  const image = await admin.attachment(id, detail.attachments[0].id);
  expect(image).toMatchObject({ mime: "image/png", inline: true });
  expect(await bytesOf(image.body)).toEqual(PNG);
  const logFile = await admin.attachment(id, detail.attachments[2].id);
  expect(logFile.inline).toBe(false);
  expect(await bytesOf(logFile.body)).toEqual(new Uint8Array(log));
});

it("只接受桌面匿名身份，校验类型与大小", async () => {
  expect((await submit(form(), { Origin: f.env.WEB_ORIGIN })).status).toBe(403);
  expect((await submit(form(), { Authorization: "Bearer " + "x".repeat(72) })).status).toBe(403);
  expect((await submit(form({ message: "  " }))).status).toBe(400);
  expect((await submit(form({ kind: "spam" }))).status).toBe(400);
  expect((await submit(form({}, { image: [SVG] }))).status).toBe(400);
  expect((await submit(form({}, { image: [PNG, PNG, PNG, PNG] }))).status).toBe(400);
  expect((await submit(form({}, { log: [new TextEncoder().encode("plain")] }))).status).toBe(400);
  const big = new Uint8Array(APP_FEEDBACK_LIMITS.imageBytes + 1);
  big.set(PNG);
  expect((await submit(form({}, { image: [big] }))).status).toBe(413);
  expect(f.feedback.size).toBe(0);
  f.sqlite.exec("UPDATE visitors SET revoked=1");
  expect((await submit(form())).status).toBe(403);
});

it("同一请求ID重试返回原记录，不重复写入；改了内容则冲突", async () => {
  const clientRequestId = crypto.randomUUID();
  const first = (await (await submit(form({ clientRequestId }, { image: [PNG] }))).json()).data;
  const again = (await (await submit(form({ clientRequestId }, { image: [PNG] }))).json()).data;
  expect(again.id).toBe(first.id);
  expect(f.feedback.size).toBe(1);
  expect((await submit(form({ clientRequestId, message: "另一条" }))).status).toBe(409);
});

it("每个匿名身份每天限额，超出不写对象", async () => {
  for (let i = 0; i < APP_FEEDBACK_LIMITS.perVisitorDaily; i++)
    expect((await submit(form())).status).toBe(200);
  const limited = await submit(form({}, { image: [PNG] }));
  expect(limited.status).toBe(429);
  expect(f.feedback.size).toBe(0);
});

it("管理员按状态筛选、改状态与备注，版本冲突返回409；门户不再开放反馈管理路由", async () => {
  const { id } = (await (await submit(form())).json()).data;
  const patch = (input: unknown) => admin.update(id, input);
  expect(await statusOf(patch({ status: "doing", revision: 0 }))).toBe(200);
  expect(await statusOf(patch({ note: "已复现", revision: 0 }))).toBe(409);
  const saved = await patch({ note: "已复现", revision: 1 });
  expect(saved).toMatchObject({ status: "doing", note: "已复现", revision: 2 });
  expect(await statusOf(patch({ status: "spam", revision: 2 }))).toBe(400);
  expect((await admin.list({ status: "new" })).items).toEqual([]);
  const doing = await admin.list({ status: "doing" });
  expect(doing.items[0].id).toBe(id);
  expect(doing.counts.doing).toBe(1);
  expect(await statusOf(admin.list({ status: "bogus" as never }))).toBe(400);
  expect(await statusOf(admin.detail("missing"))).toBe(404);
  const legacy = await handle(
    new Request(f.env.API_ORIGIN + "/v1/moderation/app-feedback", {
      headers: { Cookie: "tau_session=admin" },
    }),
    f.env
  );
  expect(legacy.status).toBe(404);
});

const visitor = (path: string, init: RequestInit = {}, token = TOKEN) =>
  handle(
    new Request(f.env.API_ORIGIN + "/v1/app-feedback" + path, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Tau-Visitor": "1",
        ...init.headers,
      },
    }),
    f.env
  );
function replyForm(
  body: string,
  files: Record<string, Uint8Array[]> = {},
  clientRequestId?: string
) {
  const data = new FormData();
  data.set(
    "meta",
    JSON.stringify({
      body,
      clientRequestId: clientRequestId ?? crypto.randomUUID(),
    })
  );
  for (const [name, list] of Object.entries(files))
    for (const bytes of list) data.append(name, new Blob([new Uint8Array(bytes)]), name);
  return data;
}
const userReply = (id: string, data: FormData) =>
  visitor(`/${id}/replies`, { method: "POST", body: data });
const staffReply = (id: string, input: Record<string, unknown>) =>
  appFeedbackAdmin.reply(f.env, actor, id, { clientRequestId: crypto.randomUUID(), ...input });
const mine = async (since?: string) =>
  (await (await visitor("/mine" + (since ? `?since=${encodeURIComponent(since)}` : ""))).json())
    .data;

it("请求补充→反馈者带附件补充→回到新反馈→已修复并告知，反馈者全程只看到对外状态", async () => {
  const { id } = (await (await submit(form({}, { image: [PNG] }))).json()).data;
  const asked = await staffReply(id, {
    body: "能截一张导出设置吗？",
    status: "waiting_user",
    requests: ["image", "log"],
    revision: 0,
  });
  expect(asked).toMatchObject({
    status: "waiting_user",
    publicStatus: "waiting_user",
  });
  // 管理端看得到回复的管理员，反馈者看不到
  expect(asked.replies[0].staffLogin).toBe("maintainer");

  const [item] = (await mine()).items;
  expect(item).toMatchObject({ id, status: "waiting_user", imageCount: 1 });
  expect(item.replies).toMatchObject([{ author: "staff", requests: ["image", "log"] }]);
  expect(item.replies[0]).not.toHaveProperty("staffLogin");
  expect(item).not.toHaveProperty("note");

  const replied = await userReply(
    id,
    replyForm("思源宋体", { image: [WEBP], log: [gzipSync("x")] })
  );
  expect(replied.status).toBe(200);
  expect((await replied.json()).data.status).toBe("received");
  const afterUser = await admin.detail(id);
  expect(afterUser).toMatchObject({
    status: "new",
    lastReplyAuthor: "user",
    imageCount: 2,
  });
  // 回复的附件挂在回复上，首次提交的附件列表不变
  expect(afterUser.attachments).toHaveLength(1);
  const userAttachments = afterUser.replies[1].attachments;
  expect(userAttachments.map((a: { kind: string }) => a.kind)).toEqual(["image", "log"]);
  const image = await admin.attachment(id, userAttachments[0].id);
  expect(await bytesOf(image.body)).toEqual(WEBP);

  const done = await staffReply(id, {
    body: "已在 1.8.3 修复",
    status: "done",
    revision: afterUser.revision,
  });
  expect(done).toMatchObject({
    status: "done",
    publicStatus: "done",
  });
  expect((await mine()).items[0].replies.map((r: { author: string }) => r.author)).toEqual([
    "staff",
    "user",
    "staff",
  ]);
});

it("忽略与内部备注不改变对外状态，也不出现在增量拉取里", async () => {
  const { id } = (await (await submit(form())).json()).data;
  const { serverTime } = await mine();
  const patch = (input: unknown) => admin.update(id, input);
  await patch({ status: "doing", revision: 0 });
  const doing = await mine(serverTime);
  expect(doing.items.map((item: { status: string }) => item.status)).toEqual(["doing"]);

  const before = await admin.detail(id);
  await patch({
    status: "ignored",
    note: "不打算做",
    revision: before.revision,
  });
  const after = await admin.detail(id);
  expect(after).toMatchObject({ status: "ignored", publicStatus: "doing" });
  expect(after.publicUpdatedAt).toBe(before.publicUpdatedAt);
  expect((await mine(after.publicUpdatedAt)).items).toEqual([]);

  // 忽略的反馈仍可回复，回复落库但不改变内部状态
  expect((await userReply(id, replyForm("还在吗"))).status).toBe(200);
  expect((await admin.detail(id)).status).toBe("ignored");
});

it("管理员回复受版本锁保护，失败时不写回复；请求补充项只能配合等待补充", async () => {
  const { id } = (await (await submit(form())).json()).data;
  expect(
    await statusOf(
      staffReply(id, {
        body: "x",
        status: "done",
        requests: ["log"],
        revision: 0,
      })
    )
  ).toBe(400);
  expect(await statusOf(staffReply(id, { body: "x", revision: 5 }))).toBe(409);
  expect((await admin.detail(id)).replies).toEqual([]);
  const clientRequestId = crypto.randomUUID();
  expect(await statusOf(staffReply(id, { body: "收到", revision: 0, clientRequestId }))).toBe(200);
  // 同一请求ID重试不重复写入
  expect(await statusOf(staffReply(id, { body: "收到", revision: 0, clientRequestId }))).toBe(200);
  expect((await admin.detail(id)).replies).toHaveLength(1);
});

it("反馈者只能读写自己的反馈；回复需要文字或附件，重试不重复写对象", async () => {
  const { id } = (await (await submit(form())).json()).data;
  const other = "o".repeat(72);
  f.sqlite
    .prepare("INSERT INTO visitors(id,token_hash,created_at) VALUES('other',?,'2026-10-01')")
    .run(await sha256(other));
  expect(
    (await visitor(`/${id}/replies`, { method: "POST", body: replyForm("hi") }, other)).status
  ).toBe(404);
  expect((await visitor("/mine", {}, other)).status).toBe(200);
  expect((await (await visitor("/mine", {}, other)).json()).data.items).toEqual([]);
  expect((await visitor("/mine", { headers: { Origin: f.env.WEB_ORIGIN } })).status).toBe(403);
  expect((await visitor("/mine?since=yesterday")).status).toBe(400);

  expect((await userReply(id, replyForm("   "))).status).toBe(400);
  expect((await userReply(id, replyForm("", { image: [PNG] }))).status).toBe(200);
  const clientRequestId = crypto.randomUUID();
  await userReply(id, replyForm("日志", { log: [gzipSync("x")] }, clientRequestId));
  await userReply(id, replyForm("日志", { log: [gzipSync("x")] }, clientRequestId));
  expect(f.feedback.size).toBe(2);
  expect((await userReply(id, replyForm("改了", {}, clientRequestId))).status).toBe(409);
});

it("带附件的回复与新反馈共用每日提交额度，纯文字回复不占用", async () => {
  const { id } = (await (await submit(form())).json()).data;
  for (let i = 1; i < APP_FEEDBACK_LIMITS.perVisitorDaily; i++)
    expect((await userReply(id, replyForm("", { image: [PNG] }))).status).toBe(200);
  expect((await userReply(id, replyForm("再来一张", { image: [PNG] }))).status).toBe(429);
  expect((await submit(form())).status).toBe(429);
  expect((await userReply(id, replyForm("纯文字还可以"))).status).toBe(200);
});

it("清理过期的额度计数，但保留反馈记录", async () => {
  const { id } = (await (await submit(form({}, { image: [PNG] }))).json()).data;
  f.sqlite.prepare("UPDATE app_feedback SET created_at='2020-01-01T00:00:00Z' WHERE id=?").run(id);
  f.sqlite.exec("UPDATE app_feedback_ip_limits SET day='2020-01-01'");
  f.sqlite.exec("UPDATE app_feedback_daily_bytes SET day='2020-01-01'");
  await cleanAppFeedback(f.env);
  // 反馈记录和附件应该保留
  expect(f.feedback.size).toBe(1);
  expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM app_feedback").get()).toEqual({ n: 1 });
  expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM app_feedback_attachments").get()).toEqual({
    n: 1,
  });
  // 额度计数应该被清理
  expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM app_feedback_ip_limits").get()).toEqual({
    n: 0,
  });
  expect(f.sqlite.prepare("SELECT COUNT(*) AS n FROM app_feedback_daily_bytes").get()).toEqual({
    n: 0,
  });
});
