import type { ContentNode, PublishedCommon, PublishedData } from "@tau/plugins/publish-data";
import type { PublicShareUnavailable, ReportReason, ShareSnapshot } from "../contracts";
import { centerFile, centerKey, centerReleaseVisible, normalizePluginPath } from "./center";
import {
  HttpError,
  body,
  enforceLimit,
  errorResponse,
  fail,
  json,
  newId,
  statusCache,
  text,
  type Env,
} from "./platform";
import { rewriteResources, type RevisionManifest } from "./snapshot";
import { shareStatus, type ShareStatus } from "./status";

type PublishedPluginRender = NonNullable<PublishedCommon["pluginRenderers"]>[number];

const UNAVAILABLE = {
  not_found: [404, "NOT_FOUND", "分享不存在"],
  cancelled: [410, "SHARE_CANCELLED", "作者已取消分享"],
  disabled: [451, "SHARE_DISABLED", "该分享已被平台停用"],
  unavailable: [503, "SERVICE_UNAVAILABLE", "分享暂时无法访问"],
} as const;

function unavailable(status: Exclude<ShareStatus["status"], "ok">): never {
  const [code, error, message] = UNAVAILABLE[status];
  throw new HttpError(code, error, message, { status } satisfies PublicShareUnavailable);
}

/** 可见性判定可缓存；当前修订每次现读，更新后资源归属立即切换。 */
async function visible(env: Env, shareId: string) {
  const status = await shareStatus(env, shareId);
  if (status.status !== "ok") unavailable(status.status);
  const revisionId = await env.DB.prepare(
    "SELECT current_revision_id FROM shares WHERE id=? AND author_state='active'"
  )
    .bind(shareId)
    .first<string>("current_revision_id");
  if (!revisionId) unavailable("cancelled");
  return { ...status, revisionId };
}

async function revision(env: Env, revisionId: string) {
  const row = await env.DB.prepare(
    "SELECT manifest_json, snapshot_object_id, created_at FROM revisions WHERE id=?"
  )
    .bind(revisionId)
    .first<{ manifest_json: string; snapshot_object_id: string; created_at: number }>();
  if (!row) unavailable("unavailable");
  return {
    manifest: JSON.parse(row.manifest_json) as RevisionManifest,
    snapshotObjectId: row.snapshot_object_id,
    createdAt: row.created_at,
  };
}

/** 读取不可变字节：Worker 已校验状态与归属后，才命中内部字节缓存或 R2。 */
async function readBytes(env: Env, key: string) {
  const cache = statusCache();
  const cacheKey = `https://share-bytes.internal/${key}`;
  const hit = await cache?.match(cacheKey);
  if (hit) return hit.arrayBuffer();
  const object = await env.OBJECTS.get(key);
  if (!object) unavailable("unavailable");
  const bytes = await object.arrayBuffer();
  await cache?.put(
    cacheKey,
    new Response(bytes, { headers: { "Cache-Control": "max-age=31536000, immutable" } })
  );
  return bytes;
}

