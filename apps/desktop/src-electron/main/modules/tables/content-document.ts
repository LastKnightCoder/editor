import { createContentDocumentTable } from "@tau/database-replication/main/content-document";
import { assertReplicaContentResources } from "../content-runtime/resource-input-guard";
import { applyContentEntityRelations } from "./content-entity-relations";
import { recordClosedContent } from "../content-runtime/closed-content-history";

export const ContentDocumentTable = createContentDocumentTable({
  assertResources: assertReplicaContentResources,
  applyRelations: applyContentEntityRelations,
  recordClosed: recordClosedContent,
});
