import {
  SHARE_LIMITS,
  SHARE_RESOURCE_SCHEME,
  type AdminActor,
  type AdminAuditEntry,
  type AdminLimits,
  type AdminReportFilter,
  type AdminReportGroup,
  type AdminShareDetail,
  type AdminShareFilter,
  type AdminShareRow,
  type AdminSpaceDetail,
  type ReportReason,
  type ShareAdminApi,
} from "../contracts";
import { totalCap } from "./prepare";
import { REPORT_REASONS } from "./public";
import { fail, newId, type Env } from "./platform";
import type { RevisionManifest } from "./snapshot";
import { forgetStatus } from "./status";
import { spaceUsage, sweepUnheld } from "./usage";

const PAGE = 50;

function actorName(actor: AdminActor) {
  if (
    !actor ||
    typeof actor.githubId !== "string" ||
    !actor.githubId ||
    typeof actor.login !== "string" ||
    !actor.login
  )
    fail(401, "UNAUTHENTICATED", "缺少管理员身份");
  return actor.login;
}
function reason(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 500)
    fail(400, "INVALID_INPUT", "必须填写处置原因");
  return value.trim();
}
const encodeCursor = (at: number, id: string) => btoa(JSON.stringify([at, id]));
function decodeCursor(cursor: string | undefined): [number, string] | [null, null] {
  if (!cursor) return [null, null];
  try {
    const value = JSON.parse(atob(cursor));
    if (typeof value?.[0] === "number" && typeof value?.[1] === "string") return value;
  } catch {
    /* 落到参数错误 */
  }
  return fail(400, "INVALID_INPUT", "cursor 无效");
}

function audit(
  env: Env,
  actor: AdminActor,
  action: AdminAuditEntry["action"],
  target: string,
  why: string,
  note: string | null = null
) {
  return env.DB.prepare(
    "INSERT INTO audit(id,at,actor,actor_github_id,action,target,reason,note) VALUES(?,?,?,?,?,?,?,?)"
  ).bind(newId(), Date.now(), actorName(actor), actor.githubId, action, target, why, note);
}

const ROW_SELECT = `SELECT s.id, s.title, s.content_type, s.space_id, s.author_state, s.moderation_state, s.updated_at, s.revision,
  s.created_at, s.created_by_device, s.updated_by_device, s.current_revision_id, sp.state AS space_state,
  (SELECT COUNT(*) FROM shares x WHERE x.space_id=s.space_id) AS space_share_count,
  (SELECT COUNT(*) FROM reports r WHERE r.share_id=s.id AND r.state='open') AS open_reports,
  (SELECT r.reason FROM reports r WHERE r.share_id=s.id AND r.state='open' GROUP BY r.reason ORDER BY COUNT(*) DESC, MAX(r.created_at) DESC LIMIT 1) AS top_reason
  FROM shares s JOIN spaces sp ON sp.id=s.space_id`;

interface Row {
  id: string;
  title: string;
  content_type: AdminShareRow["contentType"];
  space_id: string;
  author_state: AdminShareRow["authorState"];
  moderation_state: AdminShareRow["moderation"];
  updated_at: number;
  revision: number;
  created_at: number;
  created_by_device: string;
  updated_by_device: string;
  current_revision_id: string | null;
  space_state: string;
  space_share_count: number;
  open_reports: number;
  top_reason: ReportReason | null;
}

const toRow = (row: Row): AdminShareRow => ({
  shareId: row.id,
  title: row.title,
  contentType: row.content_type,
  spaceId: row.space_id,
  spaceShareCount: row.space_share_count,
  authorState: row.author_state,
  moderation: row.moderation_state,
  spaceState: row.space_state === "banned" ? "banned" : "active",
  publiclyVisible:
    row.author_state === "active" &&
    row.moderation_state === "allowed" &&
    row.space_state === "active",
  updatedAt: row.updated_at,
  openReports: row.open_reports,
  topReportReason: row.top_reason,
});

