import {
  APP_FEEDBACK_LIMITS as LIMITS,
  type AppFeedbackAttachment,
  type AppFeedbackAttachmentKind,
  type AppFeedbackContext,
  type AppFeedbackDetail,
  type AppFeedbackInbox,
  type AppFeedbackKind,
  type AppFeedbackMineItem,
  type AppFeedbackPage,
  type AppFeedbackPublicStatus,
  type AppFeedbackReceipt,
  type AppFeedbackReply,
  type AppFeedbackReplyAuthor,
  type AppFeedbackStatus,
  type AppFeedbackSummary,
} from "../contracts";
import { body, fail, isReviewer, json, readLimited, sha256, type Env } from "./platform";
import { boundary, nextCursor } from "./moderation";
import { visitorFor } from "./visitors";

// 全站每日写入 R2 的上限：超出即熔断，最坏情况下的存储与流量成本有界
const DAILY_BYTES_CAP = 1024 * 1024 * 1024;
const KINDS: AppFeedbackKind[] = ["bug", "idea", "other"];
const STATUSES: AppFeedbackStatus[] = ["new", "doing", "waiting_user", "done", "ignored"];
const ATTACHMENT_KINDS: AppFeedbackAttachmentKind[] = ["image", "log", "perf"];
const REQUEST_ID = /^[\w-]{16,80}$/;
const CONTEXT_KEYS: (keyof AppFeedbackContext)[] = [
  "appVersion",
  "platform",
  "osVersion",
  "arch",
  "page",
  "theme",
  "locale",
];
const PREFIX = "/v1/moderation/app-feedback";

interface FeedbackRow {
  id: string;
  visitor_id: string;
  client_request_id: string;
  kind: AppFeedbackKind;
  message: string;
  contact: string | null;
  context_json: string | null;
  status: AppFeedbackStatus;
  note: string;
  revision: number;
  created_at: string;
  updated_at: string;
  public_status: AppFeedbackPublicStatus;
  public_updated_at: string;
  image_count: number;
  log_count: number;
  last_reply_author: AppFeedbackReplyAuthor | null;
}
interface ReplyRow {
  id: string;
  feedback_id: string;
  author: AppFeedbackReplyAuthor;
  body: string;
  requests_json: string;
  client_request_id: string;
  created_at: string;
}
interface AttachmentRow {
  id: string;
  feedback_id: string;
  reply_id: string | null;
  kind: AppFeedbackAttachmentKind;
  object_key: string;
  mime: string;
  size: number;
}
interface Upload {
  kind: AppFeedbackAttachmentKind;
  mime: string;
  bytes: Uint8Array;
}

const ROW_SELECT = `SELECT f.*,
  (SELECT COUNT(*) FROM app_feedback_attachments a WHERE a.feedback_id=f.id AND a.kind='image') AS image_count,
  (SELECT COUNT(*) FROM app_feedback_attachments a WHERE a.feedback_id=f.id AND a.kind<>'image') AS log_count,
  (SELECT r.author FROM app_feedback_replies r WHERE r.feedback_id=f.id ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS last_reply_author
  FROM app_feedback f`;

/** 当天（UTC）的「提交次数」：新反馈加带附件的用户回复；绑定 visitorId、day、visitorId、day。 */
const SUBMISSIONS_TODAY = `((SELECT COUNT(*) FROM app_feedback WHERE visitor_id=? AND created_at>=?)
  + (SELECT COUNT(*) FROM app_feedback_replies r JOIN app_feedback f ON f.id=r.feedback_id
     WHERE f.visitor_id=? AND r.author='user' AND r.created_at>=?
     AND EXISTS(SELECT 1 FROM app_feedback_attachments a WHERE a.reply_id=r.id)))`;

/** 内部状态对应的对外状态；ignored 不改变对外状态，返回 null。 */
const publicOf = (status: AppFeedbackStatus): AppFeedbackPublicStatus | null =>
  status === "ignored" ? null : status === "new" ? "received" : status;

function parseContext(text: string | null): AppFeedbackContext | null {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
const summaryDto = (row: FeedbackRow): AppFeedbackSummary => {
  const context = parseContext(row.context_json);
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    message: row.message,
    visitorId: row.visitor_id,
    appVersion: context?.appVersion ?? null,
    platform: context?.platform ?? null,
    imageCount: row.image_count,
    hasLogs: row.log_count > 0,
    lastReplyAuthor: row.last_reply_author ?? null,
    createdAt: row.created_at,
  };
};

