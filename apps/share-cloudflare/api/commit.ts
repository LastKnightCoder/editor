import {
  SHARE_LIMITS,
  type OperationStatus,
  type ShareErrorCode,
  type ShareReceipt,
} from "../contracts";
import { GRANTED, assertCanPublish, requireSpace, resolveSpace, type Device } from "./auth";
import {
  finishPublish,
  loadPublish,
  parseDeclared,
  parsePlugins,
  parseRequest,
  type PublishRow,
} from "./publish-store";
import {
  Guards,
  HttpError,
  fail,
  guardedBatch,
  json,
  newId,
  sha256Hex,
  type Env,
} from "./platform";
import { validateSnapshot } from "./snapshot";
import { USED_SQL, spaceUsage, sweepUnheld } from "./usage";
import { forgetStatus } from "./status";

export const shareUrl = (env: Env, shareId: string) => `${env.PUBLIC_ORIGIN}/${shareId}`;

/** 回执在提交批次内写入；用量在批次后补写一次，此后重复请求原样返回。 */
async function finalReceipt(env: Env, publish: PublishRow): Promise<ShareReceipt> {
  const receipt = JSON.parse(publish.receipt_json!) as ShareReceipt;
  if (receipt.usage) return receipt;
  const space = await resolveSpace(env, publish.space_id);
  receipt.usage = await spaceUsage(env.DB, space?.id ?? publish.space_id);
  await env.DB.prepare(
    "UPDATE publishes SET receipt_json=? WHERE id=? AND json_extract(receipt_json,'$.usage') IS NULL"
  )
    .bind(JSON.stringify(receipt), publish.id)
    .run();
  return JSON.parse((await loadPublish(env, publish.id))!.receipt_json!);
}

async function failPublish(env: Env, publish: PublishRow, error: HttpError): Promise<never> {
  await finishPublish(env, publish, "failed", { code: error.code, message: error.message });
  throw error;
}

/** 提交前与断言失败后共用的条件检查，按用户可理解的原因抛错。 */
async function checkShare(env: Env, publish: PublishRow) {
  const request = parseRequest(publish);
  if (publish.is_new) {
    const existing = await env.DB.prepare(
      "SELECT id, revision FROM shares WHERE source_kind=? AND source_id=? AND entity_id=? AND author_state='active'"
    )
      .bind(request.source.kind, request.source.sourceId, request.source.entityId)
      .first<{ id: string; revision: number }>();
    if (existing)
      fail(409, "REVISION_CONFLICT", "该笔记已有分享，请更新原链接", {
        shareId: existing.id,
        revision: existing.revision,
      });
    return null;
  }
  const share = await env.DB.prepare(
    "SELECT revision, author_state, moderation_state, current_revision_id FROM shares WHERE id=?"
  )
    .bind(publish.share_id)
    .first<{
      revision: number;
      author_state: string;
      moderation_state: string;
      current_revision_id: string;
    }>();
  if (!share) fail(404, "NOT_FOUND", "分享不存在");
  if (share.author_state === "cancelled") fail(410, "SHARE_CANCELLED", "该分享已取消，不能再更新");
  if (share.moderation_state === "disabled") fail(403, "SHARE_DISABLED", "该分享已被平台停用");
  if (share.revision !== publish.base_revision)
    fail(409, "REVISION_CONFLICT", "分享已在别处更新", {
      shareId: publish.share_id,
      revision: share.revision,
    });
  return share;
}

async function presentObjects(env: Env, publish: PublishRow, shas: string[]) {
  const { results } = await env.DB.prepare(
    `SELECT o.sha256, o.r2_key FROM objects o JOIN holdings h ON h.object_id=o.id AND h.holder_kind='publish' AND h.holder_id=?
     WHERE o.space_id=? AND o.state IN ('stored','reclaiming') AND o.sha256 IN (SELECT value FROM json_each(?))`
  )
    .bind(publish.id, publish.space_id, JSON.stringify(shas))
    .all<{ sha256: string; r2_key: string }>();
  return new Map(results.map(row => [row.sha256, row.r2_key]));
}

const SETTLEMENT_ERRORS = new Set<ShareErrorCode>([
  "SHARE_CANCELLED",
  "SHARE_DISABLED",
  "REVISION_CONFLICT",
  "NOT_FOUND",
]);

