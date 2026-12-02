import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  data_change_log: { policy: { scope: "local" } },
  data_change_state: { policy: { scope: "local" } },
} satisfies MainReplicationDeclarations;
