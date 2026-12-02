import type { TablePolicy } from "./profile";

export const REPLICA_METADATA = [
  "replica_state",
  "replica_identity",
  "replica_events",
  "replica_inbox",
  "replica_outbox",
  "replica_applications",
  "replica_rows",
  "replica_publications",
  "replica_publication_members",
  "replica_publication_pending",
  "replica_publication_links",
  "replica_publication_disputes",
  "replica_install_context",
  "replica_capture_state",
  "replica_capture_batches",
  "replica_capture_parts",
] as const;

export const replicaMetadataPolicies: Readonly<Record<string, TablePolicy>> = Object.fromEntries(
  REPLICA_METADATA.map(table => [table, { scope: "local" as const }])
);
