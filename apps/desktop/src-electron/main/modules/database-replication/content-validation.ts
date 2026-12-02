import { auditMainReplicationCatalog } from "@tau/db-schema/main-replication";
import type { TableDefinition, TablePolicy } from "@tau/db-schema/replication";
import { ContentIdentityTable } from "../tables/content-identity";
import type Database from "better-sqlite3";
import { entityIdentityReplicationPolicy } from "@tau/db-schema/schema/main/11_content_contracts.replication";

export const noteValidationTables = [
  "articles",
  "cards",
  "content_document_states",
  "content_documents",
  "content_history_versions",
  "content_history_retirements",
  "contents",
  "entity_identities",
  "library_identity",
  "todo_group",
  "todo_item",
  "todo_note_link",
] as const;
export const resourceNoteValidationTables = [
  ...noteValidationTables,
  "resource_blobs",
  "content_history_resources",
] as const;
const projectionTables = [
  "content_contract_definitions",
  "content_document_blocks",
  "content_document_node_blocks",
  "content_document_block_counts",
  "content_entity_relations",
];

/** 正文接线验证保留完整主库门禁，其他业务及外部资源不进入这份局部资料。 */
export function noteValidationPolicies(
  catalog: readonly TableDefinition[],
  includeHistory = false,
  includeResources = false
): Record<string, TablePolicy> {
  const audit = auditMainReplicationCatalog(catalog);
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    catalog.map(table => [table.name, { scope: "local" }])
  );
  for (const name of noteValidationTables)
    if (
      includeHistory ||
      !["content_history_versions", "content_history_retirements"].includes(name)
    )
      policies[name] = audit.policies[name] ?? {};
  if (includeResources) {
    policies.resource_blobs = audit.policies.resource_blobs;
    if (includeHistory)
      policies.content_history_resources = audit.policies.content_history_resources;
  } else
    policies.content_document_states = {
      ...policies.content_document_states,
      codecs: { state: "node-document@2" },
      codecReferences: { state: [{ targetTable: "entity_identities", required: false }] },
    };
  for (const name of projectionTables) policies[name] = { scope: "projection" };
  policies.library_identity = {
    identity: "natural",
    columnScopes: { confirmed_snapshot: "local" },
    atomicGroups: [["source_id", "baseline_id", "create_time"]],
  };
  policies.entity_identities = {
    ...entityIdentityReplicationPolicy,
    references: [
      {
        ...entityIdentityReplicationPolicy.references[0],
        variants: { content: "contents", card: "cards", article: "articles" },
      },
    ],
  };
  return policies;
}

export function validateNoteConnection(database: Database.Database, joining: boolean): void {
  const unsupported =
    "type IS NOT 'normal' OR due_at IS NOT NULL OR start_at IS NOT NULL OR remind_before IS NOT NULL";
  if (database.prepare(`SELECT 1 FROM todo_item WHERE ${unsupported} LIMIT 1`).get())
    throw new Error("正文复制验证尚未包括带日期、提醒或周期规则的待办，原数据保留");
  for (const action of ["INSERT", "UPDATE"])
    database.exec(`CREATE TEMP TRIGGER IF NOT EXISTS tau_replica_note_todo_${action.toLowerCase()} BEFORE ${action} ON main.todo_item
    WHEN NEW.type IS NOT 'normal' OR NEW.due_at IS NOT NULL OR NEW.start_at IS NOT NULL OR NEW.remind_before IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'正文复制验证尚未包括带日期、提醒或周期规则的待办');END`);
  if (
    database.prepare("SELECT 1 FROM collaboration_bindings LIMIT 1").get() ||
    database.prepare("SELECT 1 FROM content_entity_relations LIMIT 1").get()
  )
    throw new Error("正文复制验证暂不支持共享绑定或内嵌实体，原数据保留");
  if (
    database
      .prepare(
        "SELECT 1 FROM entity_identities WHERE entity_kind NOT IN('card','content','article') LIMIT 1"
      )
      .get()
  )
    throw new Error("正文复制验证尚未包括其他实体种类，原数据保留");
  if (!joining && !database.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    ContentIdentityTable.establishBaseline(database);
}
