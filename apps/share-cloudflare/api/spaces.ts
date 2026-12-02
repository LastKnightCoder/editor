import { randomInt, timingSafeEqual } from "node:crypto";
import {
  SHARE_LIMITS,
  type ClaimSpaceResponse,
  type CreatePairingResponse,
  type LookupSpaceResponse,
  type MergeSpacesResponse,
  type PairingStatus,
  type PendingPairing,
  type SpaceDevice,
  type SpaceInfo,
} from "../contracts";
import { GRANTED, isGranted, requireSpace, resolveSpace, type Device } from "./auth";
import {
  Guards,
  OPERATION_ID,
  body,
  consumeCounter,
  enforceLimit,
  fail,
  guardedBatch,
  json,
  newId,
  text,
  type Env,
} from "./platform";
import { spaceUsage } from "./usage";

export async function spaceInfo(env: Env, spaceId: string): Promise<SpaceInfo> {
  const space = (await resolveSpace(env, spaceId))!;
  const { results } = await env.DB.prepare(
    "SELECT source_id FROM space_sources WHERE space_id=? ORDER BY added_at"
  )
    .bind(space.id)
    .all<{ source_id: string }>();
  return {
    spaceId: space.id,
    sourceIds: results.map(row => row.source_id),
    state: space.state === "banned" ? "banned" : "active",
    usage: await spaceUsage(env.DB, space.id),
  };
}

/** 资料库来源首次出现时建空间；source_id 主键保证并发首次发布落到同一空间。 */
export async function claimSpace(request: Request, env: Env, device: Device): Promise<Response> {
  const sourceId = text((await body(request, 4_000)).sourceId, "sourceId", 100);
  const lookup = () =>
    env.DB.prepare("SELECT space_id FROM space_sources WHERE source_id=?")
      .bind(sourceId)
      .first<string>("space_id");
  let spaceId = await lookup();
  let created = false;
  if (!spaceId) {
    if (device.restricted) fail(403, "FORBIDDEN", "该设备已被平台限制发布");
    const day = Math.floor(Date.now() / 86_400_000);
    if (
      !(await consumeCounter(
        env.DB,
        `space:${device.id}:${day}`,
        day,
        SHARE_LIMITS.newSpacesPerDevicePerDay
      ))
    )
      fail(429, "RATE_LIMITED", "今天新建的分享空间已达上限");
    const candidate = newId();
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO space_sources(source_id,space_id,added_at) VALUES(?,?,?) ON CONFLICT(source_id) DO NOTHING"
      ).bind(sourceId, candidate, now),
      env.DB.prepare(
        "INSERT INTO spaces(id,state,created_by_device,created_at,updated_at) SELECT ?,'active',?,?,? WHERE EXISTS(SELECT 1 FROM space_sources WHERE source_id=? AND space_id=?)"
      ).bind(candidate, device.id, now, now, sourceId, candidate),
      env.DB.prepare(
        "INSERT INTO grants(space_id,device_id,granted_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM space_sources WHERE source_id=? AND space_id=?)"
      ).bind(candidate, device.id, now, sourceId, candidate),
    ]);
    spaceId = (await lookup())!;
    created = spaceId === candidate;
  }
  const space = (await resolveSpace(env, spaceId))!;
  if (!created && !(await isGranted(env, space.id, device.id)))
    fail(409, "SPACE_REQUIRES_PAIRING", "该资料库已有分享空间，需要已授权设备确认", {
      spaceId: space.id,
    });
  return json<ClaimSpaceResponse>({ spaceId: space.id, created }, created ? 201 : 200);
}

/** GET /api/v1/spaces/lookup?sourceId=：只读查询，不创建空间、不消耗新建额度。 */
export async function lookupSpace(request: Request, env: Env, device: Device): Promise<Response> {
  const sourceId = text(new URL(request.url).searchParams.get("sourceId"), "sourceId", 100);
  const mapped = await env.DB.prepare("SELECT space_id FROM space_sources WHERE source_id=?")
    .bind(sourceId)
    .first<string>("space_id");
  const space = mapped ? await resolveSpace(env, mapped) : null;
  return json<LookupSpaceResponse>({
    spaceId: space?.id ?? null,
    granted: space ? await isGranted(env, space.id, device.id) : false,
  });
}

