import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  project: { pending: ["共享分配器、项目关系／最近位置与表引用尚未接线"] },
  project_item: { pending: ["共享分配器、树关系与类型化正文／白板引用尚未接线"] },
  migration_meta: { policy: { scope: "local" } },
} satisfies MainReplicationDeclarations;
