import type { MainReplicationDeclarations } from "../../main-replication";
import type { TablePolicy } from "../../replication";

export const contentHistoryReplicationPolicy = {
  identity: "natural",
  columnScopes: { sequence: "projection" },
  atomicGroups: [
    [
      "document_id",
      "version_key",
      "previous_id",
      "target_id",
      "checkpoint",
      "metadata",
      "state",
      "retired",
    ],
  ],
} satisfies TablePolicy;

export default {
  content_history_resources: {
    policy: {
      identity: "natural",
      codecs: { data: "history-resources@1" },
      jsonReferences: { data: [{ path: ["resources", "*"], targetTable: "resource_blobs" }] },
    },
    pending: ["完整历史资源准备及移动生命周期尚未装配"],
  },
  content_document_history_receipts: { policy: { scope: "local" } },
  content_history_versions: {
    policy: contentHistoryReplicationPolicy,
    pending: ["全部历史准备、发布水位和移动运行时尚未完成接线"],
  },
} satisfies MainReplicationDeclarations;
