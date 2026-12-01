import { timingSafeEqual } from "node:crypto";
import type { RegisterDeviceResponse } from "../contracts";
import {
  body,
  enforceLimit,
  fail,
  json,
  newId,
  newSecret,
  sha256Hex,
  text,
  type Env,
} from "./platform";

export interface Device {
  id: string;
  name: string;
  restricted: number;
}

export interface SpaceRow {
  id: string;
  state: "active" | "banned" | "merged";
  merged_into: string | null;
  created_at: number;
}

export async function registerDevice(request: Request, env: Env): Promise<Response> {
  await enforceLimit(request, env.DEVICE_LIMITER, "device");
  const input = await body(request, 4_000);
  const name = text(typeof input.name === "string" ? input.name.trim() : input.name, "name", 80);
  const deviceId = newId();
  const secret = newSecret();
  await env.DB.prepare("INSERT INTO devices(id,name,secret_hash,created_at) VALUES(?,?,?,?)")
    .bind(deviceId, name, sha256Hex(secret), Date.now())
    .run();
  return json<RegisterDeviceResponse>({ deviceId, secret }, 201);
}

export async function authenticate(request: Request, env: Env): Promise<Device> {
  const token = request.headers
    .get("Authorization")
    ?.match(/^Bearer ([0-9a-f-]{36}):([\w-]{20,100})$/);
  if (!token) fail(401, "UNAUTHENTICATED", "缺少设备凭据");
  const row = await env.DB.prepare(
    "SELECT id,name,secret_hash,restricted,last_used_at FROM devices WHERE id=?"
  )
    .bind(token[1])
    .first<Device & { secret_hash: string; last_used_at: number | null }>();
  const actual = Buffer.from(sha256Hex(token[2]));
  const expected = Buffer.from(row?.secret_hash ?? sha256Hex(""));
  if (!row || !timingSafeEqual(actual, expected)) fail(401, "UNAUTHENTICATED", "设备凭据无效");
  const now = Date.now();
  if (!row.last_used_at || now - row.last_used_at > 60_000)
    await env.DB.prepare("UPDATE devices SET last_used_at=? WHERE id=?").bind(now, row.id).run();
  return { id: row.id, name: row.name, restricted: row.restricted };
}

/** 合并后的源空间跳转到目标空间，旧 spaceId 仍可用。 */
export async function resolveSpace(env: Env, spaceId: string): Promise<SpaceRow | null> {
  let id = spaceId;
  for (let hop = 0; hop < 8; hop++) {
    const row = await env.DB.prepare(
      "SELECT id,state,merged_into,created_at FROM spaces WHERE id=?"
    )
      .bind(id)
      .first<SpaceRow>();
    if (!row) return null;
    if (row.state !== "merged" || !row.merged_into) return row;
    id = row.merged_into;
  }
  return null;
}

export const GRANTED =
  "EXISTS(SELECT 1 FROM grants g WHERE g.space_id=? AND g.device_id=? AND g.revoked_at IS NULL)";

export async function isGranted(env: Env, spaceId: string, deviceId: string) {
  return Boolean(
    await env.DB.prepare(`SELECT 1 AS ok WHERE ${GRANTED}`).bind(spaceId, deviceId).first("ok")
  );
}

/**
 * 读取空间并要求当前设备已授权。从未授权与不存在同样返回 404，避免探测；
 * 曾获授权后被撤销的设备返回 403 GRANT_REVOKED，客户端据此提示重新配对。
 */
export async function requireSpace(env: Env, spaceId: string, device: Device): Promise<SpaceRow> {
  const space = await resolveSpace(env, spaceId);
  const grant = space
    ? await env.DB.prepare("SELECT revoked_at FROM grants WHERE space_id=? AND device_id=?")
        .bind(space.id, device.id)
        .first<{ revoked_at: number | null }>()
    : null;
  if (!space || !grant) fail(404, "NOT_FOUND", "分享空间不存在或未授权");
  if (grant.revoked_at !== null)
    fail(403, "GRANT_REVOKED", "当前设备对该分享空间的授权已被撤销，请重新配对");
  return space;
}

/** 发布类写操作的额外条件：空间未封禁、设备未被限制。 */
export function assertCanPublish(space: SpaceRow, device: Device) {
  if (space.state === "banned") fail(403, "SPACE_BANNED", "该分享空间已被平台封禁");
  if (device.restricted) fail(403, "FORBIDDEN", "该设备已被平台限制发布");
}

export async function uploadsPaused(env: Env) {
  return (
    (await env.DB.prepare("SELECT value FROM settings WHERE key='uploads_paused'").first<string>(
      "value"
    )) === "1"
  );
}
