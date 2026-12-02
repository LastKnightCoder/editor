import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import FIRST_SQL from "@tau/db-schema/src/operation-subject/pending-first.sql?raw";
import NEXT_SQL from "@tau/db-schema/src/operation-subject/pending-next.sql?raw";
import PREPARE_SQL from "@tau/db-schema/src/operation-subject/prepare.sql?raw";
import { RecoveryRowStore } from "./recovery-rows";
import { recoverOperation } from "./operation-recovery";

export interface OperationPreparationPage {
  readonly afterId: string;
  readonly hasMore: boolean;
  readonly prepared: number;
  readonly recovered: number;
  readonly issues: readonly {
    id: string;
    reason: "activity-text-not-lossless" | "activity-row-too-large";
  }[];
}

/** 未证实的旧地址只保存来源证据，不能连接到当前同号实体。 */
export function prepareLegacyOperations(
  db: Database.Database,
  afterId?: string,
  limit = 500
): OperationPreparationPage {
  if (
    (afterId !== undefined &&
      (!/^(0|-?[1-9][0-9]*)$/.test(afterId) ||
        BigInt(afterId) > 9223372036854775807n ||
        BigInt(afterId) < -9223372036854775808n)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error("活动准备分页参数无效");
  if (db.inTransaction) throw new Error("活动分页准备需要独立事务");
  if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    throw new Error("已有复制日志的活动转换需要显式迁移，原事件保留");
  const encoding = db.pragma("encoding", { simple: true });
  if (!["UTF-8", "UTF-16le", "UTF-16be"].includes(String(encoding)))
    throw new Error("活动文本编码不受支持");
  return db
    .transaction(() => {
      const rows = db
        .prepare((afterId === undefined ? FIRST_SQL : NEXT_SQL).replace(/\?\d+/g, "?"))
        .safeIntegers(true)
        .all(...(afterId === undefined ? [] : [BigInt(afterId)]), limit + 1) as {
        id: bigint;
        bytes: bigint | null;
      }[];
      let prepared = 0;
      let recovered = 0;
      const issues: OperationPreparationPage["issues"][number][] = [];
      const text = db.prepare(
        "SELECT operation_time,operation_content_type,operation_action,operation_id,CAST(operation_time AS BLOB) AS time_bytes,CAST(operation_content_type AS BLOB) AS type_bytes,CAST(operation_action AS BLOB) AS action_bytes,CAST(operation_id AS BLOB) AS id_bytes FROM operation WHERE id=?"
      );
      const update = db.prepare(PREPARE_SQL.replace(/\?\d+/g, "?"));
      db.prepare(
        "INSERT OR IGNORE INTO schema_meta(key,value,updated_at)VALUES('operation_subject_source',?,?)"
      ).run(randomUUID(), Date.now());
      const source = db
        .prepare("SELECT value FROM schema_meta WHERE key='operation_subject_source'")
        .pluck()
        .get();
      if (typeof source !== "string" || !source) throw new Error("活动来源命名空间缺失");
      const recovery = new RecoveryRowStore(db, source, new Set(["operation"]));
      for (const row of rows.slice(0, limit)) {
        if (row.bytes !== null && row.bytes > 65536n) {
          recoverOperation(db, recovery, source, row.id, "activity-row-too-large");
          recovered++;
          continue;
        }
        const value = text.get(row.id) as Record<string, unknown>;
        const lossless = [
          ...["operation_content_type", "operation_action"].map((name, index) => [
            value[name],
            value[index ? "action_bytes" : "type_bytes"],
          ]),
          [value.operation_id, value.id_bytes],
          [value.operation_time, value.time_bytes],
        ].every(([input, bytes]) => {
          if (typeof input !== "string") return true;
          const encoded = Buffer.from(input, encoding === "UTF-8" ? "utf8" : "utf16le");
          if (encoding === "UTF-16be") encoded.swap16();
          return Buffer.isBuffer(bytes) && bytes.equals(encoded);
        });
        if (!lossless) {
          recoverOperation(db, recovery, source, row.id, "activity-text-not-lossless");
          recovered++;
          continue;
        }
        if (
          (typeof value.operation_time !== "number" && typeof value.operation_time !== "bigint") ||
          (typeof value.operation_time === "number" && !Number.isFinite(value.operation_time))
        ) {
          recoverOperation(db, recovery, source, row.id, "activity-time-not-publishable");
          recovered++;
          continue;
        }
        prepared += Number(update.run(source, row.id).changes);
      }
      return {
        afterId: String(rows.slice(0, limit).at(-1)?.id ?? afterId ?? "0"),
        hasMore: rows.length > limit,
        prepared,
        recovered,
        issues,
      };
    })
    .immediate();
}

export function requirePreparedOperations(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM operation WHERE subject IS NULL LIMIT 1").get())
    throw new Error("旧活动目标尚未准备，原材料保留");
}
