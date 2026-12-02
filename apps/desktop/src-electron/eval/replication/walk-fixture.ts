import type Database from "better-sqlite3";
import {
  walkVisitsReplicationPolicy,
  walkDailyDeckReplicationPolicy,
  walkTargetTables,
} from "@tau/db-schema/schema/main/50_learning.replication";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { readReplicationCatalog } from "@tau/database-replication/catalog";

export function walkPolicies(db: Database.Database) {
  const policies = noteValidationPolicies(readReplicationCatalog(db), false, true);
  const variants = Object.fromEntries(
    Object.entries(walkTargetTables).filter(([, target]) => ["cards", "articles"].includes(target))
  );
  policies.walk_visits = {
    ...walkVisitsReplicationPolicy,
    references: walkVisitsReplicationPolicy.references.map(reference => ({
      ...reference,
      variants,
    })),
  };
  policies.walk_daily_decks = {
    ...walkDailyDeckReplicationPolicy,
    jsonReferences: {
      items: walkDailyDeckReplicationPolicy.jsonReferences.items.map(reference => ({
        ...reference,
        variants,
      })),
    },
  };
  return policies;
}
