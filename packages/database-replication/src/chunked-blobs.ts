import { Buffer } from "./bytes";
import type Database from "better-sqlite3";
import { createHash } from "./crypto";
import {
  nativeValue,
  readSqlValue,
  type ReplicationProfile,
  type ReplicationTable,
} from "@tau/db-schema/replication";
import { readRecoveryHeader, RECOVERY_HEADER_BYTES } from "@tau/db-schema/recovery";
import type { CapturedRow, NativeScalar } from "./driver";
import { quoteIdentifier as q } from "./catalog";
import { referencedPublicationScopes, type ReplicaPublicationPolicy } from "./publication-queue";

export const CHUNKED_SCOPE_PREFIX = "chunked-blob:";
export class ChunkedBlobError extends Error {
  constructor(
    readonly code:
      | "chunked-blob-invalid"
      | "chunked-blob-incomplete"
      | "chunked-blob-hash"
      | "chunked-blob-format",
    message: string
  ) {
    super(`分块材料: ${message}`);
  }
}
const invalid = (message: string): never => {
  throw new ChunkedBlobError("chunked-blob-invalid", message);
};
const integer = (value: unknown): bigint => {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  return invalid("长度或序号不是 SQLite 整数");
};
const bound = (value: NativeScalar) => (value instanceof Uint8Array ? Buffer.from(value) : value);
const keyOf = (value: NativeScalar) =>
  typeof value === "bigint"
    ? `i:${value}`
    : Buffer.isBuffer(value) || value instanceof Uint8Array
      ? `b:${Buffer.from(value).toString("hex")}`
      : `${typeof value}:${String(value)}`;

/** 由声明派生，普通业务不注册表名分支；只有完整候选才流式计算摘要。 */
export class ChunkedBlobVerifier {
  readonly manifests: readonly ReplicationTable[];
  constructor(
    readonly database: Database.Database,
    readonly profile: ReplicationProfile
  ) {
    this.manifests = profile.tables.filter(table => table.chunkedBlob);
  }

  ownerColumn(name: string): string | undefined {
    for (const table of this.manifests) {
      if (table.name === name) return table.primaryKey[0];
      if (table.chunkedBlob?.partsTable === name) return table.chunkedBlob.owner;
    }
  }

  verify(table: ReplicationTable, key: NativeScalar, allowIncomplete = false): boolean {
    const blob = table.chunkedBlob;
    if (!blob) return invalid("清单声明缺失");
    const db = this.database,
      primary = table.primaryKey[0];
    if (!primary) return invalid("清单主键缺失");
    const manifest = db
      .prepare(`SELECT * FROM ${q(table.name)} WHERE ${q(primary)} IS ?`)
      .safeIntegers(true)
      .get(bound(key)) as Record<string, NativeScalar> | undefined;
    if (!manifest) return false;
    const hash = manifest[blob.hash],
      bytes = integer(manifest[blob.byteLength]),
      count = integer(manifest[blob.partCount]),
      chunk = BigInt(blob.chunkBytes);
    if (
      typeof hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(hash) ||
      bytes <= 0n ||
      count <= 0n ||
      (bytes + chunk - 1n) / chunk !== count
    )
      return invalid("清单摘要、长度或分片数量无效");
    const index = q(blob.index),
      data = q(blob.data),
      last = bytes - (count - 1n) * chunk;
    const summary = db
      .prepare(
        `SELECT count(*) AS count,COALESCE(sum(length(${data})),0) AS bytes,COALESCE(sum(CASE WHEN typeof(${index})<>'integer' OR ${index}<0 OR ${index}>=? OR typeof(${data})<>'blob' OR length(${data})<>CASE WHEN ${index}<? THEN ? ELSE ? END THEN 1 ELSE 0 END),0) AS invalid FROM ${q(blob.partsTable)} WHERE ${q(blob.owner)} IS ?`
      )
      .safeIntegers(true)
      .get(count, count - 1n, chunk, last, bound(key)) as {
      count: bigint;
      bytes: bigint;
      invalid: bigint;
    };
    if (summary.invalid !== 0n || summary.count > count)
      return invalid("分片序号、存储类型或长度无效");
    if (summary.count < count) {
      if (allowIncomplete) return false;
      throw new ChunkedBlobError("chunked-blob-incomplete", "完整候选仍缺少分片");
    }
    if (summary.bytes !== bytes) return invalid("分片总长度与清单不符");
    const digest = createHash("sha256");
    let expected = 0n,
      total = 0n,
      prefix = Buffer.alloc(0),
      parsed: ReturnType<typeof readRecoveryHeader>;
    for (const row of db
      .prepare(
        `SELECT ${index} AS part_index,${data} AS data FROM ${q(blob.partsTable)} WHERE ${q(blob.owner)} IS ? ORDER BY ${index}`
      )
      .safeIntegers(true)
      .iterate(bound(key)) as Iterable<{ part_index: bigint; data: Buffer }>) {
      if (
        row.part_index !== expected ||
        !Buffer.isBuffer(row.data) ||
        BigInt(row.data.length) !== (expected < count - 1n ? chunk : last)
      )
        return invalid("分片在核验期间发生变化");
      expected++;
      total += BigInt(row.data.length);
      digest.update(row.data);
      if (blob.format && !parsed) {
        prefix = Buffer.concat([prefix, row.data]);
        try {
          parsed = readRecoveryHeader(prefix);
        } catch (error) {
          throw new ChunkedBlobError(
            "chunked-blob-format",
            error instanceof Error ? error.message : String(error)
          );
        }
        if (!parsed && prefix.length > RECOVERY_HEADER_BYTES + 12 + blob.chunkBytes)
          throw new ChunkedBlobError("chunked-blob-format", "格式头超过预算");
      }
    }
    if (expected !== count || total !== bytes) return invalid("分片读取数量或长度不符");
    if (digest.digest("hex") !== hash)
      throw new ChunkedBlobError("chunked-blob-hash", "原件摘要与清单不符");
    if (blob.format) {
      if (!parsed) throw new ChunkedBlobError("chunked-blob-format", "原件格式头未齐");
      const format = blob.format,
        header = parsed.header,
        length = header.columns.reduce(
          (size, column) => size + BigInt(column.bytes),
          BigInt(parsed.offset)
        );
      if (
        length !== bytes ||
        header.source !== manifest[format.source] ||
        header.component !== manifest[format.component] ||
        header.reason !== manifest[format.reason] ||
        header.table !== manifest[format.table]
      )
        throw new ChunkedBlobError("chunked-blob-format", "原件头与清单元数据不符");
    }
    return true;
  }

