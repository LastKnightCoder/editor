import type Database from "better-sqlite3";
import declarations, {
  entityLineageReplicationPolicy,
  lineageTargetTables,
} from "@tau/db-schema/schema/main/40_resource.replication";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { readReplicationCatalog } from "@tau/database-replication/catalog";

/** 局部网页与谱系验证沿用正文范围，完整目标类型及项目树继续由主库门禁约束。 */
export function webLineagePolicies(db: Database.Database) {
  const policies = noteValidationPolicies(readReplicationCatalog(db), false, true);
  policies.web_link = declarations.web_link.policy;
  policies.web_clip = declarations.web_clip.policy;
  policies.entity_lineage = {
    ...entityLineageReplicationPolicy,
    references: entityLineageReplicationPolicy.references.map(reference => ({
      ...reference,
      variants: Object.fromEntries(
        Object.entries(lineageTargetTables).filter(([, target]) =>
          ["cards", "articles", "web_clip"].includes(target)
        )
      ),
    })),
  };
  return policies;
}