export async function createPairing(request: Request, env: Env, device: Device): Promise<Response> {
  await enforceLimit(request, env.PAIRING_LIMITER, "pairing");
  const sourceId = text((await body(request, 4_000)).sourceId, "sourceId", 100);
  const mapped = await env.DB.prepare("SELECT space_id FROM space_sources WHERE source_id=?")
    .bind(sourceId)
    .first<string>("space_id");
  const space = mapped ? await resolveSpace(env, mapped) : null;
  if (!space) fail(404, "NOT_FOUND", "该资料库还没有分享空间");
  if (await isGranted(env, space.id, device.id)) fail(409, "INVALID_INPUT", "当前设备已获授权");
  const now = Date.now();
  const pairing = {
    id: newId(),
    code: String(randomInt(0, 1_000_000)).padStart(6, "0"),
    expiresAt: now + SHARE_LIMITS.pairingTtlMs,
  };
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE pairings SET state='expired' WHERE space_id=? AND device_id=? AND state='pending'"
    ).bind(space.id, device.id),
    env.DB.prepare(
      "INSERT INTO pairings(id,space_id,device_id,code,state,created_at,expires_at) VALUES(?,?,?,?,'pending',?,?)"
    ).bind(pairing.id, space.id, device.id, pairing.code, now, pairing.expiresAt),
  ]);
  return json<CreatePairingResponse>(
    { pairingId: pairing.id, code: pairing.code, expiresAt: pairing.expiresAt },
    201
  );
}

interface PairingRow {
  id: string;
  space_id: string;
  device_id: string;
  code: string;
  state: PairingStatus["state"];
  attempts: number;
  created_at: number;
  expires_at: number;
}
const effectiveState = (row: PairingRow) =>
  row.state === "pending" && row.expires_at <= Date.now() ? "expired" : row.state;

export async function pairingStatus(
  env: Env,
  device: Device,
  pairingId: string
): Promise<Response> {
  const row = await env.DB.prepare("SELECT * FROM pairings WHERE id=? AND device_id=?")
    .bind(pairingId, device.id)
    .first<PairingRow>();
  if (!row) fail(404, "NOT_FOUND", "配对请求不存在");
  const state = effectiveState(row);
  const space = state === "approved" ? await resolveSpace(env, row.space_id) : null;
  return json<PairingStatus>({ pairingId: row.id, state, ...(space ? { spaceId: space.id } : {}) });
}

