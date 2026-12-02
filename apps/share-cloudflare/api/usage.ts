import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { SHARE_LIMITS, type SpaceUsage } from "../contracts";

/**
 * 用量全部由对象状态与持有关系派生，不维护易漂移的计数器：
 * - used：被当前修订或复核保留持有的已存对象；
 * - reclaiming：待回收/删除中的对象，以及只剩上一版快照持有、或暂无持有的已存对象；
 * - reserved：进行中发布的预占（其已上传对象只计入预占，不重复计入其他项）。
 */
export const HELD_EFFECTIVE = `EXISTS(SELECT 1 FROM holdings h WHERE h.object_id=o.id AND h.holder_kind IN ('revision','review'))`;
const HELD_BY_PUBLISH = `EXISTS(SELECT 1 FROM holdings h WHERE h.object_id=o.id AND h.holder_kind='publish')`;
export const USED_CASE = `o.state='stored' AND ${HELD_EFFECTIVE}`;
const RECLAIMING_CASE = `o.state IN ('reclaiming','deleting') OR (o.state='stored' AND NOT ${HELD_EFFECTIVE} AND NOT ${HELD_BY_PUBLISH})`;

/** 已提交有效用量的 SQL 表达式（参数：spaceId）。 */
export const USED_SQL = `(SELECT COALESCE(SUM(o.size),0) FROM objects o WHERE o.space_id=? AND ${USED_CASE})`;
/** 物理账本：有效 + 待回收 + 预占（参数：spaceId, spaceId, spaceId）。 */
export const PHYSICAL_SQL = `(${USED_SQL} + (SELECT COALESCE(SUM(o.size),0) FROM objects o WHERE o.space_id=? AND (${RECLAIMING_CASE})) + (SELECT COALESCE(SUM(reserved_bytes),0) FROM publishes WHERE space_id=? AND state='pending'))`;

/** 全站物理账本：已落库对象（上传中的计入预占）+ 全部进行中发布的预占；无参数。 */
export const GLOBAL_PHYSICAL_SQL = `((SELECT COALESCE(SUM(size),0) FROM objects WHERE state<>'pending') + (SELECT COALESCE(SUM(reserved_bytes),0) FROM publishes WHERE state='pending'))`;

export async function spaceUsage(db: D1Database, spaceId: string): Promise<SpaceUsage> {
  const row = await db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN ${USED_CASE} THEN o.size END),0) AS used,
        COALESCE(SUM(CASE WHEN ${RECLAIMING_CASE} THEN o.size END),0) AS reclaiming,
        COALESCE(SUM(CASE WHEN ${USED_CASE} AND o.kind IN ('snapshot','style') THEN o.size END),0) AS snapshots,
        COALESCE(SUM(CASE WHEN ${USED_CASE} AND o.kind='image' THEN o.size END),0) AS images,
        COALESCE(SUM(CASE WHEN ${USED_CASE} AND o.kind='plugin' THEN o.size END),0) AS plugins,
        (SELECT COALESCE(SUM(reserved_bytes),0) FROM publishes WHERE space_id=?1 AND state='pending') AS reserved
      FROM objects o WHERE o.space_id=?1`
    )
    .bind(spaceId)
    .first<
      Record<"used" | "reclaiming" | "snapshots" | "images" | "plugins" | "reserved", number>
    >();
  const used = row?.used ?? 0;
  return {
    quotaBytes: SHARE_LIMITS.spaceQuotaBytes,
    usedBytes: used,
    reservedBytes: row?.reserved ?? 0,
    reclaimingBytes: row?.reclaiming ?? 0,
    breakdown: {
      snapshots: row?.snapshots ?? 0,
      images: row?.images ?? 0,
      customPlugins: row?.plugins ?? 0,
    },
    overQuota: used > SHARE_LIMITS.spaceQuotaBytes,
  };
}

/** 失去全部持有的对象转入待回收，宽限期从此刻起算。 */
export function sweepUnheld(
  db: D1Database,
  spaceId: string | null,
  now: number
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE objects SET state='reclaiming', reclaim_after=? WHERE (?2 IS NULL OR space_id=?2) AND state IN ('stored','pending') AND NOT EXISTS(SELECT 1 FROM holdings h WHERE h.object_id=objects.id)`
    )
    .bind(now + SHARE_LIMITS.unreferencedGraceMs, spaceId);
}
