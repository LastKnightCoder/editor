import type {
  AuthorState,
  ListSharesResponse,
  ModerationState,
  ShareContentType,
  ShareSourceKind,
  ShareSummary,
} from "../contracts";
import { requireSpace, type Device } from "./auth";
import { shareUrl } from "./commit";
import { body, fail, integer, json, type BackgroundTasks, type Env } from "./platform";
import { reclaimReleased } from "./reclaim";
import { forgetStatus } from "./status";
import { spaceUsage, sweepUnheld } from "./usage";

const PAGE = 100;

interface ShareRow {
  id: string;
  content_type: ShareContentType;
  title: string;
  source_kind: ShareSourceKind;
  source_id: string;
  entity_id: string;
  revision: number;
  author_state: AuthorState;
  moderation_state: ModerationState;
  moderation_reason: string | null;
  moderation_at: number | null;
  created_at: number;
  published_at: number;
  updated_by_device: string;
  device_name: string | null;
  exclusive_bytes: number;
  shared_count: number;
  reclaiming: number;
}

/** 其他仍公开分享的当前修订也持有该对象（去重口径的"共用"）。 */
const SHARED_ELSEWHERE = `EXISTS(SELECT 1 FROM holdings h2 JOIN revisions r2 ON r2.id=h2.holder_id
  WHERE h2.object_id=h.object_id AND h2.holder_kind='revision' AND r2.share_id<>s.id)`;

export async function listShares(
  env: Env,
  device: Device,
  spaceIdParam: string,
  cursorParam: string | null
): Promise<Response> {
  const space = await requireSpace(env, spaceIdParam, device);
  let cursor: [number, string] | null = null;
  if (cursorParam) {
    try {
      const parsed = JSON.parse(atob(cursorParam));
      if (typeof parsed?.[0] === "number" && typeof parsed?.[1] === "string") cursor = parsed;
    } catch {
      /* 无效游标按参数错误处理 */
    }
    if (!cursor) fail(400, "INVALID_INPUT", "cursor 无效");
  }
  const { results } = await env.DB.prepare(
    `SELECT s.*, d.name AS device_name,
      COALESCE((SELECT SUM(CASE WHEN ${SHARED_ELSEWHERE} THEN 0 ELSE o.size END) FROM holdings h JOIN objects o ON o.id=h.object_id
        WHERE h.holder_kind='revision' AND h.holder_id=s.current_revision_id AND s.author_state='active'),0) AS exclusive_bytes,
      COALESCE((SELECT SUM(CASE WHEN ${SHARED_ELSEWHERE} THEN 1 ELSE 0 END) FROM holdings h
        WHERE h.holder_kind='revision' AND h.holder_id=s.current_revision_id AND s.author_state='active'),0) AS shared_count,
      (s.author_state='cancelled' AND EXISTS(SELECT 1 FROM objects o WHERE o.id IN (SELECT value FROM json_each(COALESCE(s.cancelled_objects,'[]')))
        AND o.state IN ('reclaiming','deleting'))) AS reclaiming
     FROM shares s LEFT JOIN devices d ON d.id=s.updated_by_device
     WHERE s.space_id=? AND (?2 IS NULL OR s.created_at<?2 OR (s.created_at=?2 AND s.id<?3))
     ORDER BY s.created_at DESC, s.id DESC LIMIT ?4`
  )
    .bind(space.id, cursor?.[0] ?? null, cursor?.[1] ?? null, PAGE + 1)
    .all<ShareRow>();
  const page = results.slice(0, PAGE);
  const shares = page.map((row): ShareSummary => ({
    shareId: row.id,
    url: shareUrl(env, row.id),
    contentType: row.content_type,
    title: row.title,
    source: { kind: row.source_kind, sourceId: row.source_id, entityId: row.entity_id },
    revision: row.revision,
    authorState: row.author_state,
    moderation: {
      state: row.moderation_state,
      reason: row.moderation_reason,
      at: row.moderation_at,
    },
    reclaiming: Boolean(row.reclaiming),
    createdAt: row.created_at,
    publishedAt: row.published_at,
    publishedByDevice: { deviceId: row.updated_by_device, name: row.device_name ?? "" },
    exclusiveBytes: row.exclusive_bytes,
    sharedResourceCount: row.shared_count,
  }));
  const last = page.at(-1);
  return json<ListSharesResponse>({
    shares,
    usage: await spaceUsage(env.DB, space.id),
    nextCursor:
      results.length > PAGE && last ? btoa(JSON.stringify([last.created_at, last.id])) : null,
  });
}

