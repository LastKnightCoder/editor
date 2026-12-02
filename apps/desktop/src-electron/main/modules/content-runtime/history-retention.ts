import type Database from "better-sqlite3";
import policy from "@tau/db-schema/document-history-policy.json";
import retireSql from "@tau/db-schema/src/history-archive/retire.sql?raw";
import requiredSql from "@tau/db-schema/src/history-archive/required.sql?raw";
import pruneSql from "@tau/db-schema/src/history-archive/prune.sql?raw";
import hydrateSql from "@tau/db-schema/src/history-archive/hydrate.sql?raw";

// Called inside the archive transaction, while native payload views are still available.
export function hydrateHistoryDependencies(db: Database.Database, document: string): void {
  db.prepare(requiredSql + hydrateSql).run({ document });
}

export function retainDocumentHistory(db: Database.Database, document: string) {
  // 复制历史的不可变资源依据尚不支持退役改写，先保全原件与发布材料。
  if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    return { retired: 0, pruned: 0, deferred: true };
  const retired = db.prepare(retireSql).run({ document, keep: policy.retainedRecords }).changes;
  const missing = db
    .prepare(
      requiredSql +
        `SELECT 1 FROM content_history_versions
    WHERE document_id=@document AND state IS NULL AND version_key IN (SELECT version_key FROM needed) LIMIT 1`
    )
    .get({ document });
  if (missing) throw new Error("历史版本缺少必要依赖，已停止历史清理");
  const pruned = db.prepare(requiredSql + pruneSql).run({ document }).changes;
  return { retired, pruned };
}

export function retainLibraryHistory(db: Database.Database) {
  if (!db.open || db.readonly || db.inTransaction) return { deferred: true, processed: false };
  if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    return { deferred: true, processed: false };
  const timeout = db.pragma("busy_timeout", { simple: true }) as number;
  db.pragma("busy_timeout=0");
  try {
    return db
      .transaction(() => {
        const row = db
          .prepare(`SELECT document_id FROM content_history_versions
        WHERE retired=0 AND json_extract(metadata,'$.kind')!='baseline'
        GROUP BY document_id HAVING count(*)>@keep LIMIT 1`)
          .get({ keep: policy.retainedRecords }) as { document_id: string } | undefined;
        if (!row) return { deferred: false, processed: false };
        return { deferred: false, processed: true, ...retainDocumentHistory(db, row.document_id) };
      })
      .immediate();
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string" &&
      /^(SQLITE_BUSY|SQLITE_LOCKED)/.test(error.code)
    )
      return { deferred: true, processed: false };
    throw error;
  } finally {
    if (db.open) db.pragma(`busy_timeout=${timeout}`);
  }
}