export async function listShares(env: Env, actor: AdminActor, filter: AdminShareFilter) {
  actorName(actor);
  const where: string[] = [];
  const args: unknown[] = [];
  const query = filter.query?.trim();
  if (query) {
    const fromUrl = query.match(/^https?:\/\/[^/]+\/([A-Za-z0-9_-]+)\/?$/)?.[1];
    if (fromUrl) {
      where.push("s.id=?");
      args.push(fromUrl);
    } else {
      where.push("(s.id=? OR s.space_id=? OR s.title LIKE ? ESCAPE '\\')");
      args.push(query, query, `%${query.replace(/[\\%_]/g, "\\$&")}%`);
    }
  }
  if (filter.state === "public")
    where.push("s.author_state='active' AND s.moderation_state='allowed' AND sp.state='active'");
  if (filter.state === "disabled") where.push("s.moderation_state='disabled'");
  if (filter.state === "cancelled") where.push("s.author_state='cancelled'");
  if (filter.reported)
    where.push("EXISTS(SELECT 1 FROM reports r WHERE r.share_id=s.id AND r.state='open')");
  if (typeof filter.updatedAfter === "number")
    (where.push("s.updated_at>?"), args.push(filter.updatedAfter));
  if (filter.spaceId) (where.push("s.space_id=?"), args.push(filter.spaceId));
  const [at, id] = decodeCursor(filter.cursor);
  if (at !== null)
    (where.push("(s.updated_at<? OR (s.updated_at=? AND s.id<?))"), args.push(at, at, id));
  const { results } = await env.DB.prepare(
    `${ROW_SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY s.updated_at DESC, s.id DESC LIMIT ${PAGE + 1}`
  )
    .bind(...args)
    .all<Row>();
  const page = results.slice(0, PAGE);
  const last = page.at(-1);
  return {
    rows: page.map(toRow),
    nextCursor: results.length > PAGE && last ? encodeCursor(last.updated_at, last.id) : null,
  };
}

type PreviewItem = AdminShareDetail["preview"][number];
interface Node {
  type?: unknown;
  text?: unknown;
  children?: unknown;
  [field: string]: unknown;
}

/** 受控预览：只取纯文本段落与图片/插件占位，从不返回 HTML 或可执行内容。 */
export function previewSnapshot(content: unknown[], manifest: RevisionManifest): PreviewItem[] {
  const pluginTypes = new Map(
    manifest.plugins.flatMap(plugin => plugin.nodeTypes.map(type => [type, plugin.id] as const))
  );
  const sizes = new Map(manifest.resources.map(item => [item.sha256, item.size]));
  const items: PreviewItem[] = [];
  const textOf = (node: Node): string =>
    typeof node.text === "string"
      ? node.text
      : Array.isArray(node.children)
        ? node.children.map(child => textOf(child as Node)).join("")
        : "";
  const imageOf = (node: Node) => {
    for (const value of Object.values(node))
      if (typeof value === "string" && value.startsWith(SHARE_RESOURCE_SCHEME))
        return value.slice(SHARE_RESOURCE_SCHEME.length);
    return null;
  };
  const visit = (node: Node, depth: number) => {
    if (items.length >= 300 || depth > 20 || !node || typeof node !== "object") return;
    if (typeof node.type === "string" && pluginTypes.has(node.type))
      return void items.push({ kind: "plugin", label: pluginTypes.get(node.type)! });
    const image = imageOf(node);
    if (image) {
      const label = [node.alt, node.caption, node.title].find(
        value => typeof value === "string" && value
      ) as string | undefined;
      return void items.push({
        kind: "image",
        label: label ?? "图片",
        bytes: sizes.get(image) ?? 0,
      });
    }
    const children = Array.isArray(node.children) ? (node.children as Node[]) : [];
    const hasBlocks = children.some(
      child =>
        Array.isArray(child?.children) &&
        (child.children as Node[]).some(inner => Array.isArray(inner?.children))
    );
    if (hasBlocks) return children.forEach(child => visit(child, depth + 1));
    const text = textOf(node).trim();
    if (text) items.push({ kind: "text", text: text.slice(0, 2000) });
  };
  for (const node of content) visit(node as Node, 0);
  return items;
}

async function auditRows(env: Env, target: string | null, cursor?: string) {
  const [at, id] = decodeCursor(cursor);
  const { results } = await env.DB.prepare(
    `SELECT id, at, actor, action, target, reason, note FROM audit WHERE (?1 IS NULL OR target=?1)
     AND (?2 IS NULL OR at<?2 OR (at=?2 AND id<?3)) ORDER BY at DESC, id DESC LIMIT ${PAGE + 1}`
  )
    .bind(target, at, id)
    .all<AdminAuditEntry>();
  const page = results.slice(0, PAGE);
  const last = page.at(-1);
  return {
    rows: page,
    nextCursor: results.length > PAGE && last ? encodeCursor(last.at, last.id) : null,
  };
}

