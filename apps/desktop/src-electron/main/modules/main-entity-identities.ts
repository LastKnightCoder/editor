import type Database from "better-sqlite3";

/** 独立建立的稳定名称可以共指同一实体，升级保留全部名称和退役记录。 */
export function upgradeEntityIdentities(db: Database.Database, schema: string): void {
  if (!db.inTransaction) throw new Error("实体身份升级必须在开库事务内执行");
  const index = db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE type='index' AND name='idx_entity_identities_active'"
    )
    .pluck()
    .get();
  if (typeof index === "string" && /CREATE\s+UNIQUE\s+INDEX/i.test(index))
    db.exec("DROP INDEX idx_entity_identities_active");
  for (const [, trigger] of schema.matchAll(
    /CREATE TRIGGER IF NOT EXISTS (trg_entity_identity_\w+_delete)\b/g
  ))
    db.exec(`DROP TRIGGER IF EXISTS "${trigger}"`);
}