/**
 * POST /api/v1/spaces/:spaceId/shares/:shareId/cancel
 * 幂等：已取消直接返回；取消后释放全部正常持有（复核保留除外），不可由迟到提交恢复。
 * 释放的对象随即做一次回收检查（仍按宽限期与原子认领），定时维护补扫其余。
 */
export async function cancelShare(
  request: Request,
  env: Env,
  device: Device,
  spaceIdParam: string,
  shareId: string,
  tasks?: BackgroundTasks
): Promise<Response> {
  const observedRevision = integer(
    (await body(request, 4_000)).observedRevision,
    "observedRevision",
    1,
    Number.MAX_SAFE_INTEGER
  );
  const space = await requireSpace(env, spaceIdParam, device);
  const share = await env.DB.prepare(
    "SELECT revision, author_state FROM shares WHERE id=? AND space_id=?"
  )
    .bind(shareId, space.id)
    .first<{ revision: number; author_state: AuthorState }>();
  if (!share) fail(404, "NOT_FOUND", "分享不存在");
  if (share.author_state === "active") {
    if (share.revision !== observedRevision)
      fail(409, "REVISION_CONFLICT", "分享已在别处更新，请刷新后再取消", {
        shareId,
        revision: share.revision,
      });
    const now = Date.now();
    const holders = "SELECT id FROM revisions WHERE share_id=?";
    const [cancelled] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE shares SET author_state='cancelled', cancelled_at=?, updated_at=?, updated_by_device=?,
          cancelled_objects=(SELECT json_group_array(DISTINCT object_id) FROM holdings WHERE holder_kind IN ('revision','retained') AND holder_id IN (${holders}))
         WHERE id=? AND author_state='active' AND revision=?`
      ).bind(now, now, device.id, shareId, shareId, observedRevision),
      env.DB.prepare(
        `DELETE FROM holdings WHERE holder_kind IN ('revision','retained') AND holder_id IN (${holders})
         AND EXISTS(SELECT 1 FROM shares WHERE id=? AND author_state='cancelled')`
      ).bind(shareId, shareId),
      env.DB.prepare(
        "UPDATE revisions SET state='released' WHERE share_id=? AND state IN ('current','retained') AND EXISTS(SELECT 1 FROM shares WHERE id=? AND author_state='cancelled')"
      ).bind(shareId, shareId),
      sweepUnheld(env.DB, space.id, now),
    ]);
    if (!cancelled.meta.changes) {
      const current = await env.DB.prepare("SELECT revision, author_state FROM shares WHERE id=?")
        .bind(shareId)
        .first<{ revision: number; author_state: string }>();
      if (current?.author_state === "active")
        fail(409, "REVISION_CONFLICT", "分享已在别处更新，请刷新后再取消", {
          shareId,
          revision: current.revision,
        });
    }
    await forgetStatus(shareId);
    if (cancelled.meta.changes) {
      const released = await env.DB.prepare("SELECT cancelled_objects FROM shares WHERE id=?")
        .bind(shareId)
        .first<string>("cancelled_objects");
      // 回收失败不影响已生效的取消，定时维护会补扫。
      const check = reclaimReleased(env, JSON.parse(released ?? "[]") as string[], now).catch(
        error =>
          console.error({
            event: "share_cancel_reclaim_failed",
            shareId,
            message: error instanceof Error ? error.message : String(error),
          })
      );
      // 有执行上下文时不阻塞响应；测试与本地直调时同步完成。
      if (tasks) tasks.waitUntil(check);
      else await check;
    }
  }
  return json({
    shareId,
    authorState: "cancelled" as const,
    usage: await spaceUsage(env.DB, space.id),
  });
}
