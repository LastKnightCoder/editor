import { SHARE_LIMITS, type PreparePublishResponse, type QuotaExceededDetails } from "../contracts";
import { assertCanPublish, requireSpace, uploadsPaused, type Device } from "./auth";
import { resolveCenterPlugin } from "./center";
import {
  customFilesSha256,
  declareObjects,
  parsePrepare,
  type ResolvedPlugin,
} from "./publish-input";
import {
  expirePublishes,
  missingObjects,
  parseDeclared,
  parseRequest,
  type PublishRow,
} from "./publish-store";
import { body, fail, json, newId, newShareId, type Env } from "./platform";
import { GLOBAL_PHYSICAL_SQL, PHYSICAL_SQL, spaceUsage } from "./usage";

const DEFAULT_TOTAL_CAP = 5_000_000_000;
export const totalCap = (env: Env) => Number(env.TOTAL_STORAGE_CAP_BYTES) || DEFAULT_TOTAL_CAP;

export async function prepareResponse(
  env: Env,
  publish: PublishRow
): Promise<PreparePublishResponse> {
  return {
    publishId: publish.id,
    missing: await missingObjects(env, publish),
    reservedBytes: publish.reserved_bytes,
    expiresAt: publish.expires_at,
    unresolvedPlugins: parseRequest(publish).unresolvedPlugins,
    usage: await spaceUsage(env.DB, publish.space_id),
  };
}

async function inProgress(env: Env, spaceId: string): Promise<never> {
  const row = await env.DB.prepare(
    "SELECT id, operation_id, expires_at FROM publishes WHERE space_id=? AND state='pending'"
  )
    .bind(spaceId)
    .first<{ id: string; operation_id: string; expires_at: number }>();
  return fail(
    409,
    "PUBLISH_IN_PROGRESS",
    "该空间已有进行中的发布",
    row
      ? { publishId: row.id, operationId: row.operation_id, expiresAt: row.expires_at }
      : undefined
  );
}

async function assertTotalCapacity(env: Env, requiredBytes: number) {
  const total = await env.DB.prepare(`SELECT ${GLOBAL_PHYSICAL_SQL} AS bytes`).first<number>(
    "bytes"
  );
  if ((total ?? 0) + requiredBytes > totalCap(env))
    fail(503, "UPLOADS_PAUSED", "平台存储暂时已满，请稍后再试");
}

async function quotaExceeded(env: Env, spaceId: string, requiredBytes: number): Promise<never> {
  const usage = await spaceUsage(env.DB, spaceId);
  const availableBytes = Math.max(0, usage.quotaBytes - usage.usedBytes - usage.reservedBytes);
  return fail(409, "QUOTA_EXCEEDED", "分享空间额度不足", {
    requiredBytes,
    availableBytes,
    usage,
  } satisfies QuotaExceededDetails);
}

