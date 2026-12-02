import type { MainReplicationDeclarations } from "../../main-replication";
import { sqlValue, type TablePolicy } from "../../replication";

export const databaseItemReplicationPolicy = {
  allocator: "project",
  references: [
    {
      columns: ["data_table_id"],
      targetTable: "data_tables",
      targetColumns: ["id"],
      retains: true,
      emptyValues: [[sqlValue(0n)]],
    },
  ],
} satisfies TablePolicy;

export const vibeLearningProjectReplicationPolicy = {
  allocator: "project",
  references: [
    {
      columns: ["last_open_item_id"],
      targetTable: "vibe_learning_resources",
      targetColumns: ["id"],
      discriminator: "last_open_kind",
      variants: { resource: "vibe_learning_resources", note: "vl_note" },
      required: false,
    },
  ],
  atomicGroups: [["last_open_time", "last_open_kind", "last_open_item_id"]],
} satisfies TablePolicy;

export default {
  database_item: {
    policy: databaseItemReplicationPolicy,
    pending: ["完整共享编号域、内联描述资源、动态表拥有者及查询／视图生命周期尚未接管"],
  },
  vibe_learning_project: {
    policy: vibeLearningProjectReplicationPolicy,
    pending: ["完整共享编号域、内联描述资源、项目会话与磁盘材料生命周期尚未接管"],
  },
} satisfies MainReplicationDeclarations;
