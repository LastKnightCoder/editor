import type Database from "better-sqlite3";
import type { CapturedRow } from "../driver";
import type { ReplicaProjector } from "../projections";
import type { ReplicationProfile } from "@tau/db-schema/replication";

/** 新到历史只追加本机序号；UI 已持有的版本游标不随重放改变。 */
export function historyReplicaProjection(
  db: Database.Database,
  profile: ReplicationProfile
): ReplicaProjector {
  const table = profile.tables.find(table => table.name === "content_history_versions");
  const documentIndex = table?.columns.findIndex(column => column.name === "document_id") ?? -1;
  const documents = (changes: readonly CapturedRow[] | undefined) => {
    if (changes === undefined)
      return db
        .prepare("SELECT DISTINCT document_id FROM content_history_versions WHERE sequence=-1")
        .pluck()
        .all() as string[];
    return [
      ...new Set(
        changes
          .filter(change => change.table === table?.name)
          .flatMap(change => [change.oldValues[documentIndex], change.newValues[documentIndex]])
          .filter((value): value is string => typeof value === "string")
      ),
    ];
  };
  return {
    tables: table ? [table.name] : [],
    apply(changes) {
      if (!table) return [];
      let changed = false;
      for (const document of documents(changes)) {
        let sequence = Number(
          db
            .prepare(
              "SELECT COALESCE(MAX(sequence),-1) FROM content_history_versions WHERE document_id=?"
            )
            .pluck()
            .get(document)
        );
        const pending = db
          .prepare(
            "SELECT id FROM content_history_versions WHERE document_id=? AND sequence=-1 ORDER BY id"
          )
          .pluck()
          .all(document) as string[];
        for (const id of pending) {
          sequence++;
          if (!Number.isSafeInteger(sequence)) throw new Error("正文历史序号超过本机范围");
          db.prepare(
            "UPDATE content_history_versions SET sequence=? WHERE id=? AND sequence=-1"
          ).run(sequence, id);
          changed = true;
        }
      }
      return changed ? [table.name] : [];
    },
  };
}
