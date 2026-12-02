import type Database from "better-sqlite3";
import declarations from "@tau/db-schema/schema/main/50_learning.replication";
import { vibeLearningProjectReplicationPolicy } from "@tau/db-schema/schema/main/31_module_split.replication";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { readReplicationCatalog } from "@tau/database-replication/catalog";

export function learningPolicies(db: Database.Database) {
  const policies = noteValidationPolicies(readReplicationCatalog(db), false, true);
  policies.vibe_learning_project = vibeLearningProjectReplicationPolicy;
  for (const name of [
    "vibe_learning_resources",
    "vl_note",
    "vl_quiz_set",
    "vl_quiz_item",
    "vl_quiz_record",
  ] as const)
    policies[name] = declarations[name].policy;
  return policies;
}
