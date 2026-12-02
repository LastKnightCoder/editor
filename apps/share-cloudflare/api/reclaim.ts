import { deleteStaging, expirePublishes } from "./publish-store";
import type { Env } from "./platform";
import { sweepUnheld } from "./usage";

const BATCH = 100;
/** 删除阶段卡住（R2 删除失败或进程中断）的对象在此之后重新认领重试。 */
const STALE_CLAIM_MS = 15 * 60_000;

/**
 * 认领条件与"新发布附加持有"互斥：认领要求无任何持有、无进行中发布声明该摘要；
 * 认领时代次 +1，删行时按代次校验，期间被重新上传的同摘要对象会换新键与新代次而不被误删。
 */
const CLAIM = `UPDATE objects SET state='deleting', generation=generation+1, claimed_at=?1
  WHERE id=?2 AND (
    (state='reclaiming' AND reclaim_after<=?1) OR (state='deleting' AND claimed_at<=?1-${STALE_CLAIM_MS})
  )
  AND generation=?3
  AND NOT EXISTS(SELECT 1 FROM holdings h WHERE h.object_id=objects.id)
  AND NOT EXISTS(SELECT 1 FROM publishes p WHERE p.space_id=objects.space_id AND p.state='pending' AND instr(p.declared_shas, objects.sha256)>0)`;

/** 逐个原子认领并删除；认领失败（仍有持有、宽限期未到、已被别处认领）的对象原样跳过。 */
async function reclaimIds(env: Env, ids: string[], now: number) {
  let deleted = 0;
  for (const id of ids) {
    const row = await env.DB.prepare("SELECT r2_key, generation FROM objects WHERE id=?")
      .bind(id)
      .first<{ r2_key: string; generation: number }>();
    if (!row) continue;
    const claimed = await env.DB.prepare(CLAIM).bind(now, id, row.generation).run();
    if (!claimed.meta.changes) continue;
    try {
      await env.OBJECTS.delete(row.r2_key);
    } catch {
      continue;
    }
    // 删行即结算：用量由对象行派生，只会减少一次。
    const removed = await env.DB.prepare(
      "DELETE FROM objects WHERE id=? AND generation=? AND state='deleting'"
    )
      .bind(id, row.generation + 1)
      .run();
    deleted += removed.meta.changes;
  }
  return deleted;
}

export async function reclaimObjects(env: Env, now: number) {
  const { results } = await env.DB.prepare(
    `SELECT id FROM objects WHERE (state='reclaiming' AND reclaim_after<=?1) OR (state='deleting' AND claimed_at<=?1-${STALE_CLAIM_MS}) LIMIT ${BATCH}`
  )
    .bind(now)
    .all<{ id: string }>();
  return reclaimIds(
    env,
    results.map(row => row.id),
    now
  );
}

/** 作者取消后对本次解除持有的对象做一次小批量检查；超出批量或未到宽限期的留给定时任务补扫。 */
export async function reclaimReleased(env: Env, ids: string[], now = Date.now()) {
  return reclaimIds(env, ids.slice(0, BATCH), now);
}

/** 定时维护：过期发布、上一版快照、复核保留到期后释放持有，再回收无持有对象。 */
export async function maintenance(env: Env, now = Date.now()) {
  await expirePublishes(env, null, now);
  const { results: stale } = await env.DB.prepare(
    "SELECT id FROM publishes WHERE state IN ('expired','failed','cancelled') AND finished_at<=? AND finished_at>? LIMIT 50"
  )
    .bind(now, now - 2 * 86_400_000)
    .all<{ id: string }>();
  for (const { id } of stale) await deleteStaging(env, id);
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM holdings WHERE holder_kind='retained' AND holder_id IN (SELECT id FROM revisions WHERE state='retained' AND retain_until<=?)"
    ).bind(now),
    env.DB.prepare(
      "UPDATE revisions SET state='released' WHERE state='retained' AND retain_until<=?"
    ).bind(now),
    env.DB.prepare("DELETE FROM holdings WHERE holder_kind='review' AND expires_at<=?").bind(now),
    sweepUnheld(env.DB, null, now),
    env.DB.prepare(
      "UPDATE pairings SET state='expired' WHERE state='pending' AND expires_at<=?"
    ).bind(now),
    env.DB.prepare("DELETE FROM rate_counters WHERE window_start<?").bind(
      Math.floor(now / 86_400_000) - 2
    ),
  ]);
  return reclaimObjects(env, now);
}