/** 只认文件头魔数，不信任客户端声明的类型；SVG 等可执行格式一律拒收。 */
export function imageMime(bytes: Uint8Array): string | null {
  const head = (length: number, offset = 0) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes[0] === 0x89 && head(3, 1) === "PNG") return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (head(4) === "RIFF" && head(4, 8) === "WEBP") return "image/webp";
  return null;
}
const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;

function readContext(value: unknown): AppFeedbackContext | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value))
    fail(400, "INVALID_INPUT", "环境信息格式无效");
  const context: AppFeedbackContext = {};
  for (const [key, field] of Object.entries(value)) {
    if (!CONTEXT_KEYS.includes(key as keyof AppFeedbackContext) || typeof field !== "string")
      fail(400, "INVALID_INPUT", "环境信息格式无效");
    context[key as keyof AppFeedbackContext] = field.slice(0, 100);
  }
  return context;
}

/** 提交与用户回复共用：解析 multipart，返回 meta 对象与通过校验的附件。 */
async function readForm(request: Request) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.startsWith("multipart/form-data")) fail(400, "INVALID_INPUT", "反馈需要以表单上传");
  const declared = Number(request.headers.get("Content-Length"));
  if (declared > LIMITS.requestBytes) fail(413, "UPLOAD_TOO_LARGE", "反馈附件超过大小限制");
  const raw = await readLimited(request, LIMITS.requestBytes);
  let form: FormData;
  try {
    form = await new Request("http://feedback.local", {
      method: "POST",
      headers: { "Content-Type": type },
      body: raw,
    }).formData();
  } catch {
    return fail(400, "INVALID_INPUT", "反馈表单无法解析");
  }
  let meta: Record<string, unknown>;
  try {
    meta = JSON.parse(String(form.get("meta") ?? ""));
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error();
  } catch {
    return fail(400, "INVALID_INPUT", "反馈内容格式无效");
  }
  if (typeof meta.clientRequestId !== "string" || !REQUEST_ID.test(meta.clientRequestId))
    fail(400, "INVALID_INPUT", "反馈请求ID无效");

  const uploads: Upload[] = [];
  const images = form.getAll("image");
  if (images.length > LIMITS.images) fail(400, "INVALID_INPUT", `最多附带${LIMITS.images}张截图`);
  for (const image of images) {
    if (typeof image === "string") fail(400, "INVALID_INPUT", "截图格式无效");
    if (image.size > LIMITS.imageBytes) fail(413, "UPLOAD_TOO_LARGE", "单张截图超过大小限制");
    const bytes = new Uint8Array(await image.arrayBuffer());
    const mime = imageMime(bytes);
    if (!mime) fail(400, "INVALID_INPUT", "截图只支持 PNG、JPEG 或 WebP");
    uploads.push({ kind: "image", mime, bytes });
  }
  for (const kind of ["log", "perf"] as const) {
    const entries = form.getAll(kind);
    if (!entries.length) continue;
    const file = entries[0];
    if (entries.length > 1 || typeof file === "string")
      fail(400, "INVALID_INPUT", "日志附件格式无效");
    if (file.size > LIMITS.logBytes) fail(413, "UPLOAD_TOO_LARGE", "日志超过大小限制");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!isGzip(bytes)) fail(400, "INVALID_INPUT", "日志需要 gzip 压缩");
    uploads.push({ kind, mime: "application/gzip", bytes });
  }
  return { meta, clientRequestId: meta.clientRequestId as string, uploads };
}

async function readSubmission(request: Request) {
  const { meta, clientRequestId, uploads } = await readForm(request);
  const message = typeof meta.message === "string" ? meta.message.trim() : "";
  if (!message || message.length > LIMITS.message)
    fail(400, "INVALID_INPUT", `反馈内容需要1至${LIMITS.message}字`);
  if (!KINDS.includes(meta.kind as AppFeedbackKind)) fail(400, "INVALID_INPUT", "反馈类型无效");
  const contact =
    typeof meta.contact === "string" && meta.contact.trim() ? meta.contact.trim() : null;
  if (contact && contact.length > LIMITS.contact) fail(400, "INVALID_INPUT", "联系方式过长");
  return {
    kind: meta.kind as AppFeedbackKind,
    message,
    contact,
    context: readContext(meta.context),
    clientRequestId,
    uploads,
  };
}

