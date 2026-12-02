import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import { quoteIdentifier } from "./catalog";

/** 在事务最终状态核验逻辑唯一性，不要求改写含未决旧材料的物理表。 */
export function validateReplicaUniqueKeys(
  db: Database.Database,
  profile: ReplicationProfile
): void {
  for (const table of profile.tables) {
    for (const columns of table.unique ?? []) {
      const names = columns.map(quoteIdentifier);
      const duplicate = db
        .prepare(
          `SELECT 1 FROM ${quoteIdentifier(table.name)} WHERE ${names.map(name => `${name} IS NOT NULL`).join(" AND ")} GROUP BY ${names.join(",")} HAVING count(*)>1 LIMIT 1`
        )
        .get();
      if (duplicate)
        throw Object.assign(new Error(`复制唯一约束失败: ${table.name}(${columns.join(",")})`), {
          code: "declared-unique-constraint",
        });
    }
  }
}
