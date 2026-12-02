import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  document_task_identities: {
    policy: { scope: "local" },
    pending: ["本机读取身份的完整task_id来源与旧投影准备仍待核验，不允许先清空重建"],
  },
  document_task_projection_state: { policy: { scope: "local" } },
  document_task_projection_errors: { policy: { scope: "local" } },
} satisfies MainReplicationDeclarations;