const uploadsTotal = (uploads: Upload[]) =>
  uploads.reduce((sum, upload) => sum + upload.bytes.length, 0);

/** 写入 R2，返回待落库的附件；调用方负责在 D1 未落库时删除 keys。 */
async function putUploads(env: Env, prefix: string, uploads: Upload[], keys: string[]) {
  return Promise.all(
    uploads.map(async (upload, position) => {
      const ext = upload.kind === "image" ? upload.mime.slice(6) : `${upload.kind}.gz`;
      const key = `${prefix}${position}.${ext}`;
      keys.push(key);
      await env.FEEDBACK.put(key, upload.bytes, {
        httpMetadata: { contentType: upload.mime },
      });
      return { ...upload, key, position };
    })
  );
}

/** 反馈者接口共用：只接受原生客户端的有效匿名身份。 */
async function nativeVisitor(request: Request, env: Env) {
  if (request.headers.has("Origin")) fail(403, "FORBIDDEN", "反馈只能从客户端提交");
  if (request.headers.get("X-Tau-Visitor") !== "1") fail(403, "FORBIDDEN", "缺少匿名请求标识");
  const identity = await visitorFor(request, env);
  if (!identity || identity.revoked) fail(403, "FORBIDDEN", "匿名身份失效或已停用");
  return identity;
}

const receipt = (row: { id: string; created_at: string }) =>
  json<AppFeedbackReceipt>({ id: row.id, createdAt: row.created_at });

async function reserveQuota(request: Request, env: Env, visitorId: string, bytes: number) {
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  const today = await env.DB.prepare(`SELECT ${SUBMISSIONS_TODAY} AS n`)
    .bind(visitorId, day, visitorId, day)
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= LIMITS.perVisitorDaily)
    fail(429, "LIMIT_EXCEEDED", "今天已经发了不少反馈，请明天再试");
  if (!env.TOKEN_ENCRYPTION_KEY) fail(503, "SERVICE_UNAVAILABLE", "反馈服务暂不可用");
  const bucket = await sha256(
    `${env.TOKEN_ENCRYPTION_KEY}:feedback:${request.headers.get("CF-Connecting-IP") ?? "local"}:${day}`
  );
  const ip = await env.DB.prepare(
    "INSERT INTO app_feedback_ip_limits(bucket,day,count) VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count<?"
  )
    .bind(bucket, day, LIMITS.perIpDaily)
    .run();
  if (!ip.meta.changes) fail(429, "LIMIT_EXCEEDED", "今天已经发了不少反馈，请明天再试");
  const budget = await env.DB.prepare(
    "INSERT INTO app_feedback_daily_bytes(day,bytes) SELECT ?,? WHERE ?<=? ON CONFLICT(day) DO UPDATE SET bytes=bytes+excluded.bytes WHERE bytes+excluded.bytes<=?"
  )
    .bind(day, bytes, bytes, DAILY_BYTES_CAP, DAILY_BYTES_CAP)
    .run();
  if (!budget.meta.changes) fail(429, "LIMIT_EXCEEDED", "今天的反馈额度已满，请明天再试");
  return now;
}

