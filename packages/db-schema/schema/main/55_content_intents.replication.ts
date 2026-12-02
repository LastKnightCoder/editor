import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  content_document_intents: { policy: { scope: "local" } },
  content_document_cache_receipts: { policy: { scope: "local" } },
} satisfies MainReplicationDeclarations;
