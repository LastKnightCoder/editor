import { SHARE_LIMITS, type PublicShareStatus } from "../contracts";
import { statusCache, type Env } from "./platform";

export interface ShareStatus {
  status: PublicShareStatus;
  shareId: string;
  spaceId?: string;
}

const cacheKey = (shareId: string) =>
  `https://share-status.internal/${encodeURIComponent(shareId)}`;

/** 三项状态合一：作者仍在分享、平台未停用、空间未封禁。 */
async function readStatus(env: Env, shareId: string): Promise<ShareStatus> {
  const row = await env.DB.prepare(
    `SELECT s.author_state, s.moderation_state, s.current_revision_id, s.space_id, sp.state AS space_state
     FROM shares s JOIN spaces sp ON sp.id=s.space_id WHERE s.id=?`
  )
    .bind(shareId)
    .first<{
      author_state: string;
      moderation_state: string;
      current_revision_id: string | null;
      space_id: string;
      space_state: string;
    }>();
  if (!row) return { status: "not_found", shareId };
  if (row.author_state === "cancelled") return { status: "cancelled", shareId };
  if (row.moderation_state === "disabled" || row.space_state === "banned")
    return { status: "disabled", shareId };
  if (!row.current_revision_id) return { status: "unavailable", shareId };
  return { status: "ok", shareId, spaceId: row.space_id };
}

/** 状态缓存最长 statusCacheSeconds 秒，即禁用最坏生效延迟。 */
export async function shareStatus(env: Env, shareId: string): Promise<ShareStatus> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(shareId)) return { status: "not_found", shareId };
  const cache = statusCache();
  const hit = await cache?.match(cacheKey(shareId));
  if (hit) return hit.json();
  const status = await readStatus(env, shareId);
  await cache?.put(
    cacheKey(shareId),
    Response.json(status, {
      headers: { "Cache-Control": `max-age=${SHARE_LIMITS.statusCacheSeconds}` },
    })
  );
  return status;
}

/** 状态变化后尽力清除本地缓存；其他节点在缓存期满后生效。 */
export async function forgetStatus(shareId: string) {
  await statusCache()?.delete(cacheKey(shareId));
}
