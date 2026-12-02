import { Buffer } from "./bytes";
import { createHash } from "./crypto";
import {
  canonicalJson,
  decodeReplicaCheckpoint,
  readLogicalRows,
  readObject,
} from "@tau/db-schema/replication";
import type { ReplicaCheckpointSource, ReplicationProfile } from "@tau/db-schema/replication";
import type { ReplicaObjectProvider } from "./transport";

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_PART_BYTES = 16 * 1024 * 1024;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const encode = (value: unknown) => Buffer.from(canonicalJson(value));
type Part = { hash: string; rows: number; bytes: number };

export async function publishReplicaCheckpoint(
  provider: ReplicaObjectProvider,
  prefix: string,
  source: ReplicaCheckpointSource
): Promise<void> {
  if (source.header.rows.length || !Number.isSafeInteger(source.rowCount) || source.rowCount < 0)
    throw new Error("检查点发布头无效");
  const parts: Part[] = [];
  let count = 0;
  for await (const rows of source.pages) {
    if (!rows.length || rows.length > 1000) throw new Error("检查点发布分页无效");
    const bytes = encode(rows);
    if (bytes.length > MAX_PART_BYTES) throw new Error("单个检查点分页超出接纳预算");
    count += rows.length;
    if (count > source.rowCount) throw new Error("检查点发布行数超出声明");
    const digest = hash(bytes);
    await provider.putImmutable(`${prefix}checkpoint-parts/${digest}.bin`, bytes);
    parts.push({ hash: digest, rows: rows.length, bytes: bytes.length });
  }
  if (count !== source.rowCount) throw new Error("检查点发布分页不完整");
  const manifest = encode({
    format: "checkpoint-pages-v1",
    header: source.header,
    rowCount: source.rowCount,
    parts,
  });
  if (manifest.length > MAX_MANIFEST_BYTES) throw new Error("检查点清单超出接纳预算");
  await provider.putImmutable(`${prefix}checkpoint.json`, manifest);
}

export async function readReplicaCheckpoint(
  provider: ReplicaObjectProvider,
  prefix: string,
  profile: ReplicationProfile
): Promise<ReplicaCheckpointSource> {
  const bytes = await provider.get(`${prefix}checkpoint.json`);
  if (!bytes || bytes.length > MAX_MANIFEST_BYTES) throw new Error("检查点清单缺失或超出预算");
  const value = readObject(JSON.parse(Buffer.from(bytes).toString()));
  if (value.format !== "checkpoint-pages-v1") throw new Error("检查点格式不兼容，请升级软件");
  const header = decodeReplicaCheckpoint(encode(value.header), profile);
  if (
    header.rows.length ||
    typeof value.rowCount !== "number" ||
    !Number.isSafeInteger(value.rowCount) ||
    value.rowCount < 0 ||
    !Array.isArray(value.parts)
  )
    throw new Error("检查点清单头无效");
  const parts = value.parts.map(input => {
    const part = readObject(input);
    if (
      typeof part.hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(part.hash) ||
      typeof part.rows !== "number" ||
      !Number.isSafeInteger(part.rows) ||
      part.rows < 1 ||
      part.rows > 1000 ||
      typeof part.bytes !== "number" ||
      !Number.isSafeInteger(part.bytes) ||
      part.bytes < 1 ||
      part.bytes > MAX_PART_BYTES
    )
      throw new Error("检查点分页描述无效");
    return { hash: part.hash, rows: part.rows, bytes: part.bytes };
  });
  if (
    new Set(parts.map(part => part.hash)).size !== parts.length ||
    parts.reduce((count, part) => count + part.rows, 0) !== value.rowCount
  )
    throw new Error("检查点分页重复或行数不一致");
  return {
    header,
    rowCount: value.rowCount,
    pages: (async function* () {
      for (const part of parts) {
        const bytes = await provider.get(`${prefix}checkpoint-parts/${part.hash}.bin`);
        if (!bytes || bytes.length !== part.bytes || hash(bytes) !== part.hash)
          throw new Error("检查点分页校验失败，已接纳数据保持可恢复");
        const rows = readLogicalRows(JSON.parse(Buffer.from(bytes).toString()), profile);
        if (rows.length !== part.rows) throw new Error("检查点分页行数不匹配");
        yield rows;
      }
    })(),
  };
}