/** POST /api/v1/publishes/:publishId/commit：复验后在单个批次内切换修订、写持有差集并结算预占。 */
export async function commitPublish(
  env: Env,
  device: Device,
  publishId: string
): Promise<Response> {
  const publish = await loadPublish(env, publishId);
  if (!publish) fail(404, "NOT_FOUND", "发布任务不存在");
  const space = await requireSpace(env, publish.space_id, device);
  if (publish.state === "committed") return json(await finalReceipt(env, publish));
  if (publish.state !== "pending")
    fail(410, "PUBLISH_EXPIRED", "发布任务已结束", { state: publish.state });
  const now = Date.now();
  if (publish.expires_at <= now) {
    await finishPublish(env, publish, "expired", {
      code: "PUBLISH_EXPIRED",
      message: "发布任务已过期",
    });
    fail(410, "PUBLISH_EXPIRED", "发布任务已过期");
  }
  assertCanPublish(space, device);
  let share: Awaited<ReturnType<typeof checkShare>>;
  try {
    share = await checkShare(env, publish);
  } catch (error) {
    if (error instanceof HttpError && SETTLEMENT_ERRORS.has(error.code))
      await failPublish(env, publish, error);
    throw error;
  }
  const request = parseRequest(publish);
  const declared = parseDeclared(publish);
  const snapshotKey = (await presentObjects(env, publish, [request.snapshotSha256])).get(
    request.snapshotSha256
  );
  if (!snapshotKey)
    fail(409, "INVALID_INPUT", "正文快照尚未上传", { missing: [request.snapshotSha256] });
  const stored = await env.OBJECTS.get(snapshotKey);
  if (!stored) fail(503, "SERVICE_UNAVAILABLE", "暂时无法读取正文快照，请重试");
  const raw = await stored.text();
  if (sha256Hex(raw) !== request.snapshotSha256)
    fail(503, "SERVICE_UNAVAILABLE", "正文快照校验失败，请重试");
  let validated: ReturnType<typeof validateSnapshot>;
  try {
    validated = validateSnapshot(raw, request, declared, parsePlugins(publish));
  } catch (error) {
    if (error instanceof HttpError) await failPublish(env, publish, error);
    throw error;
  }
  const present = await presentObjects(env, publish, validated.required);
  const missing = validated.required.filter(sha => !present.has(sha));
  if (missing.length) fail(409, "INVALID_INPUT", "还有对象未上传", { missing });
  const usedBefore = (await spaceUsage(env.DB, space.id)).usedBytes;
  const revisionId = newId();
  const number = share ? share.revision + 1 : 1;
  const receipt: Omit<ShareReceipt, "usage"> = {
    operationId: publish.operation_id,
    shareId: publish.share_id,
    url: shareUrl(env, publish.share_id),
    revision: number,
    publishedAt: now,
  };
  const required = JSON.stringify(validated.required);
  const db = env.DB;
  const guards = new Guards(db);
  const previous = share?.current_revision_id ?? null;
  const shareStatements = share
    ? [
        guards.check(
          "EXISTS(SELECT 1 FROM shares WHERE id=? AND revision=? AND author_state='active' AND moderation_state='allowed' AND current_revision_id=?)",
          publish.share_id,
          publish.base_revision,
          previous
        ),
        db
          .prepare(
            "UPDATE shares SET revision=?, title=?, content_type=?, current_revision_id=?, published_at=?, updated_at=?, updated_by_device=? WHERE id=?"
          )
          .bind(
            number,
            request.title,
            request.contentType,
            revisionId,
            now,
            now,
            device.id,
            publish.share_id
          ),
        // 上一版只保留快照，更早的保留版本立即释放；其余引用按差集解除。
        db
          .prepare("UPDATE revisions SET state='released' WHERE share_id=? AND state='retained'")
          .bind(publish.share_id),
        db
          .prepare(
            "DELETE FROM holdings WHERE holder_kind='retained' AND holder_id IN (SELECT id FROM revisions WHERE share_id=? AND state='released')"
          )
          .bind(publish.share_id),
        db
          .prepare(
            "DELETE FROM holdings WHERE holder_kind='revision' AND holder_id=? AND object_id<>(SELECT snapshot_object_id FROM revisions WHERE id=?)"
          )
          .bind(previous, previous),
        db
          .prepare(
            "UPDATE holdings SET holder_kind='retained' WHERE holder_kind='revision' AND holder_id=?"
          )
          .bind(previous),
        db
          .prepare("UPDATE revisions SET state='retained', retain_until=? WHERE id=?")
          .bind(now + SHARE_LIMITS.previousRevisionRetentionMs, previous),
      ]
    : [
        db
          .prepare(
            `INSERT INTO shares(id,space_id,content_type,title,source_kind,source_id,entity_id,revision,current_revision_id,created_at,published_at,updated_at,created_by_device,updated_by_device)
           VALUES(?,?,?,?,?,?,?,1,?,?,?,?,?,?)`
          )
          .bind(
            publish.share_id,
            space.id,
            request.contentType,
            request.title,
            request.source.kind,
            request.source.sourceId,
            request.source.entityId,
            revisionId,
            now,
            now,
            now,
            device.id,
            device.id
          ),
      ];
  await guardedBatch(
    db,
    guards,
    [
      guards.check(
        "EXISTS(SELECT 1 FROM publishes WHERE id=? AND state='pending' AND expires_at>?)",
        publish.id,
        now
      ),
      guards.check(
        `(SELECT state FROM spaces WHERE id=?)='active' AND ${GRANTED} AND NOT EXISTS(SELECT 1 FROM devices WHERE id=? AND restricted=1)`,
        space.id,
        space.id,
        device.id,
        device.id
      ),
      guards.check(
        `(SELECT COUNT(*) FROM objects o WHERE o.space_id=? AND o.state IN ('stored','reclaiming') AND o.sha256 IN (SELECT value FROM json_each(?))
          AND EXISTS(SELECT 1 FROM holdings h WHERE h.object_id=o.id AND h.holder_kind='publish' AND h.holder_id=?))=?`,
        space.id,
        required,
        publish.id,
        validated.required.length
      ),
      ...shareStatements,
      db
        .prepare(
          `INSERT INTO revisions(id,share_id,number,snapshot_object_id,snapshot_sha256,manifest_json,state,created_at,device_id)
         VALUES(?,?,?,(SELECT id FROM objects WHERE space_id=? AND sha256=?),?,?,'current',?,?)`
        )
        .bind(
          revisionId,
          publish.share_id,
          number,
          space.id,
          request.snapshotSha256,
          request.snapshotSha256,
          JSON.stringify(validated.manifest),
          now,
          device.id
        ),
      db
        .prepare(
          `INSERT INTO holdings(object_id,holder_kind,holder_id) SELECT id,'revision',? FROM objects
         WHERE space_id=? AND sha256 IN (SELECT value FROM json_each(?))`
        )
        .bind(revisionId, space.id, required),
      db
        .prepare("DELETE FROM holdings WHERE holder_kind='publish' AND holder_id=?")
        .bind(publish.id),
      // 复用了待回收对象：重新被持有即取消回收。
      db
        .prepare(
          "UPDATE objects SET state='stored', reclaim_after=NULL WHERE state='reclaiming' AND id IN (SELECT object_id FROM holdings WHERE holder_kind='revision' AND holder_id=?)"
        )
        .bind(revisionId),
      sweepUnheld(db, space.id, now),
      db
        .prepare("UPDATE publishes SET state='committed', receipt_json=?, finished_at=? WHERE id=?")
        .bind(JSON.stringify(receipt), now, publish.id),
      // 提交后有效用量不得超额；已超额的空间（合并所致）只允许不增长的更新。
      guards.check(
        `${USED_SQL} <= ? OR ${USED_SQL} <= ?`,
        space.id,
        SHARE_LIMITS.spaceQuotaBytes,
        space.id,
        usedBefore
      ),
    ],
    async () => {
      const current = (await loadPublish(env, publish.id))!;
      if (current.state === "committed")
        return fail(409, "INVALID_INPUT", "该操作已提交，请重试获取回执");
      if (current.state !== "pending" || current.expires_at <= Date.now())
        return fail(410, "PUBLISH_EXPIRED", "发布任务已过期");
      try {
        await checkShare(env, current);
      } catch (error) {
        if (error instanceof HttpError && SETTLEMENT_ERRORS.has(error.code))
          await failPublish(env, current, error);
        throw error;
      }
      const missingNow = validated.required.filter(sha => !present.has(sha));
      if (missingNow.length)
        return fail(409, "INVALID_INPUT", "还有对象未上传", { missing: missingNow });
      const usage = await spaceUsage(env.DB, space.id);
      return failPublish(
        env,
        current,
        new HttpError(409, "QUOTA_EXCEEDED", "提交后将超过空间额度", {
          requiredBytes: current.reserved_bytes,
          availableBytes: Math.max(0, usage.quotaBytes - usage.usedBytes),
          usage,
        })
      );
    }
  );
  await forgetStatus(publish.share_id);
  return json(await finalReceipt(env, (await loadPublish(env, publish.id))!));
}

