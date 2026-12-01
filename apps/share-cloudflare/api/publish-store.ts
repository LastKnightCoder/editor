import type { OperationState, ShareErrorCode } from "../contracts";
import type { Declared, ResolvedPlugin } from "./publish-input";
import type { Env } from "./platform";
import { sweepUnheld } from "./usage";

export interface PublishRow {
  id: string;
  operation_id: string;
  space_id: string;
  share_id: string;
  is_new: number;
  base_revision: number | null;
  device_id: string;
  request_json: string;
  declared_json: string;
  plugins_json: string;
  reserved_bytes: number;
  expires_at: number;
  state: OperationState;
  receipt_json: string | null;
  error_json: string | null;
  created_at: number;
}

export interface PublishRequestRecord {
  source: { kind: string; sourceId: string; entityId: string };
  contentType: string;
  title: string;
  snapshotSha256: string;
  unresolvedPlugins: { id: string; version: string; reason: string }[];
}

export const parseDeclared = (row: PublishRow): Record<string, Declared> =>
  JSON.parse(row.declared_json);
export const parsePlugins = (row: PublishRow): ResolvedPlugin[] => JSON.parse(row.plugins_json);
export const parseRequest = (row: PublishRow): PublishRequestRecord => JSON.parse(row.request_json);

export async function loadPublish(env: Env, id: string) {
  return env.DB.prepare("SELECT * FROM publishes WHERE id=?").bind(id).first<PublishRow>();
}

/** 仍需上传的对象：声明里尚未被本发布持有的摘要（含正在删除、需重传的对象）。 */
export async function missingObjects(env: Env, publish: PublishRow): Promise<string[]> {
  const declared = Object.keys(parseDeclared(publish));
  const { results } = await env.DB.prepare(
    `SELECT o.sha256 FROM objects o JOIN holdings h ON h.object_id=o.id AND h.holder_kind='publish' AND h.holder_id=?
     WHERE o.space_id=? AND o.state IN ('stored','reclaiming')`
  )
    .bind(publish.id, publish.space_id)
    .all<{ sha256: string }>();
  const held = new Set(results.map(row => row.sha256));
  return declared.filter(sha => !held.has(sha));
}

export async function deleteStaging(env: Env, publishId: string) {
  let cursor: string | undefined;
  do {
    const listed = await env.OBJECTS.list({ prefix: `staging/${publishId}/`, cursor });
    if (listed.objects.length) await env.OBJECTS.delete(listed.objects.map(object => object.key));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

/** 结束进行中的发布：释放预占与任务持有，失去持有的对象转入待回收，清理暂存。 */
export async function finishPublish(
  env: Env,
  publish: Pick<PublishRow, "id" | "space_id">,
  state: Exclude<OperationState, "pending" | "committed">,
  error?: { code: ShareErrorCode; message: string }
) {
  const now = Date.now();
  const [changed] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE publishes SET state=?, error_json=?, finished_at=? WHERE id=? AND state='pending'"
    ).bind(state, error ? JSON.stringify(error) : null, now, publish.id),
    env.DB.prepare("DELETE FROM holdings WHERE holder_kind='publish' AND holder_id=?").bind(
      publish.id
    ),
    sweepUnheld(env.DB, publish.space_id, now),
  ]);
  await deleteStaging(env, publish.id);
  return changed.meta.changes > 0;
}

/** 到期的进行中发布转为 expired；spaceId 为空时处理全站。 */
export async function expirePublishes(env: Env, spaceId: string | null, now: number) {
  const { results } = await env.DB.prepare(
    "SELECT id, space_id FROM publishes WHERE state='pending' AND expires_at<=? AND (?2 IS NULL OR space_id=?2) LIMIT 100"
  )
    .bind(now, spaceId)
    .all<{ id: string; space_id: string }>();
  for (const row of results)
    await finishPublish(env, row, "expired", {
      code: "PUBLISH_EXPIRED",
      message: "发布任务已过期",
    });
  return results.length;
}
