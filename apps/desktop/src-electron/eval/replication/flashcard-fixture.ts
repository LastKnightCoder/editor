import type Database from "better-sqlite3";
import declarations from "@tau/db-schema/schema/main/50_learning.replication";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { flashcardReplicaProjection } from "@tau/database-replication/main/flashcard-projection";
import type { ReplicationProfile } from "@tau/db-schema/replication";
import type { CapturedRow } from "@tau/database-replication/driver";

export function flashcardPolicies(db: Database.Database) {
  const policies = noteValidationPolicies(readReplicationCatalog(db), false, true);
  for (const name of [
    "flashcard_decks",
    "flashcards",
    "flashcard_reviews",
    "flashcard_references",
  ] as const)
    policies[name] = declarations[name].policy;
  return policies;
}
export function flashcardProjection(db: Database.Database, profile: ReplicationProfile) {
  const body = contentReplicaProjection(db, profile),
    cards = flashcardReplicaProjection(db, profile);
  return {
    tables: [...new Set([...body.tables, ...cards.tables])],
    apply(changes: readonly CapturedRow[] | undefined) {
      return [...new Set([...body.apply(changes), ...cards.apply(changes)])];
    },
  };
}