export async function operationStatus(
  env: Env,
  device: Device,
  operationId: string
): Promise<Response> {
  const publish = await env.DB.prepare("SELECT * FROM publishes WHERE operation_id=?")
    .bind(operationId)
    .first<PublishRow>();
  if (!publish) fail(404, "NOT_FOUND", "操作不存在");
  await requireSpace(env, publish.space_id, device);
  const expired = publish.state === "pending" && publish.expires_at <= Date.now();
  const status: OperationStatus = {
    operationId,
    state: expired ? "expired" : publish.state,
    ...(publish.state === "committed" ? { receipt: await finalReceipt(env, publish) } : {}),
    ...(publish.error_json ? { error: JSON.parse(publish.error_json) } : {}),
  };
  return json(status);
}

/** DELETE /api/v1/publishes/:publishId：用户停止，释放预占；已结束的任务原样返回状态。 */
export async function stopPublish(env: Env, device: Device, publishId: string): Promise<Response> {
  const publish = await loadPublish(env, publishId);
  if (!publish) fail(404, "NOT_FOUND", "发布任务不存在");
  await requireSpace(env, publish.space_id, device);
  if (publish.state === "pending")
    await finishPublish(env, publish, "cancelled", {
      code: "INVALID_INPUT",
      message: "用户已停止发布",
    });
  return operationStatus(env, device, publish.operation_id);
}
