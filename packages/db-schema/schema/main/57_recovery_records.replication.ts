import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  recovery_records: {
    policy: {
      appendOnly: true,
      chunkedBlob: {
        partsTable: "recovery_record_parts",
        owner: "record_id",
        index: "part_index",
        data: "data",
        hash: "id",
        byteLength: "byte_length",
        partCount: "part_count",
        chunkBytes: 16384,
        format: {
          type: "sqlite-row@1",
          source: "source_id",
          component: "component_id",
          reason: "reason_code",
          table: "table_name",
        },
      },
      identity: "natural",
      atomicGroups: [
        ["source_id", "component_id", "reason_code", "table_name", "byte_length", "part_count"],
      ],
    },
  },
  recovery_record_parts: {
    policy: {
      appendOnly: true,
      identity: "natural",
      references: [
        { columns: ["record_id"], targetTable: "recovery_records", targetColumns: ["id"] },
      ],
    },
  },
} satisfies MainReplicationDeclarations;