  validateOwners(
    owners: readonly { table: string; key: NativeScalar }[],
    allowIncomplete: boolean | ((table: ReplicationTable, key: NativeScalar) => boolean) = false
  ): void {
    for (const table of this.manifests) {
      const keys = new Map<string, NativeScalar>();
      for (const owner of owners)
        if (owner.table === table.name || owner.table === table.chunkedBlob?.partsTable)
          keys.set(keyOf(owner.key), owner.key);
      for (const key of keys.values())
        this.verify(
          table,
          key,
          typeof allowIncomplete === "boolean" ? allowIncomplete : allowIncomplete(table, key)
        );
    }
  }

  validate(changes?: readonly CapturedRow[], allowIncomplete = false): void {
    for (const table of this.manifests) {
      const blob = table.chunkedBlob;
      if (!blob) continue;
      const owners = new Map<string, NativeScalar>();
      if (changes === undefined) {
        for (const row of this.database
          .prepare(`SELECT ${q(table.primaryKey[0])} AS value FROM ${q(table.name)}`)
          .safeIntegers(true)
          .iterate() as Iterable<{ value: NativeScalar }>)
          owners.set(keyOf(row.value), row.value);
      } else
        for (const row of changes) {
          const name =
            row.table === table.name
              ? table.primaryKey[0]
              : row.table === blob.partsTable
                ? blob.owner
                : undefined;
          if (!name) continue;
          const definition = this.profile.tables.find(item => item.name === row.table),
            index = definition?.columns.findIndex(column => column.name === name);
          if (index === undefined || index < 0) return invalid("变化行缺少分块拥有者");
          for (const value of [row.oldValues[index], row.newValues[index]])
            if (value !== undefined && value !== null) owners.set(keyOf(value), value);
        }
      for (const key of owners.values()) this.verify(table, key, allowIncomplete);
    }
  }
}

export function chunkedBlobPublicationPolicy(
  database: Database.Database,
  verifier: ChunkedBlobVerifier
): ReplicaPublicationPolicy | undefined {
  if (!verifier.manifests.length) return;
  return {
    scopes(event, current) {
      return [
        ...new Set(
          verifier.manifests
            .flatMap(table => referencedPublicationScopes(event, current, table.name))
            .map(scope => CHUNKED_SCOPE_PREFIX + scope)
        ),
      ].sort();
    },
    ready(scope) {
      if (!scope.startsWith(CHUNKED_SCOPE_PREFIX)) return invalid("发布范围类型未知");
      const ref: unknown = JSON.parse(scope.slice(CHUNKED_SCOPE_PREFIX.length));
      if (!Array.isArray(ref) || ref.length !== 3 || ref.some(item => typeof item !== "string"))
        return invalid("发布范围身份无效");
      const table = verifier.manifests.find(table => table.name === ref[0]);
      if (!table) return invalid("发布清单类型未知");
      const local = database
        .prepare(
          "SELECT local_key FROM replica_identity WHERE table_name=? AND global_key=? AND birth=?"
        )
        .pluck()
        .get(...ref) as string | undefined;
      if (!local) return false;
      const key: unknown = JSON.parse(local);
      if (!Array.isArray(key) || key.length !== 1) return invalid("发布清单本机映射无效");
      return verifier.verify(table, nativeValue(readSqlValue(key[0])), true);
    },
    receivable: () => true,
  };
}

export function combineChunkedPublicationPolicy(
  automatic: ReplicaPublicationPolicy | undefined,
  provided: ReplicaPublicationPolicy | undefined
): ReplicaPublicationPolicy | undefined {
  if (!automatic) return provided;
  if (!provided) return automatic;
  return {
    scopes: (event, current) =>
      [
        ...new Set([...automatic.scopes(event, current), ...provided.scopes(event, current)]),
      ].sort(),
    ready: scope =>
      scope.startsWith(CHUNKED_SCOPE_PREFIX) ? automatic.ready(scope) : provided.ready(scope),
    receivable: scope =>
      scope.startsWith(CHUNKED_SCOPE_PREFIX)
        ? automatic.receivable?.(scope) !== false
        : provided.receivable?.(scope) !== false,
  };
}