async function submit(request: Request, env: Env) {
  // 只接受原生客户端：浏览器请求必带 Origin，门户网页没有反馈入口
  const identity = await nativeVisitor(request, env);
  const input = await readSubmission(request);
  const findPrevious = () =>
    env.DB.prepare("SELECT * FROM app_feedback WHERE visitor_id=? AND client_request_id=?")
      .bind(identity.id, input.clientRequestId)
      .first<FeedbackRow>();
  const replay = (row: FeedbackRow) => {
    if (row.message !== input.message) fail(409, "REVISION_CONFLICT", "请求ID已经用于另一条反馈");
    return receipt(row);
  };
  const previous = await findPrevious();
  if (previous) return replay(previous);

  const now = await reserveQuota(request, env, identity.id, uploadsTotal(input.uploads));
  const day = now.slice(0, 10);
  const id = crypto.randomUUID();
  const keys: string[] = [];
  try {
    const attachments = await putUploads(
      env,
      `feedback/${now.slice(0, 7)}/${id}/`,
      input.uploads,
      keys
    );
    // 额度与停用状态在插入语句里复核，并发请求也不能越过每日上限
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO app_feedback(id,visitor_id,client_request_id,kind,message,contact,context_json,created_at,updated_at,public_updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${SUBMISSIONS_TODAY}<?
        AND EXISTS(SELECT 1 FROM visitors WHERE id=? AND revoked=0)`
      ).bind(
        id,
        identity.id,
        input.clientRequestId,
        input.kind,
        input.message,
        input.contact,
        input.context ? JSON.stringify(input.context) : null,
        now,
        now,
        now,
        identity.id,
        day,
        identity.id,
        day,
        LIMITS.perVisitorDaily,
        identity.id
      ),
      ...attachments.map(attachment =>
        env.DB.prepare(
          `INSERT INTO app_feedback_attachments(id,feedback_id,kind,object_key,mime,size,position)
          SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM app_feedback WHERE id=?)`
        ).bind(
          crypto.randomUUID(),
          id,
          attachment.kind,
          attachment.key,
          attachment.mime,
          attachment.bytes.length,
          attachment.position,
          id
        )
      ),
    ]);
  } catch (error) {
    await deleteObjects(env, keys);
    throw error;
  }
  const row = await findPrevious();
  if (row?.id === id) return receipt(row);
  await deleteObjects(env, keys);
  if (row) return replay(row);
  if ((await visitorFor(request, env))?.revoked) fail(403, "FORBIDDEN", "匿名身份已停用");
  return fail(429, "LIMIT_EXCEEDED", "今天已经发了不少反馈，请明天再试");
}

async function deleteObjects(env: Env, keys: string[]) {
  if (keys.length) await env.FEEDBACK.delete(keys).catch(() => undefined);
}

const parseRequests = (text: string): AppFeedbackAttachmentKind[] => {
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
};

/** 批量读取回复与回复附件，按反馈 ID 分组、按时间正序。 */
async function repliesOf(env: Env, feedbackIds: string[]) {
  const grouped = new Map<string, AppFeedbackReply[]>(feedbackIds.map(id => [id, []]));
  if (!feedbackIds.length) return grouped;
  const ids = JSON.stringify(feedbackIds);
  const [replies, attachments] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM app_feedback_replies WHERE feedback_id IN (SELECT value FROM json_each(?)) ORDER BY created_at,id"
    )
      .bind(ids)
      .all<ReplyRow>(),
    env.DB.prepare(
      "SELECT id,reply_id,kind,mime,size FROM app_feedback_attachments WHERE reply_id IS NOT NULL AND feedback_id IN (SELECT value FROM json_each(?)) ORDER BY position"
    )
      .bind(ids)
      .all<AppFeedbackAttachment & { reply_id: string }>(),
  ]);
  for (const row of replies.results)
    grouped.get(row.feedback_id)?.push({
      id: row.id,
      author: row.author,
      body: row.body,
      requests: parseRequests(row.requests_json),
      attachments: attachments.results
        .filter(item => item.reply_id === row.id)
        .map(({ id, kind, mime, size }) => ({ id, kind, mime, size })),
      createdAt: row.created_at,
    });
  return grouped;
}

async function mineItems(env: Env, rows: FeedbackRow[]): Promise<AppFeedbackMineItem[]> {
  const replies = await repliesOf(
    env,
    rows.map(row => row.id)
  );
  const images = await env.DB.prepare(
    "SELECT feedback_id,COUNT(*) AS n FROM app_feedback_attachments WHERE reply_id IS NULL AND kind='image' AND feedback_id IN (SELECT value FROM json_each(?)) GROUP BY feedback_id"
  )
    .bind(JSON.stringify(rows.map(row => row.id)))
    .all<{ feedback_id: string; n: number }>();
  return rows.map(row => ({
    id: row.id,
    kind: row.kind,
    message: row.message,
    imageCount: images.results.find(item => item.feedback_id === row.id)?.n ?? 0,
    status: row.public_status,
    replies: replies.get(row.id) ?? [],
    createdAt: row.created_at,
    publicUpdatedAt: row.public_updated_at,
  }));
}

// 读与写的时间戳都在 Worker 生成，写入可能晚于本次读取才提交；回退一分钟换取不漏拉
const SINCE_MARGIN_MS = 60_000;

async function inbox(request: Request, env: Env) {
  const identity = await nativeVisitor(request, env);
  const since = new URL(request.url).searchParams.get("since");
  if (since !== null && (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(since) || isNaN(Date.parse(since))))
    fail(400, "INVALID_INPUT", "since 需要是 ISO 时间");
  const serverTime = new Date(Date.now() - SINCE_MARGIN_MS).toISOString();
  const rows = await (
    since === null
      ? env.DB.prepare(
          "SELECT * FROM app_feedback WHERE visitor_id=? ORDER BY created_at DESC,id DESC LIMIT ?"
        ).bind(identity.id, LIMITS.inboxItems)
      : env.DB.prepare(
          "SELECT * FROM app_feedback WHERE visitor_id=? AND public_updated_at>? ORDER BY public_updated_at,id LIMIT ?"
        ).bind(identity.id, since, LIMITS.inboxItems)
  ).all<FeedbackRow>();
  return json<AppFeedbackInbox>({
    items: await mineItems(env, rows.results),
    serverTime,
  });
}

async function ownFeedback(env: Env, id: string, visitorId: string) {
  const row = await env.DB.prepare("SELECT * FROM app_feedback WHERE id=? AND visitor_id=?")
    .bind(id, visitorId)
    .first<FeedbackRow>();
  return row ?? fail(404, "NOT_FOUND", "反馈不存在");
}

async function userReply(request: Request, env: Env, feedbackId: string) {
  const identity = await nativeVisitor(request, env);
  await ownFeedback(env, feedbackId, identity.id);
  const { meta, clientRequestId, uploads } = await readForm(request);
  const text = typeof meta.body === "string" ? meta.body.trim() : "";
  if (typeof meta.body !== "string" || text.length > LIMITS.reply)
    fail(400, "INVALID_INPUT", `回复需要不超过${LIMITS.reply}字`);
  if (!text && !uploads.length) fail(400, "INVALID_INPUT", "回复需要文字或附件");

  const findPrevious = () =>
    env.DB.prepare(
      "SELECT * FROM app_feedback_replies WHERE feedback_id=? AND author='user' AND client_request_id=?"
    )
      .bind(feedbackId, clientRequestId)
      .first<ReplyRow>();
  const replay = async (row: ReplyRow) => {
    if (row.body !== text) fail(409, "REVISION_CONFLICT", "请求ID已经用于另一条回复");
    const [item] = await mineItems(env, [await ownFeedback(env, feedbackId, identity.id)]);
    return json(item);
  };
  const previous = await findPrevious();
  if (previous) return replay(previous);

  const counts = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM app_feedback_replies WHERE feedback_id=? AND author='user') AS thread,
    (SELECT COUNT(*) FROM app_feedback_replies r JOIN app_feedback f ON f.id=r.feedback_id
      WHERE f.visitor_id=? AND r.author='user' AND r.created_at>=?) AS today`
  )
    .bind(feedbackId, identity.id, new Date().toISOString().slice(0, 10))
    .first<{ thread: number; today: number }>();
  if ((counts?.thread ?? 0) >= LIMITS.userRepliesPerFeedback)
    fail(429, "LIMIT_EXCEEDED", "这条反馈的回复已经很多了，请另发一条新反馈");
  if ((counts?.today ?? 0) >= LIMITS.userRepliesPerVisitorDaily)
    fail(429, "LIMIT_EXCEEDED", "今天已经回复了不少，请明天再试");
  // 带附件的回复与新反馈共用提交额度；纯文字回复不占 IP 与字节额度
  const now = uploads.length
    ? await reserveQuota(request, env, identity.id, uploadsTotal(uploads))
    : new Date().toISOString();
  const day = now.slice(0, 10);
  const replyId = crypto.randomUUID();
  const keys: string[] = [];
  try {
    const attachments = await putUploads(
      env,
      `feedback/${now.slice(0, 7)}/${feedbackId}/r-${replyId}-`,
      uploads,
      keys
    );
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO app_feedback_replies(id,feedback_id,author,body,client_request_id,created_at)
        SELECT ?,?,'user',?,?,? WHERE EXISTS(SELECT 1 FROM visitors WHERE id=? AND revoked=0)
        AND (SELECT COUNT(*) FROM app_feedback_replies WHERE feedback_id=? AND author='user')<?
        AND (SELECT COUNT(*) FROM app_feedback_replies r JOIN app_feedback f ON f.id=r.feedback_id
          WHERE f.visitor_id=? AND r.author='user' AND r.created_at>=?)<?
        AND (?=0 OR ${SUBMISSIONS_TODAY}<?)`
      ).bind(
        replyId,
        feedbackId,
        text,
        clientRequestId,
        now,
        identity.id,
        feedbackId,
        LIMITS.userRepliesPerFeedback,
        identity.id,
        day,
        LIMITS.userRepliesPerVisitorDaily,
        uploads.length,
        identity.id,
        day,
        identity.id,
        day,
        LIMITS.perVisitorDaily
      ),
      ...attachments.map(attachment =>
        env.DB.prepare(
          `INSERT INTO app_feedback_attachments(id,feedback_id,reply_id,kind,object_key,mime,size,position)
          SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM app_feedback_replies WHERE id=?)`
        ).bind(
          crypto.randomUUID(),
          feedbackId,
          replyId,
          attachment.kind,
          attachment.key,
          attachment.mime,
          attachment.bytes.length,
          attachment.position,
          replyId
        )
      ),
      // 等待补充或已解决时，反馈者的回复把它送回管理员的新反馈队列；忽略的保持忽略
      env.DB.prepare(
        `UPDATE app_feedback SET
          status=CASE WHEN status IN ('waiting_user','done') THEN 'new' ELSE status END,
          public_status=CASE WHEN status IN ('waiting_user','done') THEN 'received' ELSE public_status END,
          public_updated_at=?,updated_at=?,revision=revision+1
        WHERE id=? AND EXISTS(SELECT 1 FROM app_feedback_replies WHERE id=?)`
      ).bind(now, now, feedbackId, replyId),
    ]);
  } catch (error) {
    await deleteObjects(env, keys);
    throw error;
  }
  const saved = await findPrevious();
  if (saved?.id === replyId) {
    const [item] = await mineItems(env, [await ownFeedback(env, feedbackId, identity.id)]);
    return json(item);
  }
  await deleteObjects(env, keys);
  if (saved) return replay(saved);
  if ((await visitorFor(request, env))?.revoked) fail(403, "FORBIDDEN", "匿名身份已停用");
  return fail(429, "LIMIT_EXCEEDED", "今天已经回复了不少，请明天再试");
}

export async function appFeedbackRoute(request: Request, env: Env, path: string) {
  if (path === "/v1/app-feedback") {
    if (request.method !== "POST") fail(404, "NOT_FOUND", "接口不存在");
    return submit(request, env);
  }
  if (path === "/v1/app-feedback/mine") {
    if (request.method !== "GET") fail(404, "NOT_FOUND", "接口不存在");
    return inbox(request, env);
  }
  const match = /^\/v1\/app-feedback\/([\w-]{1,80})\/replies$/.exec(path);
  if (!match) return null;
  if (request.method !== "POST") fail(404, "NOT_FOUND", "接口不存在");
  return userReply(request, env, match[1]);
}

async function list(env: Env, url: URL) {
  const status = url.searchParams.get("status") ?? "new";
  const kind = url.searchParams.get("kind") ?? "all";
  const visitor = url.searchParams.get("visitorId") ?? "";
  if (
    (status !== "all" && !STATUSES.includes(status as AppFeedbackStatus)) ||
    (kind !== "all" && !KINDS.includes(kind as AppFeedbackKind)) ||
    !/^[\w-]{0,80}$/.test(visitor)
  )
    fail(400, "INVALID_INPUT", "反馈筛选无效");
  const scope = JSON.stringify(["app-feedback", status, kind, visitor]);
  const after = boundary(url, scope);
  const filters = "(?='all' OR f.kind=?) AND (?='' OR f.visitor_id=?)";
  const rows = await env.DB.prepare(
    `${ROW_SELECT} WHERE ${filters} AND (?='all' OR f.status=?)
    ${after ? "AND (f.created_at<? OR (f.created_at=? AND f.id<?))" : ""}
    ORDER BY f.created_at DESC,f.id DESC LIMIT 21`
  )
    .bind(
      kind,
      kind,
      visitor,
      visitor,
      status,
      status,
      ...(after ? [after.time, after.time, after.id] : [])
    )
    .all<FeedbackRow>();
  const counts = await env.DB.prepare(
    `SELECT f.status,COUNT(*) AS n FROM app_feedback f WHERE ${filters} GROUP BY f.status`
  )
    .bind(kind, kind, visitor, visitor)
    .all<{ status: AppFeedbackStatus; n: number }>();
  return json<AppFeedbackPage>({
    items: rows.results.slice(0, 20).map(summaryDto),
    nextCursor: nextCursor(rows.results, scope),
    counts: Object.fromEntries(
      STATUSES.map(key => [key, counts.results.find(row => row.status === key)?.n ?? 0])
    ) as Record<AppFeedbackStatus, number>,
  });
}

async function detail(env: Env, id: string): Promise<AppFeedbackDetail> {
  const row = await env.DB.prepare(`${ROW_SELECT} WHERE f.id=?`).bind(id).first<FeedbackRow>();
  if (!row) fail(404, "NOT_FOUND", "反馈不存在或已过期删除");
  const [attachments, replies] = await Promise.all([
    env.DB.prepare(
      "SELECT id,kind,mime,size FROM app_feedback_attachments WHERE feedback_id=? AND reply_id IS NULL ORDER BY position"
    )
      .bind(id)
      .all<AppFeedbackAttachment>(),
    repliesOf(env, [id]),
  ]);
  return {
    ...summaryDto(row),
    contact: row.contact,
    context: parseContext(row.context_json),
    note: row.note,
    revision: row.revision,
    attachments: attachments.results,
    publicStatus: row.public_status,
    publicUpdatedAt: row.public_updated_at,
    replies: replies.get(id) ?? [],
    updatedAt: row.updated_at,
  };
}

/** 改内部状态的 UPDATE：对外状态只在实际变化时连同 public_updated_at 一起刷新；ignored 不动对外状态。 */
function statusUpdate(
  env: Env,
  id: string,
  revision: number,
  now: string,
  status: AppFeedbackStatus | null,
  note: string | null,
  touchPublic = false
) {
  const next = status ? publicOf(status) : null;
  return env.DB.prepare(
    `UPDATE app_feedback SET status=COALESCE(?,status),note=COALESCE(?,note),
      public_updated_at=CASE WHEN ?=1 OR (? IS NOT NULL AND ?<>public_status) THEN ? ELSE public_updated_at END,
      public_status=COALESCE(?,public_status),
      revision=revision+1,updated_at=? WHERE id=? AND revision=?`
  ).bind(status, note, touchPublic ? 1 : 0, next, next, now, next, now, id, revision);
}

async function update(request: Request, env: Env, id: string) {
  const input = await body(request);
  if (
    !Number.isSafeInteger(input.revision) ||
    (input.status !== undefined && !STATUSES.includes(input.status as AppFeedbackStatus)) ||
    (input.note !== undefined &&
      (typeof input.note !== "string" || input.note.length > LIMITS.note)) ||
    (input.status === undefined && input.note === undefined)
  )
    fail(400, "INVALID_INPUT", `请提供有效状态或不超过${LIMITS.note}字的备注`);
  const result = await statusUpdate(
    env,
    id,
    input.revision as number,
    new Date().toISOString(),
    (input.status as AppFeedbackStatus | undefined) ?? null,
    (input.note as string | undefined) ?? null
  ).run();
  if (!result.meta.changes) {
    await detail(env, id);
    fail(409, "REVISION_CONFLICT", "这条反馈刚被更新过，请刷新后重试");
  }
  return json(await detail(env, id));
}

async function staffReply(request: Request, env: Env, id: string) {
  const input = await body(request);
  const text = typeof input.body === "string" ? input.body.trim() : "";
  const status = input.status as AppFeedbackStatus | undefined;
  const requests = input.requests ?? [];
  if (
    !text ||
    text.length > LIMITS.reply ||
    !Number.isSafeInteger(input.revision) ||
    typeof input.clientRequestId !== "string" ||
    !REQUEST_ID.test(input.clientRequestId) ||
    (status !== undefined && !STATUSES.includes(status)) ||
    !Array.isArray(requests) ||
    requests.some(kind => !ATTACHMENT_KINDS.includes(kind)) ||
    new Set(requests).size !== requests.length ||
    (requests.length > 0 && status !== "waiting_user")
  )
    fail(400, "INVALID_INPUT", `回复需要1至${LIMITS.reply}字，请求补充项只能配合等待补充状态`);
  const clientRequestId = input.clientRequestId as string;
  const previous = await env.DB.prepare(
    "SELECT * FROM app_feedback_replies WHERE feedback_id=? AND author='staff' AND client_request_id=?"
  )
    .bind(id, clientRequestId)
    .first<ReplyRow>();
  if (previous) {
    if (previous.body !== text) fail(409, "REVISION_CONFLICT", "请求ID已经用于另一条回复");
    return json(await detail(env, id));
  }
  await detail(env, id);
  const now = new Date().toISOString();
  const replyId = crypto.randomUUID();
  // 先改反馈（revision 乐观锁），回复只在改成功后插入，两者同事务
  const [changed] = await env.DB.batch([
    statusUpdate(env, id, input.revision as number, now, status ?? null, null, true),
    env.DB.prepare(
      `INSERT INTO app_feedback_replies(id,feedback_id,author,body,requests_json,client_request_id,created_at)
      SELECT ?,?,'staff',?,?,?,? WHERE EXISTS(SELECT 1 FROM app_feedback WHERE id=? AND revision=? AND updated_at=?)`
    ).bind(
      replyId,
      id,
      text,
      JSON.stringify(requests),
      clientRequestId,
      now,
      id,
      (input.revision as number) + 1,
      now
    ),
  ]);
  if (!changed.meta.changes) fail(409, "REVISION_CONFLICT", "这条反馈刚被更新过，请刷新后重试");
  return json(await detail(env, id));
}

async function attachment(env: Env, feedbackId: string, attachmentId: string) {
  const row = await env.DB.prepare(
    "SELECT * FROM app_feedback_attachments WHERE id=? AND feedback_id=?"
  )
    .bind(attachmentId, feedbackId)
    .first<AttachmentRow>();
  const object = row ? await env.FEEDBACK.get(row.object_key) : null;
  if (!row || !object) return fail(404, "NOT_FOUND", "附件不存在或已过期删除");
  const name = `feedback-${feedbackId.slice(0, 8)}-${row.kind}`;
  return new Response(await object.arrayBuffer(), {
    headers: {
      "Content-Type": row.mime,
      // 附件来自匿名用户：沙箱化，图片之外一律按下载处理
      "Content-Security-Policy": "sandbox",
      "Content-Disposition":
        row.kind === "image"
          ? "inline"
          : `attachment; filename="${name}.${row.kind === "perf" ? "json" : "log"}.gz"`,
    },
  });
}

export async function appFeedbackModerationRoute(
  request: Request,
  env: Env,
  reviewer: string,
  path: string
) {
  if (path !== PREFIX && !path.startsWith(PREFIX + "/")) return null;
  if (!isReviewer(env, reviewer)) fail(403, "FORBIDDEN", "只有管理员可以查看用户反馈");
  if (path === PREFIX && request.method === "GET") return list(env, new URL(request.url));
  const reply = /^\/([\w-]{1,80})\/replies$/.exec(path.slice(PREFIX.length));
  if (reply && request.method === "POST") return staffReply(request, env, reply[1]);
  const match = /^\/([\w-]{1,80})(?:\/attachments\/([\w-]{1,80}))?$/.exec(
    path.slice(PREFIX.length)
  );
  if (match && !match[2] && request.method === "GET") return json(await detail(env, match[1]));
  if (match && !match[2] && request.method === "PATCH") return update(request, env, match[1]);
  if (match?.[2] && request.method === "GET") return attachment(env, match[1], match[2]);
  return fail(404, "NOT_FOUND", "接口不存在");
}

/** 定时清理：清理过期的额度计数。反馈记录和附件永久保留。 */
export async function cleanAppFeedback(env: Env) {
  // 只清理额度计数，不删除反馈记录和附件
  const today = new Date().toISOString().slice(0, 10);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM app_feedback_ip_limits WHERE day<?").bind(today),
    env.DB.prepare("DELETE FROM app_feedback_daily_bytes WHERE day<?").bind(today),
  ]);
}
