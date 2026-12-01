import { createHash } from "node:crypto";
import type { UploadObjectResponse } from "../contracts";
import { assertCanPublish, requireSpace, uploadsPaused, type Device } from "./auth";
import { loadPublish, parseDeclared } from "./publish-store";
import type { Declared } from "./publish-input";
import { Guards, digest, fail, guardedBatch, json, newId, type Env } from "./platform";

/** 边读边计数与计算摘要；超过声明大小立即中止。 */
async function readExact(request: Request, size: number) {
  const reader = request.body?.getReader();
  const hash = createHash("sha256");
  const bytes = new Uint8Array(size);
  let offset = 0;
  if (reader)
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > size) {
        await reader.cancel();
        fail(413, "LIMIT_EXCEEDED", "上传字节超过声明大小");
      }
      bytes.set(value, offset);
      hash.update(value);
      offset += value.byteLength;
    }
  if (offset !== size) fail(400, "DIGEST_MISMATCH", "上传字节数与声明不符");
  return { bytes, sha256: hash.digest("hex") };
}

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  signature.every((byte, index) => bytes[at + index] === byte);
const ascii = (value: string) => [...value].map(char => char.charCodeAt(0));

/** 按文件头核对图片类型，扩展名与自报类型都不可信。 */
function matchesMediaType(bytes: Uint8Array, mediaType: string) {
  switch (mediaType) {
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"));
    case "image/webp":
      return startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8);
    case "image/svg+xml":
      return /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 4096)));
    case "text/css":
    case "application/json":
    case "text/javascript":
    case "application/javascript":
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return true;
      } catch {
        return false;
      }
    default:
      return true;
  }
}

/**
 * PUT /api/v1/publishes/:publishId/objects/:sha256
 * 先写 staging/，校验通过后记录对象行并持有，再写入正式键；对象行与持有在同一批次内建立。
 */
export async function uploadObject(
  request: Request,
  env: Env,
  device: Device,
  publishId: string,
  shaParam: string
) {
  const sha = digest(shaParam, "sha256");
  const publish = await loadPublish(env, publishId);
  if (!publish) fail(404, "NOT_FOUND", "发布任务不存在");
  const space = await requireSpace(env, publish.space_id, device);
  assertCanPublish(space, device);
  if (await uploadsPaused(env)) fail(503, "UPLOADS_PAUSED", "平台暂停接收上传");
  const now = Date.now();
  if (publish.state !== "pending" || publish.expires_at <= now)
    fail(410, "PUBLISH_EXPIRED", "发布任务已结束或过期");
  const declared: Declared | undefined = parseDeclared(publish)[sha];
  if (!declared) fail(400, "INVALID_INPUT", "该对象不在本次发布的声明中");
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== declared.mediaType)
    fail(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type 与声明的媒体类型不符");
  const held = await env.DB.prepare(
    `SELECT 1 AS ok FROM objects o JOIN holdings h ON h.object_id=o.id AND h.holder_kind='publish' AND h.holder_id=?
     WHERE o.space_id=? AND o.sha256=? AND o.state IN ('stored','reclaiming')`
  )
    .bind(publish.id, publish.space_id, sha)
    .first("ok");
  if (held) {
    await request.body?.cancel();
    return json<UploadObjectResponse>({ sha256: sha, size: declared.size });
  }
  const { bytes, sha256 } = await readExact(request, declared.size);
  if (sha256 !== sha) fail(400, "DIGEST_MISMATCH", "上传字节的摘要与地址不一致");
  if (!matchesMediaType(bytes, declared.mediaType))
    fail(415, "UNSUPPORTED_MEDIA_TYPE", "文件内容与媒体类型不符");
  const stagingKey = `staging/${publish.id}/${sha}`;
  await env.OBJECTS.put(stagingKey, bytes, {
    httpMetadata: { contentType: declared.mediaType },
    sha256: sha,
  });
  const objectKey = `objects/${newId()}`;
  const guards = new Guards(env.DB);
  await guardedBatch(
    env.DB,
    guards,
    [
      guards.check(
        "EXISTS(SELECT 1 FROM publishes WHERE id=? AND state='pending' AND expires_at>?)",
        publish.id,
        now
      ),
      // 正在删除的旧对象换新键与新代次，旧回收任务按代次删行时会失败，只删得掉旧键。
      env.DB.prepare(
        `INSERT INTO objects(id,space_id,sha256,size,media_type,kind,r2_key,state,generation,created_at)
         VALUES(?,?,?,?,?,?,?,'pending',1,?)
         ON CONFLICT(space_id,sha256) DO UPDATE SET r2_key=excluded.r2_key, size=excluded.size, media_type=excluded.media_type,
           kind=excluded.kind, state='pending', generation=objects.generation+1, reclaim_after=NULL, claimed_at=NULL
         WHERE objects.state IN ('pending','deleting')`
      ).bind(
        newId(),
        publish.space_id,
        sha,
        declared.size,
        declared.mediaType,
        declared.kind,
        objectKey,
        now
      ),
      env.DB.prepare(
        `INSERT OR IGNORE INTO holdings(object_id,holder_kind,holder_id)
         SELECT id,'publish',? FROM objects WHERE space_id=? AND sha256=? AND state<>'deleting'`
      ).bind(publish.id, publish.space_id, sha),
    ],
    async () => {
      await env.OBJECTS.delete(stagingKey);
      return fail(410, "PUBLISH_EXPIRED", "发布任务已结束或过期");
    }
  );
  const row = (await env.DB.prepare(
    "SELECT id, r2_key, generation, state FROM objects WHERE space_id=? AND sha256=?"
  )
    .bind(publish.space_id, sha)
    .first<{ id: string; r2_key: string; generation: number; state: string }>())!;
  if (row.r2_key === objectKey && row.state === "pending") {
    await env.OBJECTS.put(objectKey, bytes, {
      httpMetadata: { contentType: declared.mediaType },
      sha256: sha,
    });
    await env.DB.prepare(
      "UPDATE objects SET state='stored', verified_at=? WHERE id=? AND generation=? AND state='pending'"
    )
      .bind(Date.now(), row.id, row.generation)
      .run();
  }
  await env.OBJECTS.delete(stagingKey);
  return json<UploadObjectResponse>({ sha256: sha, size: declared.size });
}
