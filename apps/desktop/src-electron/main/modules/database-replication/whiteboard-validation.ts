import type Database from "better-sqlite3";
import * as Y from "yjs";
import {
  WhiteboardModel,
  collectWhiteboardRelations,
  collectWhiteboardDocumentResources,
} from "@tau/collaboration";
import { auditMainReplicationCatalog } from "@tau/db-schema/main-replication";
import { entityIdentityReplicationPolicy } from "@tau/db-schema/schema/main/11_content_contracts.replication";
import type { TableDefinition, TablePolicy } from "@tau/db-schema/replication";
import { ContentIdentityTable } from "../tables/content-identity";

export const whiteboardValidationTables = [
  "entity_identities",
  "library_identity",
  "white_board_contents",
  "white_boards",
  "whiteboard_documents",
] as const;
export function whiteboardValidationPolicies(
  catalog: readonly TableDefinition[]
): Record<string, TablePolicy> {
  const audit = auditMainReplicationCatalog(catalog),
    policies: Record<string, TablePolicy> = Object.fromEntries(
      catalog.map(table => [table.name, { scope: "local" }])
    );
  for (const name of whiteboardValidationTables) policies[name] = audit.policies[name] ?? {};
  policies.library_identity = {
    identity: "natural",
    columnScopes: { confirmed_snapshot: "local" },
  };
  policies.whiteboard_document_pages = { scope: "projection" };
  policies.whiteboard_entity_relations = { scope: "projection" };
  policies.entity_identities = {
    ...entityIdentityReplicationPolicy,
    references: [
      {
        ...entityIdentityReplicationPolicy.references[0],
        targetTable: "white_boards",
        variants: { whiteboard: "white_boards", "whiteboard-content": "white_board_contents" },
      },
    ],
  };
  return policies;
}
export function validateWhiteboardConnection(db: Database.Database, joining: boolean): void {
  const validateState = (state: Uint8Array) => {
    const doc = new Y.Doc({ gc: false }),
      model = new WhiteboardModel(doc);
    try {
      Y.applyUpdate(doc, state);
      if (
        doc.share.has("meta") ||
        collectWhiteboardRelations(model, true).length ||
        collectWhiteboardDocumentResources(doc).length
      )
        throw new Error("白板复制验证尚未接管共享、内嵌实体或附件，原材料保留");
    } finally {
      model.dispose();
      doc.destroy();
    }
  };
  if (
    db.prepare("SELECT 1 FROM whiteboard_documents WHERE board_id IS NULL LIMIT 1").get() ||
    db
      .prepare(
        "SELECT 1 FROM white_boards b WHERE NOT EXISTS(SELECT 1 FROM whiteboard_documents d WHERE d.board_id=b.id) LIMIT 1"
      )
      .get() ||
    db
      .prepare(
        "SELECT 1 FROM white_board_contents c WHERE page_key IS NULL OR NOT EXISTS(SELECT 1 FROM whiteboard_document_pages p WHERE p.content_id=c.id) LIMIT 1"
      )
      .get()
  )
    throw new Error("白板复制验证尚未接管独立嵌入页或旧快照，原材料保留");
  if (
    db
      .prepare(
        "SELECT 1 FROM entity_identities WHERE entity_kind NOT IN('whiteboard','whiteboard-content') LIMIT 1"
      )
      .get()
  )
    throw new Error("白板复制验证尚未接管其他实体，原材料保留");
  for (const row of db.prepare("SELECT state FROM whiteboard_documents").all() as {
    state: Buffer;
  }[]) {
    validateState(row.state);
  }
  db.function("tau_replica_whiteboard_ready", state => {
    if (!(state instanceof Uint8Array) && !Buffer.isBuffer(state))
      throw new Error("白板复制状态不是二进制");
    validateState(state);
    return 1;
  });
  for (const action of ["INSERT", "UPDATE"]) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS tau_replica_board_state_${action} BEFORE ${action} ON main.whiteboard_documents BEGIN
      SELECT RAISE(ABORT,'白板复制验证尚未接管独立嵌入页') WHERE NEW.board_id IS NULL;
      SELECT tau_replica_whiteboard_ready(NEW.state);END;`);
    db.exec(
      `CREATE TEMP TRIGGER IF NOT EXISTS tau_replica_board_page_${action} BEFORE ${action} ON main.white_board_contents WHEN NEW.page_key IS NULL BEGIN SELECT RAISE(ABORT,'白板复制验证尚未接管旧快照页');END;`
    );
    db.exec(
      `CREATE TEMP TRIGGER IF NOT EXISTS tau_replica_board_entity_${action} BEFORE ${action} ON main.entity_identities WHEN NEW.entity_kind NOT IN('whiteboard','whiteboard-content') BEGIN SELECT RAISE(ABORT,'白板复制验证尚未接管其他实体');END;`
    );
  }
  if (!joining && !db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    ContentIdentityTable.establishBaseline(db);
}