function bytesResponse(request: Request, bytes: ArrayBuffer, mediaType: string, sha256: string) {
  const etag = `"${sha256}"`;
  // 浏览器每次回到 Worker 校验状态，命中 ETag 时只返回 304。
  const headers = new Headers({
    "Cache-Control": "private, no-cache",
    ETag: etag,
    "Content-Type": mediaType,
  });
  if (mediaType === "image/svg+xml")
    headers.set(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
  if (request.headers.get("If-None-Match") === etag)
    return new Response(null, { status: 304, headers });
  return new Response(bytes, { headers });
}

function publishedData(
  shareId: string,
  snapshot: ShareSnapshot,
  manifest: RevisionManifest,
  publishTime: number
): PublishedData {
  const base = `/api/v1/public/shares/${shareId}`;
  const pluginRenderers = manifest.plugins.map((plugin): PublishedPluginRender => {
    const root =
      plugin.source === "center"
        ? `${base}/p/center/${plugin.id}/${plugin.version}/${plugin.mainSha256}/`
        : `${base}/p/custom/${plugin.filesSha256}/`;
    const entry = plugin.source === "center" ? plugin.manifest.main : plugin.entry;
    const styles = plugin.source === "center" ? plugin.manifest.styles : plugin.styles;
    return {
      runtimeVersion: 1,
      manifest: plugin.manifest as unknown as PublishedPluginRender["manifest"],
      entry: root + entry,
      ...(styles ? { styles: root + styles } : {}),
      nodeTypes: plugin.nodeTypes,
    };
  });
  const common = {
    version: 1 as const,
    key: shareId,
    pluginRenderers,
    contentStyles: manifest.contentStyles.map(sha => ({
      href: `${base}/r/${sha}`,
      integrity: sha,
    })),
  };
  const content = snapshot.content as ContentNode[];
  const time = { createTime: snapshot.createdAt, updateTime: publishTime };
  switch (snapshot.contentType) {
    case "card":
      return {
        ...common,
        meta: { type: "card", publishTime },
        content: { id: 0, content, tags: [], ...time },
      };
    case "article":
      return {
        ...common,
        meta: { type: "article", publishTime },
        content: { id: 0, title: snapshot.title, author: "", content, tags: [], ...time },
      };
    default:
      return {
        ...common,
        meta: { type: "doc", publishTime },
        content: { id: 0, projectId: 0, title: snapshot.title, content, breadcrumb: [], ...time },
      };
  }
}

async function readShare(env: Env, shareId: string): Promise<Response> {
  const status = await visible(env, shareId);
  const { manifest, snapshotObjectId, createdAt } = await revision(env, status.revisionId);
  const object = await env.DB.prepare("SELECT r2_key FROM objects WHERE id=? AND state='stored'")
    .bind(snapshotObjectId)
    .first<string>("r2_key");
  if (!object) unavailable("unavailable");
  const raw = new TextDecoder().decode(await readBytes(env, object));
  return json(
    publishedData(shareId, JSON.parse(rewriteResources(raw, shareId)), manifest, createdAt)
  );
}

async function readResource(
  env: Env,
  request: Request,
  shareId: string,
  sha: string
): Promise<Response> {
  const status = await visible(env, shareId);
  const row = await env.DB.prepare(
    `SELECT o.r2_key, o.media_type FROM holdings h JOIN objects o ON o.id=h.object_id
     WHERE h.holder_kind='revision' AND h.holder_id=? AND o.sha256=? AND o.kind IN ('image','style') AND o.state='stored'`
  )
    .bind(status.revisionId, sha)
    .first<{ r2_key: string; media_type: string }>();
  if (!row) fail(404, "NOT_FOUND", "该分享没有这个资源");
  return bytesResponse(request, await readBytes(env, row.r2_key), row.media_type, sha);
}

async function readPlugin(
  env: Env,
  request: Request,
  shareId: string,
  rest: string[]
): Promise<Response> {
  const status = await visible(env, shareId);
  const { manifest } = await revision(env, status.revisionId);
  const [kind, ...tail] = rest;
  if (kind === "center" && tail.length >= 4) {
    const [id, version, mainSha256, ...parts] = tail;
    const path = normalizePluginPath(parts) ?? fail(400, "INVALID_INPUT", "插件文件路径无效");
    const plugin = manifest.plugins.find(
      item =>
        item.source === "center" &&
        item.id === id &&
        item.version === version &&
        item.mainSha256 === mainSha256
    );
    const file = plugin ? await centerFile(env, id, version, mainSha256, path) : null;
    if (file) {
      if (!(await centerReleaseVisible(env, id, version)))
        fail(404, "NOT_FOUND", "该插件发行已下架");
      return bytesResponse(
        request,
        await readBytes(env, centerKey(id, version, mainSha256, path)),
        file.mediaType,
        file.sha256
      );
    }
  }
  if (kind === "custom" && tail.length >= 2) {
    const [filesSha256, ...parts] = tail;
    const path = normalizePluginPath(parts) ?? fail(400, "INVALID_INPUT", "插件文件路径无效");
    const plugin = manifest.plugins.find(
      item => item.source === "custom" && item.filesSha256 === filesSha256
    );
    const file =
      plugin?.source === "custom" ? plugin.files.find(item => item.path === path) : undefined;
    if (file) {
      const key = await env.DB.prepare(
        `SELECT o.r2_key FROM holdings h JOIN objects o ON o.id=h.object_id
         WHERE h.holder_kind='revision' AND h.holder_id=? AND o.sha256=? AND o.kind='plugin' AND o.state='stored'`
      )
        .bind(status.revisionId, file.sha256)
        .first<string>("r2_key");
      if (key)
        return bytesResponse(request, await readBytes(env, key), file.mediaType, file.sha256);
    }
  }
  return fail(404, "NOT_FOUND", "该分享没有这个插件文件");
}

export const REPORT_REASONS = new Set<ReportReason>(["copyright", "illegal", "spam", "other"]);

async function report(request: Request, env: Env): Promise<Response> {
  await enforceLimit(request, env.REPORT_LIMITER, "report");
  const input = await body(request, 8_000);
  const shareId = text(input.shareId, "shareId", 64);
  if (!REPORT_REASONS.has(input.reason as ReportReason)) fail(400, "INVALID_INPUT", "举报原因无效");
  const note = input.note === undefined ? null : text(input.note, "note", 2000, 0);
  const contact = input.contact === undefined ? null : text(input.contact, "contact", 200, 0);
  if (!(await env.DB.prepare("SELECT 1 AS ok FROM shares WHERE id=?").bind(shareId).first("ok")))
    fail(404, "NOT_FOUND", "分享不存在");
  await env.DB.prepare(
    "INSERT INTO reports(id,share_id,reason,note,contact,state,created_at) VALUES(?,?,?,?,?,'open',?)"
  )
    .bind(newId(), shareId, input.reason, note || null, contact || null, Date.now())
    .run();
  return json({ ok: true }, 201);
}

/** /api/v1/public/*：公开读取与举报，无需设备凭据，不设置 Cookie。 */
export async function publicRoute(
  request: Request,
  env: Env,
  segments: string[]
): Promise<Response | null> {
  if (segments[0] !== "public") return null;
  try {
    if (segments[1] === "reports" && segments.length === 2 && request.method === "POST")
      return await report(request, env);
    if (
      segments[1] !== "shares" ||
      !segments[2] ||
      (request.method !== "GET" && request.method !== "HEAD")
    )
      return null;
    await enforceLimit(request, env.READ_LIMITER, "read");
    const shareId = segments[2];
    if (segments.length === 3) return await readShare(env, shareId);
    if (segments[3] === "r" && segments.length === 5 && /^[a-f0-9]{64}$/.test(segments[4]))
      return await readResource(env, request, shareId, segments[4]);
    if (segments[3] === "p") return await readPlugin(env, request, shareId, segments.slice(4));
    return null;
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    throw error;
  }
}