export async function getShare(
  env: Env,
  actor: AdminActor,
  shareId: string
): Promise<AdminShareDetail | null> {
  actorName(actor);
  const row = await env.DB.prepare(`${ROW_SELECT} WHERE s.id=?`).bind(shareId).first<Row>();
  if (!row) return null;
  const revision = row.current_revision_id
    ? await env.DB.prepare("SELECT manifest_json, snapshot_object_id FROM revisions WHERE id=?")
        .bind(row.current_revision_id)
        .first<{ manifest_json: string; snapshot_object_id: string }>()
    : null;
  const manifest: RevisionManifest = revision
    ? JSON.parse(revision.manifest_json)
    : { resources: [], contentStyles: [], plugins: [] };
  const snapshot = revision
    ? await env.DB.prepare(
        "SELECT r2_key, size FROM objects WHERE id=? AND state IN ('stored','reclaiming')"
      )
        .bind(revision.snapshot_object_id)
        .first<{ r2_key: string; size: number }>()
    : null;
  let preview: PreviewItem[] = [];
  if (snapshot) {
    const object = await env.OBJECTS.get(snapshot.r2_key);
    if (object)
      preview = previewSnapshot(
        (JSON.parse(await object.text()).content as unknown[]) ?? [],
        manifest
      );
  }
  const images = manifest.resources.filter(item => item.mediaType.startsWith("image/"));
  const { results: reports } = await env.DB.prepare(
    "SELECT id, reason, note, created_at AS createdAt FROM reports WHERE share_id=? ORDER BY created_at DESC LIMIT 50"
  )
    .bind(shareId)
    .all<AdminShareDetail["reports"][number]>();
  return {
    ...toRow(row),
    revision: row.revision,
    createdAt: row.created_at,
    createdByDevice: row.created_by_device,
    updatedByDevice: row.updated_by_device,
    spaceUsage: await spaceUsage(env.DB, row.space_id),
    resources: {
      snapshotBytes: snapshot?.size ?? 0,
      images: images.length,
      imageBytes: images.reduce((sum, item) => sum + item.size, 0),
      customPlugins: manifest.plugins.filter(plugin => plugin.source === "custom").length,
    },
    preview,
    reports,
    audit: (await auditRows(env, shareId)).rows,
  };
}

async function requireShare(env: Env, actor: AdminActor, shareId: string) {
  const detail = await getShare(env, actor, shareId);
  if (!detail) fail(404, "NOT_FOUND", "分享不存在");
  return detail;
}

/** 停用只写运营状态与审计；作者更新不能解除，复核材料按期限保留。 */
export async function disableShare(
  env: Env,
  actor: AdminActor,
  input: { shareId: string; reason: string; note?: string; keepReviewMaterial: boolean }
) {
  const why = reason(input.reason);
  const share = await requireShare(env, actor, input.shareId);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE shares SET moderation_state='disabled', moderation_reason=?, moderation_at=? WHERE id=?"
    ).bind(why, now, share.shareId),
    env.DB.prepare(
      "UPDATE reports SET state='resolved', resolved_at=? WHERE share_id=? AND state='open'"
    ).bind(now, share.shareId),
    ...(input.keepReviewMaterial
      ? [
          env.DB.prepare(
            `INSERT INTO holdings(object_id,holder_kind,holder_id,expires_at)
             SELECT DISTINCT h.object_id,'review',?,? FROM holdings h JOIN revisions r ON r.id=h.holder_id
             WHERE r.share_id=? AND h.holder_kind IN ('revision','retained')
             ON CONFLICT(object_id,holder_kind,holder_id) DO UPDATE SET expires_at=excluded.expires_at`
          ).bind(share.shareId, now + SHARE_LIMITS.reviewRetentionMs, share.shareId),
        ]
      : []),
    audit(env, actor, "disable_share", share.shareId, why, input.note?.slice(0, 2000) || null),
  ]);
  await forgetStatus(share.shareId);
  return requireShare(env, actor, share.shareId);
}

