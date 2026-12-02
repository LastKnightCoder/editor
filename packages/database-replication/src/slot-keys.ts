import type Database from "better-sqlite3";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import { quoteIdentifier } from "./catalog";

export function validateReplicaSlotKeys(db: Database.Database, profile: ReplicationProfile): void {
  for (const table of profile.tables) {
    if (!table.slotKey) continue;
    const name = quoteIdentifier(table.name),
      column = quoteIdentifier(table.slotKey);
    if (
      db
        .prepare(
          `SELECT 1 FROM ${name} WHERE ${column} IS NOT NULL AND (typeof(${column})<>'text' OR length(${column})=0) LIMIT 1`
        )
        .get()
    )
      throw new Error(`复制逻辑槽位无效: ${table.name}`);
    if (
      db
        .prepare(
          `SELECT 1 FROM ${name} WHERE ${column} IS NOT NULL GROUP BY ${column} HAVING count(*)>1 LIMIT 1`
        )
        .get()
    )
      throw new Error(`复制逻辑槽位重复，原资料保留: ${table.name}`);
  }
}
