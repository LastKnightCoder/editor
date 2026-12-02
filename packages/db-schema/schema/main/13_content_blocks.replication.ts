import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  content_document_blocks: {
    policy: { scope: "projection" },
    pending: ["旧分块可能是唯一当前正文，全部来源建立权威协同检查点前不能只作投影接管"],
  },
  content_document_node_blocks: { policy: { scope: "projection" } },
  content_document_block_counts: { policy: { scope: "projection" } },
  document_history_entries: {
    pending: ["运行时未归档历史须先保全为稳定历史链，全部缓存生产者尚未接管"],
  },
  document_history_payloads: { pending: ["未归档历史原分片及确认水位尚未与稳定归档全量接管"] },
} satisfies MainReplicationDeclarations;
