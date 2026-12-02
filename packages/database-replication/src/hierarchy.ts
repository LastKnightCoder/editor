import type Database from "better-sqlite3";
import { canonicalJson, sqlValue, type ReplicationProfile } from "@tau/db-schema/replication";
import { quoteIdentifier } from "./catalog";
import type { NativeScalar } from "./driver";

/** 在最终候选上核验父链；同一事务可同时迁移完整子树。 */
export function validateReplicaHierarchies(
  db: Database.Database,
  profile: ReplicationProfile
): void {
  for (const table of profile.tables) {
    const hierarchy = table.hierarchy;
    if (!hierarchy) continue;
    const primary = table.primaryKey[0];
    if (!primary) throw new Error("复制树主键缺失");
    const rows = db
      .prepare(
        `SELECT ${[primary, hierarchy.parent, ...(hierarchy.partition ?? [])].map(quoteIdentifier).join(",")} FROM ${quoteIdentifier(table.name)}`
      )
      .raw()
      .all() as NativeScalar[][];
    const key = (value: NativeScalar | undefined) => {
      if (value === undefined) throw new Error("复制树字段缺失");
      return canonicalJson(sqlValue(value));
    };
    const forest = new Map(rows.map(row => [key(row[0]), row]));
    const visited = new Set<string>();
    for (const row of rows) {
      const path = new Set<string>();
      let current: NativeScalar[] | undefined = row;
      while (current) {
        const id = key(current[0]);
        if (visited.has(id)) break;
        if (path.has(id)) throw new Error(`复制树存在循环: ${table.name}`);
        path.add(id);
        if (current[1] === null) break;
        const ancestor = forest.get(key(current[1]));
        if (!ancestor) throw new Error(`复制树父级不存在: ${table.name}`);
        if (
          canonicalJson(current.slice(2).map(sqlValue)) !==
          canonicalJson(ancestor.slice(2).map(sqlValue))
        )
          throw new Error(`复制树跨越分区: ${table.name}`);
        current = ancestor;
      }
      for (const id of path) visited.add(id);
    }
  }
}