/** 恢复只恢复运营许可：作者已取消或空间仍封禁时依旧不公开。 */
export async function restoreShare(
  env: Env,
  actor: AdminActor,
  input: { shareId: string; reason: string }
) {
  const why = reason(input.reason);
  const share = await requireShare(env, actor, input.shareId);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE shares SET moderation_state='allowed', moderation_reason=?, moderation_at=? WHERE id=?"
    ).bind(why, now, share.shareId),
    env.DB.prepare("DELETE FROM holdings WHERE holder_kind='review' AND holder_id=?").bind(
      share.shareId
    ),
    sweepUnheld(env.DB, share.spaceId, now),
    audit(env, actor, "restore_share", share.shareId, why),
  ]);
  await forgetStatus(share.shareId);
  return requireShare(env, actor, share.shareId);
}

export async function listReports(env: Env, actor: AdminActor, input: AdminReportFilter) {
  actorName(actor);
  if (!["open", "resolved", "dismissed"].includes(input.state))
    fail(400, "INVALID_INPUT", "state 无效");
  if (input.reason !== undefined && !REPORT_REASONS.has(input.reason))
    fail(400, "INVALID_INPUT", "reason 无效");
  const [at, id] = decodeCursor(input.cursor);
  const { results } = await env.DB.prepare(
    `SELECT g.share_id AS shareId, s.title, COALESCE(s.author_state,'cancelled') AS authorState, g.count, g.latest_at AS latestAt,
       (SELECT note FROM reports r WHERE r.share_id=g.share_id AND r.state=?1 AND r.note IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS latestNote,
       (SELECT reason FROM reports r WHERE r.share_id=g.share_id AND r.state=?1 GROUP BY reason ORDER BY COUNT(*) DESC, MAX(created_at) DESC LIMIT 1) AS topReason
     FROM (SELECT share_id, COUNT(*) AS count, MAX(created_at) AS latest_at FROM reports WHERE state=?1 GROUP BY share_id
       HAVING ?4 IS NULL OR SUM(reason=?4)>0) g
     LEFT JOIN shares s ON s.id=g.share_id
     WHERE (?2 IS NULL OR g.latest_at<?2 OR (g.latest_at=?2 AND g.share_id<?3))
     ORDER BY g.latest_at DESC, g.share_id DESC LIMIT ${PAGE + 1}`
  )
    .bind(input.state, at, id, input.reason ?? null)
    .all<AdminReportGroup>();
  const page = results.slice(0, PAGE);
  const last = page.at(-1);
  return {
    rows: page,
    nextCursor: results.length > PAGE && last ? encodeCursor(last.latestAt, last.shareId) : null,
  };
}

export async function dismissReports(
  env: Env,
  actor: AdminActor,
  input: { shareId: string; reason: string }
) {
  const why = reason(input.reason);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE reports SET state='dismissed', resolved_at=? WHERE share_id=? AND state='open'"
    ).bind(Date.now(), input.shareId),
    audit(env, actor, "dismiss_reports", input.shareId, why),
  ]);
}

export async function getSpace(
  env: Env,
  actor: AdminActor,
  spaceId: string
): Promise<AdminSpaceDetail | null> {
  actorName(actor);
  const space = await env.DB.prepare(
    "SELECT id, state, created_at FROM spaces WHERE id=? AND state<>'merged'"
  )
    .bind(spaceId)
    .first<{ id: string; state: "active" | "banned"; created_at: number }>();
  if (!space) return null;
  const { results } = await env.DB.prepare(
    `SELECT g.device_id AS deviceId, MIN(g.granted_at) AS firstGrantedAt, d.last_used_at AS lastUsedAt, d.restricted
     FROM grants g JOIN devices d ON d.id=g.device_id WHERE g.space_id=? GROUP BY g.device_id ORDER BY firstGrantedAt`
  )
    .bind(space.id)
    .all<{
      deviceId: string;
      firstGrantedAt: number;
      lastUsedAt: number | null;
      restricted: number;
    }>();
  const shareCount = await env.DB.prepare("SELECT COUNT(*) AS n FROM shares WHERE space_id=?")
    .bind(space.id)
    .first<number>("n");
  return {
    spaceId: space.id,
    state: space.state,
    createdAt: space.created_at,
    usage: await spaceUsage(env.DB, space.id),
    shareCount: shareCount ?? 0,
    devices: results.map(row => ({ ...row, restricted: Boolean(row.restricted) })),
  };
}

async function requireSpaceDetail(env: Env, actor: AdminActor, spaceId: string) {
  const detail = await getSpace(env, actor, spaceId);
  if (!detail) fail(404, "NOT_FOUND", "分享空间不存在");
  return detail;
}

