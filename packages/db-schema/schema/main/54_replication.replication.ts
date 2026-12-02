import { replicaMetadataPolicies } from "../../replication";
import type { MainReplicationDeclarations } from "../../main-replication";

export default Object.fromEntries(
  Object.entries(replicaMetadataPolicies).map(([name, policy]) => [name, { policy }])
) satisfies MainReplicationDeclarations;
