import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { canonicalJson } from "@tau/db-schema/replication";
import { RECOVERY_PART_BYTES } from "@tau/db-schema/recovery";
import LEGACY_SQL from "@tau/db-schema/src/operation-subject/legacy.sql?raw";
import { RecoveryRowStore } from "./recovery-rows";

export function legacyOperationSubject(db: Database.Database, source: string, id: bigint): string {
  const info = db
    .prepare(
      "SELECT typeof(operation_content_type) AS type_kind,COALESCE(length(CAST(operation_content_type AS BLOB)),0) AS type_bytes,typeof(operation_id) AS id_kind,COALESCE(length(CAST(operation_id AS BLOB)),0) AS id_bytes FROM operation WHERE id=?"
    )
    .safeIntegers(true)
    .get(id) as
    | { type_kind: string; type_bytes: bigint; id_kind: string; id_bytes: bigint }
    | undefined;
  if (!info) throw new Error("待保全活动不存在");
  if (info.type_bytes + info.id_bytes <= 65536n)
    return db.prepare(LEGACY_SQL.replace(/\?\d+/g, "?")).pluck().get(source, id) as string;
  const encoding = db.pragma("encoding", { simple: true }),
    hash = createHash("sha256");
  hash.update(
    canonicalJson([
      encoding,
      info.type_kind,
      Number(info.type_bytes),
      info.id_kind,
      Number(info.id_bytes),
    ])
  );
  for (const [name, length] of [
    ["operation_content_type", info.type_bytes],
    ["operation_id", info.id_bytes],
  ] as const) {
    const query = db
      .prepare(`SELECT substr(CAST(${name} AS BLOB),?,?) FROM operation WHERE id=?`)
      .pluck();
    for (let offset = 0n; offset < length; offset += BigInt(RECOVERY_PART_BYTES)) {
      const size = Number(
          length - offset > BigInt(RECOVERY_PART_BYTES)
            ? BigInt(RECOVERY_PART_BYTES)
            : length - offset
        ),
        bytes = query.get(offset + 1n, size, id);
      if (!Buffer.isBuffer(bytes) || bytes.length !== size)
        throw new Error("活动地址保全过程中发生变化");
      hash.update(bytes);
    }
  }
  return canonicalJson({ v: 1, kind: "legacy-digest", source, key: hash.digest("hex") });
}

export function recoverOperation(
  db: Database.Database,
  store: RecoveryRowStore,
  source: string,
  id: bigint,
  reason: string
): string {
  if (!db.inTransaction) throw new Error("活动保全需要原准备事务");
  const subject = legacyOperationSubject(db, source, id),
    time = db
      .prepare(
        "SELECT CASE WHEN typeof(operation_time) IN ('integer','real') THEN operation_time ELSE NULL END FROM operation WHERE id=?"
      )
      .safeIntegers(true)
      .pluck()
      .get(id) as bigint | number | null;
  const record = store.capture({ table: "operation", key: [id] }, reason, `operation:${id}`);
  db.prepare("INSERT INTO operation_recovery(record_id,operation_time,subject)VALUES(?,?,?)").run(
    record.id,
    typeof time === "number" && !Number.isFinite(time) ? null : time,
    subject
  );
  db.prepare("DELETE FROM operation WHERE id=?").run(id);
  return record.id;
}