async function forgetSpaceShares(env: Env, spaceId: string) {
  const { results } = await env.DB.prepare("SELECT id FROM shares WHERE space_id=?")
    .bind(spaceId)
    .all<{ id: string }>();
  await Promise.all(results.map(row => forgetStatus(row.id)));
}

export async function banSpace(
  env: Env,
  actor: AdminActor,
  input: { spaceId: string; reason: string; disableShares: boolean; restrictDevices: boolean }
) {
  const why = reason(input.reason);
  const space = await requireSpaceDetail(env, actor, input.spaceId);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE spaces SET state='banned', updated_at=? WHERE id=?").bind(
      now,
      space.spaceId
    ),
    audit(env, actor, "ban_space", space.spaceId, why),
    ...(input.disableShares
      ? [
          env.DB.prepare(
            "UPDATE shares SET moderation_state='disabled', moderation_reason=?, moderation_at=? WHERE space_id=? AND moderation_state='allowed'"
          ).bind(why, now, space.spaceId),
        ]
      : []),
    ...(input.restrictDevices
      ? [
          env.DB.prepare(
            "UPDATE devices SET restricted=1 WHERE id IN (SELECT device_id FROM grants WHERE space_id=?)"
          ).bind(space.spaceId),
          audit(env, actor, "restrict_devices", space.spaceId, why),
        ]
      : []),
  ]);
  await forgetSpaceShares(env, space.spaceId);
  return requireSpaceDetail(env, actor, space.spaceId);
}

/** 解除封禁不恢复被停用的分享，也不解除设备限制；需逐项另行处置。 */
export async function unbanSpace(
  env: Env,
  actor: AdminActor,
  input: { spaceId: string; reason: string }
) {
  const why = reason(input.reason);
  const space = await requireSpaceDetail(env, actor, input.spaceId);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE spaces SET state='active', updated_at=? WHERE id=? AND state='banned'"
    ).bind(Date.now(), space.spaceId),
    audit(env, actor, "unban_space", space.spaceId, why),
  ]);
  await forgetSpaceShares(env, space.spaceId);
  return requireSpaceDetail(env, actor, space.spaceId);
}

export async function getLimits(env: Env, actor: AdminActor): Promise<AdminLimits> {
  actorName(actor);
  const row = await env.DB.prepare(
    "SELECT (SELECT value FROM settings WHERE key='uploads_paused') AS paused, (SELECT COALESCE(SUM(size),0) FROM objects WHERE state<>'pending') AS stored"
  ).first<{ paused: string; stored: number }>();
  return {
    uploadsPaused: row?.paused === "1",
    limits: SHARE_LIMITS,
    totalStoredBytes: row?.stored ?? 0,
    totalStorageCapBytes: totalCap(env),
  };
}

export async function setUploadsPaused(
  env: Env,
  actor: AdminActor,
  input: { paused: boolean; reason: string }
) {
  const why = reason(input.reason);
  await env.DB.batch([
    env.DB.prepare("UPDATE settings SET value=?, updated_at=? WHERE key='uploads_paused'").bind(
      input.paused ? "1" : "0",
      Date.now()
    ),
    audit(env, actor, input.paused ? "pause_uploads" : "resume_uploads", "uploads", why),
  ]);
  return getLimits(env, actor);
}

/** 运营方法集合；由 WorkerEntrypoint 包装后只经服务绑定暴露。 */
export function adminApi(env: Env): ShareAdminApi {
  return {
    listShares: (actor, filter) => listShares(env, actor, filter ?? {}),
    getShare: (actor, shareId) => getShare(env, actor, shareId),
    disableShare: (actor, input) => disableShare(env, actor, input),
    restoreShare: (actor, input) => restoreShare(env, actor, input),
    listReports: (actor, input) => listReports(env, actor, input),
    dismissReports: (actor, input) => dismissReports(env, actor, input),
    getSpace: (actor, spaceId) => getSpace(env, actor, spaceId),
    banSpace: (actor, input) => banSpace(env, actor, input),
    unbanSpace: (actor, input) => unbanSpace(env, actor, input),
    listAudit: (actor, input) => (
      actorName(actor),
      auditRows(env, input?.target ?? null, input?.cursor)
    ),
    getLimits: actor => getLimits(env, actor),
    setUploadsPaused: (actor, input) => setUploadsPaused(env, actor, input),
  };
}