export async function pendingPairings(
  env: Env,
  device: Device,
  spaceIdParam: string
): Promise<Response> {
  const space = await requireSpace(env, spaceIdParam, device);
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.code, p.created_at, p.expires_at, d.name FROM pairings p JOIN devices d ON d.id=p.device_id
     WHERE p.space_id=? AND p.state='pending' AND p.expires_at>? ORDER BY p.created_at DESC LIMIT 20`
  )
    .bind(space.id, Date.now())
    .all<{ id: string; code: string; created_at: number; expires_at: number; name: string }>();
  return json<PendingPairing[]>(
    results.map(row => ({
      pairingId: row.id,
      deviceName: row.name,
      code: row.code,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    }))
  );
}

const MAX_CODE_ATTEMPTS = 5;

/** 已授权设备核对配对码后同意；码错计次，超过上限作废该请求。 */
export async function decidePairing(
  request: Request,
  env: Env,
  device: Device,
  spaceIdParam: string,
  pairingId: string,
  decision: "approve" | "reject"
): Promise<Response> {
  const space = await requireSpace(env, spaceIdParam, device);
  const row = await env.DB.prepare("SELECT * FROM pairings WHERE id=? AND space_id=?")
    .bind(pairingId, space.id)
    .first<PairingRow>();
  if (!row || effectiveState(row) !== "pending") fail(404, "NOT_FOUND", "配对请求不存在或已过期");
  const now = Date.now();
  if (decision === "reject") {
    await env.DB.prepare(
      "UPDATE pairings SET state='rejected', decided_at=?, decided_by_device=? WHERE id=? AND state='pending'"
    )
      .bind(now, device.id, row.id)
      .run();
    return json<PairingStatus>({ pairingId: row.id, state: "rejected" });
  }
  const code = text((await body(request, 4_000)).code, "code", 6, 6);
  if (!timingSafeEqual(Buffer.from(code), Buffer.from(row.code))) {
    await env.DB.prepare(
      "UPDATE pairings SET attempts=attempts+1, state=CASE WHEN attempts+1>=? THEN 'rejected' ELSE state END WHERE id=? AND state='pending'"
    )
      .bind(MAX_CODE_ATTEMPTS, row.id)
      .run();
    fail(403, "FORBIDDEN", "配对码不一致");
  }
  const [approved] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE pairings SET state='approved', decided_at=?, decided_by_device=? WHERE id=? AND state='pending' AND expires_at>?"
    ).bind(now, device.id, row.id, now),
    env.DB.prepare(
      `INSERT INTO grants(space_id,device_id,granted_at,granted_by_device) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM pairings WHERE id=? AND state='approved' AND decided_at=?)
       ON CONFLICT(space_id,device_id) DO UPDATE SET revoked_at=NULL, granted_at=excluded.granted_at, granted_by_device=excluded.granted_by_device`
    ).bind(space.id, row.device_id, now, device.id, row.id, now),
  ]);
  if (!approved.meta.changes) fail(404, "NOT_FOUND", "配对请求不存在或已过期");
  return json<PairingStatus>({ pairingId: row.id, state: "approved", spaceId: space.id });
}

export async function listDevices(
  env: Env,
  device: Device,
  spaceIdParam: string
): Promise<Response> {
  const space = await requireSpace(env, spaceIdParam, device);
  const { results } = await env.DB.prepare(
    `SELECT g.device_id, g.granted_at, d.name, d.last_used_at FROM grants g JOIN devices d ON d.id=g.device_id
     WHERE g.space_id=? AND g.revoked_at IS NULL ORDER BY g.granted_at`
  )
    .bind(space.id)
    .all<{ device_id: string; granted_at: number; name: string; last_used_at: number | null }>();
  return json<SpaceDevice[]>(
    results.map(row => ({
      deviceId: row.device_id,
      name: row.name,
      grantedAt: row.granted_at,
      lastUsedAt: row.last_used_at,
      current: row.device_id === device.id,
    }))
  );
}

/** 撤销授权；保留至少一台设备，避免空间失去全部管理入口。 */
export async function revokeDevice(
  env: Env,
  device: Device,
  spaceIdParam: string,
  deviceId: string
): Promise<Response> {
  const space = await requireSpace(env, spaceIdParam, device);
  const result = await env.DB.prepare(
    `UPDATE grants SET revoked_at=? WHERE space_id=? AND device_id=? AND revoked_at IS NULL
     AND (SELECT COUNT(*) FROM grants WHERE space_id=? AND revoked_at IS NULL)>1`
  )
    .bind(Date.now(), space.id, deviceId, space.id)
    .run();
  if (!result.meta.changes) {
    if (await isGranted(env, space.id, deviceId))
      fail(409, "INVALID_INPUT", "至少需要保留一台已授权设备");
    fail(404, "NOT_FOUND", "该设备未被授权");
  }
  return listDevices(env, device, space.id);
}

/**
 * POST /api/v1/spaces/merge：当前设备须同时被两个空间授权。
 * 分享、修订、对象与授权整体迁入目标空间，shareId 与各自状态不变；同摘要对象保留目标侧一份，
 * 源侧重复对象改由目标对象承接持有后转入待回收。设备授权按撤销优先合并，规则见 README「空间合并」。
 */
export async function mergeSpaces(request: Request, env: Env, device: Device): Promise<Response> {
  const input = await body(request, 4_000);
  const operationId = text(input.operationId, "operationId", 100);
  if (!OPERATION_ID.test(operationId)) fail(400, "INVALID_INPUT", "operationId 无效");
  const done = await env.DB.prepare("SELECT target_space_id FROM merges WHERE operation_id=?")
    .bind(operationId)
    .first<string>("target_space_id");
  if (done) {
    const target = await requireSpace(env, done, device);
    return json<MergeSpacesResponse>({
      spaceId: target.id,
      usage: await spaceUsage(env.DB, target.id),
    });
  }
  const source = await requireSpace(env, text(input.sourceSpaceId, "sourceSpaceId", 64), device);
  const target = await requireSpace(env, text(input.targetSpaceId, "targetSpaceId", 64), device);
  if (source.id === target.id) fail(400, "INVALID_INPUT", "不能合并同一个空间");
  if (source.state === "banned" || target.state === "banned")
    fail(403, "SPACE_BANNED", "被封禁的空间不能合并");
  if (
    await env.DB.prepare(
      "SELECT 1 AS ok FROM publishes WHERE space_id IN (?,?) AND state='pending'"
    )
      .bind(source.id, target.id)
      .first("ok")
  )
    fail(409, "PUBLISH_IN_PROGRESS", "有进行中的发布，请完成或停止后再合并");
  const now = Date.now();
  const db = env.DB;
  const guards = new Guards(db);
  const duplicate =
    "SELECT s.id AS source_object, t.id AS target_object FROM objects s JOIN objects t ON t.space_id=?2 AND t.sha256=s.sha256 WHERE s.space_id=?1";
  await guardedBatch(
    db,
    guards,
    [
      guards.check(
        `(SELECT state FROM spaces WHERE id=?)='active' AND (SELECT state FROM spaces WHERE id=?)='active' AND ${GRANTED} AND ${GRANTED}
         AND NOT EXISTS(SELECT 1 FROM publishes WHERE space_id IN (?,?) AND state='pending')`,
        source.id,
        target.id,
        source.id,
        device.id,
        target.id,
        device.id,
        source.id,
        target.id
      ),
      // 目标侧同摘要对象正在删除时不能承接持有，等回收完成后再合并。
      guards.check(
        "NOT EXISTS(SELECT 1 FROM objects s JOIN objects t ON t.space_id=? AND t.sha256=s.sha256 WHERE s.space_id=? AND t.state IN ('deleting','pending'))",
        target.id,
        source.id
      ),
      db
        .prepare(
          "INSERT INTO merges(operation_id,source_space_id,target_space_id,device_id,created_at) VALUES(?,?,?,?,?)"
        )
        .bind(operationId, source.id, target.id, device.id, now),
      // 同摘要：持有改挂到目标对象，源对象失去持有后由回收任务删除。
      db
        .prepare(
          `INSERT OR IGNORE INTO holdings(object_id,holder_kind,holder_id,expires_at)
         SELECT d.target_object, h.holder_kind, h.holder_id, h.expires_at FROM holdings h JOIN (${duplicate}) d ON d.source_object=h.object_id`
        )
        .bind(source.id, target.id),
      db
        .prepare(
          `WITH duplicates AS (${duplicate})
           UPDATE revisions SET snapshot_object_id=(SELECT target_object FROM duplicates WHERE source_object=revisions.snapshot_object_id)
           WHERE snapshot_object_id IN (SELECT source_object FROM duplicates)`
        )
        .bind(source.id, target.id),
      db
        .prepare(
          `DELETE FROM holdings WHERE object_id IN (SELECT source_object FROM (${duplicate}))`
        )
        .bind(source.id, target.id),
      db
        .prepare(
          `UPDATE objects SET state='stored', reclaim_after=NULL WHERE state='reclaiming' AND id IN (SELECT target_object FROM (${duplicate}))
         AND EXISTS(SELECT 1 FROM holdings h WHERE h.object_id=objects.id)`
        )
        .bind(source.id, target.id),
      db
        .prepare(
          `UPDATE objects SET state='reclaiming', reclaim_after=? WHERE space_id=?2 AND state IN ('stored','pending')
         AND sha256 IN (SELECT sha256 FROM objects WHERE space_id=?3)`
        )
        .bind(now + SHARE_LIMITS.unreferencedGraceMs, source.id, target.id),
      db
        .prepare(
          "UPDATE objects SET space_id=?2 WHERE space_id=?1 AND sha256 NOT IN (SELECT sha256 FROM objects WHERE space_id=?2)"
        )
        .bind(source.id, target.id),
      db.prepare("UPDATE shares SET space_id=? WHERE space_id=?").bind(target.id, source.id),
      db.prepare("UPDATE space_sources SET space_id=? WHERE space_id=?").bind(target.id, source.id),
      // 撤销优先：源侧撤销记录原样迁入，两侧都有记录时任一侧撤销即撤销，合并不会让撤销的设备复活。
      db
        .prepare(
          `INSERT INTO grants(space_id,device_id,granted_at,granted_by_device,revoked_at)
         SELECT ?,device_id,granted_at,granted_by_device,revoked_at FROM grants WHERE space_id=?
         ON CONFLICT(space_id,device_id) DO UPDATE SET revoked_at=COALESCE(grants.revoked_at, excluded.revoked_at)`
        )
        .bind(target.id, source.id),
      db
        .prepare("UPDATE pairings SET state='expired' WHERE space_id=? AND state='pending'")
        .bind(source.id),
      db
        .prepare("UPDATE spaces SET state='merged', merged_into=?, updated_at=? WHERE id=?")
        .bind(target.id, now, source.id),
    ],
    () => fail(409, "INVALID_INPUT", "空间状态已变化，请刷新后重试")
  );
  return json<MergeSpacesResponse>({
    spaceId: target.id,
    usage: await spaceUsage(env.DB, target.id),
  });
}