/** 准备发布：授权与状态检查、插件核验、缺失对象计算，并以单条条件写入原子预占空间额度与全站上限。 */
export async function preparePublish(
  request: Request,
  env: Env,
  device: Device,
  spaceIdParam: string
): Promise<Response> {
  const input = parsePrepare(await body(request));
  const space = await requireSpace(env, spaceIdParam, device);
  assertCanPublish(space, device);
  if (await uploadsPaused(env)) fail(503, "UPLOADS_PAUSED", "平台暂停接收新的发布");
  const now = Date.now();
  const existing = await env.DB.prepare("SELECT * FROM publishes WHERE operation_id=?")
    .bind(input.operationId)
    .first<PublishRow>();
  if (existing) {
    if (existing.space_id === space.id && existing.state === "pending" && existing.expires_at > now)
      return json(await prepareResponse(env, existing));
    fail(409, "INVALID_INPUT", "该操作已结束，请查询操作结果", { state: existing.state });
  }
  await expirePublishes(env, space.id, now);
  const owns = await env.DB.prepare(
    "SELECT 1 AS ok FROM space_sources WHERE source_id=? AND space_id=?"
  )
    .bind(input.source.sourceId, space.id)
    .first("ok");
  if (!owns) fail(400, "INVALID_INPUT", "来源不属于该分享空间");
  const bySource = await env.DB.prepare(
    "SELECT id, revision FROM shares WHERE source_kind=? AND source_id=? AND entity_id=? AND author_state='active'"
  )
    .bind(input.source.kind, input.source.sourceId, input.source.entityId)
    .first<{ id: string; revision: number }>();
  let shareId: string;
  if (input.shareId === null) {
    if (bySource)
      fail(409, "REVISION_CONFLICT", "该笔记已有分享，请更新原链接", {
        shareId: bySource.id,
        revision: bySource.revision,
      });
    shareId = newShareId();
  } else {
    const share = await env.DB.prepare(
      "SELECT id, revision, author_state, moderation_state, source_kind, source_id, entity_id FROM shares WHERE id=? AND space_id=?"
    )
      .bind(input.shareId, space.id)
      .first<{
        id: string;
        revision: number;
        author_state: string;
        moderation_state: string;
        source_kind: string;
        source_id: string;
        entity_id: string;
      }>();
    if (!share) fail(404, "NOT_FOUND", "分享不存在");
    if (share.author_state === "cancelled")
      fail(410, "SHARE_CANCELLED", "该分享已取消，不能再更新");
    if (share.moderation_state === "disabled") fail(403, "SHARE_DISABLED", "该分享已被平台停用");
    if (
      share.source_kind !== input.source.kind ||
      share.source_id !== input.source.sourceId ||
      share.entity_id !== input.source.entityId
    )
      fail(409, "REVISION_CONFLICT", "分享与这篇笔记的来源不一致", {
        shareId: share.id,
        revision: share.revision,
      });
    if (share.revision !== input.baseRevision)
      fail(409, "REVISION_CONFLICT", "分享已在别处更新", {
        shareId: share.id,
        revision: share.revision,
      });
    shareId = share.id;
  }
  const plugins: ResolvedPlugin[] = [];
  const unresolvedPlugins: PreparePublishResponse["unresolvedPlugins"] = [];
  for (const item of input.plugins) {
    if (item.source === "custom") {
      const { manifest, ...rest } = item;
      const integrity = Object.fromEntries(item.files.map(file => [file.path, file.sha256]));
      plugins.push({
        ...rest,
        filesSha256: customFilesSha256(item.files),
        manifest: { ...(manifest as object), integrity },
      });
      continue;
    }
    const resolution = await resolveCenterPlugin(env, item);
    if (resolution.ok)
      plugins.push({
        source: "center",
        id: item.id,
        version: item.version,
        mainSha256: item.mainSha256,
        nodeTypes: item.nodeTypes,
        manifest: resolution.artifact.manifest,
      });
    else unresolvedPlugins.push({ id: item.id, version: item.version, reason: resolution.reason });
  }
  const declared = declareObjects(input, plugins);
  const shas = [...declared.keys()];
  const { results: existingObjects } = await env.DB.prepare(
    "SELECT sha256, size, state FROM objects WHERE space_id=? AND sha256 IN (SELECT value FROM json_each(?))"
  )
    .bind(space.id, JSON.stringify(shas))
    .all<{ sha256: string; size: number; state: string }>();
  const reusable = new Set<string>();
  for (const row of existingObjects) {
    if (row.size !== declared.get(row.sha256)!.size)
      fail(400, "DIGEST_MISMATCH", "声明大小与已存对象不一致", { sha256: row.sha256 });
    if (row.state === "stored" || row.state === "reclaiming") reusable.add(row.sha256);
  }
  const newBytes = shas
    .filter(sha => !reusable.has(sha))
    .reduce((sum, sha) => sum + declared.get(sha)!.size, 0);
  if (newBytes > SHARE_LIMITS.publishMaxNewBytes)
    fail(413, "LIMIT_EXCEEDED", "单次发布新增内容不能超过 5 MB", {
      requiredBytes: newBytes,
      limit: SHARE_LIMITS.publishMaxNewBytes,
    });
  await assertTotalCapacity(env, newBytes);
  const usage = await spaceUsage(env.DB, space.id);
  const { results: others } = await env.DB.prepare(
    `SELECT DISTINCT o.sha256, o.size FROM objects o JOIN holdings h ON h.object_id=o.id
     LEFT JOIN revisions r ON h.holder_kind='revision' AND r.id=h.holder_id
     WHERE o.space_id=? AND o.state='stored' AND ((h.holder_kind='revision' AND r.share_id<>?) OR h.holder_kind='review')`
  )
    .bind(space.id, shareId)
    .all<{ sha256: string; size: number }>();
  const otherShas = new Set(others.map(row => row.sha256));
  const projected =
    others.reduce((sum, row) => sum + row.size, 0) +
    shas.filter(sha => !otherShas.has(sha)).reduce((sum, sha) => sum + declared.get(sha)!.size, 0);
  // 超额空间（如合并后）只阻止增长：新版本不超过现有有效用量时仍可更新。
  if (projected > SHARE_LIMITS.spaceQuotaBytes && projected > usage.usedBytes)
    await quotaExceeded(env, space.id, newBytes);
  const publishId = newId();
  const expiresAt = now + SHARE_LIMITS.publishTtlMs;
  const requestRecord = {
    source: input.source,
    contentType: input.contentType,
    title: input.title,
    snapshotSha256: input.snapshot.sha256,
    unresolvedPlugins,
  };
  const declaredJson = JSON.stringify(Object.fromEntries(declared));
  const shasJson = JSON.stringify(shas);
  let inserted: number;
  try {
    const [insert] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO publishes(id,operation_id,space_id,share_id,is_new,base_revision,device_id,request_json,declared_json,declared_shas,plugins_json,reserved_bytes,expires_at,state,created_at)
         SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?
         WHERE (SELECT state FROM spaces WHERE id=?)='active'
           AND (SELECT value FROM settings WHERE key='uploads_paused')='0'
           AND NOT EXISTS(SELECT 1 FROM publishes WHERE space_id=? AND state='pending')
           AND ${PHYSICAL_SQL} + ? <= ?
           AND ${GLOBAL_PHYSICAL_SQL} + ? <= ?`
      ).bind(
        publishId,
        input.operationId,
        space.id,
        shareId,
        input.shareId === null ? 1 : 0,
        input.baseRevision,
        device.id,
        JSON.stringify(requestRecord),
        declaredJson,
        shasJson,
        JSON.stringify(plugins),
        newBytes,
        expiresAt,
        now,
        space.id,
        space.id,
        space.id,
        space.id,
        space.id,
        newBytes,
        SHARE_LIMITS.spaceQuotaBytes + SHARE_LIMITS.updateBufferBytes,
        newBytes,
        totalCap(env)
      ),
      // 复用的对象由本任务持有，回收任务认领时必须看不到持有者；正在删除的对象不复用，需重传。
      env.DB.prepare(
        `INSERT OR IGNORE INTO holdings(object_id,holder_kind,holder_id)
         SELECT o.id,'publish',? FROM objects o
         WHERE o.space_id=? AND o.state IN ('stored','reclaiming') AND o.sha256 IN (SELECT value FROM json_each(?))
           AND EXISTS(SELECT 1 FROM publishes WHERE id=? AND state='pending')`
      ).bind(publishId, space.id, shasJson, publishId),
    ]);
    inserted = insert.meta.changes;
  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed: publishes\.(space_id|operation_id)/.test(error.message)
    )
      return inProgress(env, space.id);
    throw error;
  }
  if (!inserted) {
    if (
      await env.DB.prepare("SELECT 1 AS ok FROM publishes WHERE space_id=? AND state='pending'")
        .bind(space.id)
        .first("ok")
    )
      await inProgress(env, space.id);
    if (await uploadsPaused(env)) fail(503, "UPLOADS_PAUSED", "平台暂停接收新的发布");
    const current = await requireSpace(env, space.id, device);
    assertCanPublish(current, device);
    await assertTotalCapacity(env, newBytes);
    await quotaExceeded(env, space.id, newBytes);
  }
  const publish = (await env.DB.prepare("SELECT * FROM publishes WHERE id=?")
    .bind(publishId)
    .first<PublishRow>())!;
  // 准备与批次之间被回收认领的对象会落入缺失清单；预占按真实缺失字节补足。
  const missing = await missingObjects(env, publish);
  const declaredMap = parseDeclared(publish);
  const missingBytes = missing.reduce((sum, sha) => sum + declaredMap[sha].size, 0);
  if (missingBytes > publish.reserved_bytes) {
    await env.DB.prepare("UPDATE publishes SET reserved_bytes=? WHERE id=?")
      .bind(missingBytes, publishId)
      .run();
    publish.reserved_bytes = missingBytes;
  }
  return json<PreparePublishResponse>(await prepareResponse(env, publish), 201);
}
