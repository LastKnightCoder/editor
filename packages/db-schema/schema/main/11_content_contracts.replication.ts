import type { MainReplicationDeclarations } from "../../main-replication";
import { sqlValue, type TablePolicy } from "../../replication";

export const contentDocumentReplicationPolicy = {
  identity: "natural",
  triggerRoles: {
    dc_content_documents_insert: "notification",
    dc_content_documents_update: "notification",
    dc_content_documents_delete: "notification",
  },
  columnScopes: {
    format_version: "projection",
    contract_ids: "projection",
    revision: "projection",
    state_established: "projection",
  },
  columnDefaults: {
    format_version: sqlValue(4n),
    contract_ids: sqlValue("[]"),
    revision: sqlValue(""),
    state_established: sqlValue(1n),
  },
} satisfies TablePolicy;

export const contentStateReplicationPolicy = {
  identity: "natural",
  codecs: { state: "node-document@3" },
  codecReferences: {
    state: [
      { targetTable: "entity_identities", required: false },
      { targetTable: "resource_blobs", required: true },
    ],
  },
  columnScopes: { projection_revision: "projection", state_hash: "projection" },
  columnDefaults: { projection_revision: sqlValue(""), state_hash: sqlValue("") },
  triggerRoles: { content_document_state_established: "projection" },
} satisfies TablePolicy;

export const entityIdentityReplicationPolicy = {
  identity: "natural",
  atomicGroups: [["entity_kind", "local_id", "created_at"]],
  references: [
    {
      columns: ["local_id"],
      targetTable: "contents",
      targetColumns: ["id"],
      discriminator: "entity_kind",
      required: false,
      variants: {
        content: "contents",
        card: "cards",
        article: "articles",
        "project-item": "project_item",
        "whiteboard-content": "white_board_contents",
        "data-table": "data_tables",
        "diary-moment": "diary_segments",
        whiteboard: "white_boards",
        "video-note": "video_notes",
        pdf: "pdfs",
      },
    },
  ],
} satisfies TablePolicy;

export default {
  library_identity: { pending: ["资料库配对与共同初始化基线尚未装配"] },
  content_documents: {
    pending: ["完整正文引用、历史、资源及全部生产者尚未接入通用复制"],
    policy: contentDocumentReplicationPolicy,
  },
  content_document_states: {
    pending: ["完整内嵌拥有者、资源和移动自动复制尚未接管"],
    policy: contentStateReplicationPolicy,
  },
  entity_identities: {
    pending: ["全部实体目标与旧复制日志身份转换尚未装配"],
    policy: entityIdentityReplicationPolicy,
  },
  content_entity_relations: {
    policy: { scope: "projection" },
    pending: ["正文协同引用的完整目标持有与接收投影尚未装配"],
  },
} satisfies MainReplicationDeclarations;
