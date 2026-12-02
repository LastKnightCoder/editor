import type { MainReplicationDeclarations } from "../../main-replication";
import { sqlValue, type TablePolicy } from "../../replication";

export const whiteboardDocumentReplicationPolicy = {
  identity: "natural",
  codecs: { state: "whiteboard-state@1" },
  codecReferences: { state: [{ targetTable: "entity_identities", required: false }] },
  atomicGroups: [["source_id", "baseline_id", "epoch", "creation_hash", "create_time"]],
  columnScopes: {
    board_created_at: "projection",
    revision: "projection",
    revision_hash: "projection",
    contracts: "projection",
    snapshot: "projection",
  },
  columnDefaults: {
    revision: sqlValue(0n),
    revision_hash: sqlValue(""),
    contracts: sqlValue("{}"),
    snapshot: sqlValue(""),
  },
} satisfies TablePolicy;

export default {
  whiteboard_documents: {
    policy: whiteboardDocumentReplicationPolicy,
    pending: ["原位会话接收、完整拥有者及共享基线转换未接通"],
  },
  whiteboard_document_pages: {
    policy: { scope: "projection" },
    pending: ["独立嵌入页和完整删除生命周期未接通"],
  },
  whiteboard_entity_relations: {
    policy: { scope: "projection" },
    pending: ["白板内嵌目标与全局持有计数未接通"],
  },
} satisfies MainReplicationDeclarations;
