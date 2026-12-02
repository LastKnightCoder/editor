import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import declarations from "@tau/db-schema/schema/main/10_core.replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import {
  ReplicaStore,
  type ReplicaStoreOptions,
} from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import type { ReplicaDriver as SqlReplicaDriver } from "@tau/database-replication/driver";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { binding } from "./fixture";

export const subjectTable =
  "CREATE TABLE IF NOT EXISTS custom_subject(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL)";
const stores: ReplicaStore[] = [];
export function closeOperationSubjectReplicas() {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
}
export function operationSubjectPolicies(driver: SqlReplicaDriver): Record<string, TablePolicy> {
  return Object.fromEntries(
    readReplicationCatalog(driver.db).map(table => [
      table.name,
      table.name === "operation"
        ? {
            ...declarations.operation.policy,
            jsonReferences: {
              subject: declarations.operation.policy.jsonReferences.subject.map(reference => ({
                ...reference,
                targetTable: "custom_subject",
              })),
            },
          }
        : {
            scope:
              table.name === "custom_subject"
                ? "fact"
                : table.name === "operation_daily_counts"
                  ? "projection"
                  : "local",
          },
    ])
  );
}
export async function operationSubjectReplica(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  options: ReplicaStoreOptions = {}
) {
  const driver = new ReplicaDriver({ nativeBinding: binding }, filename);
  driver.db.exec(MAIN_SQL);
  driver.db.exec(subjectTable);
  try {
    const store = await ReplicaStore.open(
      driver,
      { source: "operation-subject", epoch: "epoch", actor },
      operationSubjectPolicies(driver),
      checkpoint,
      undefined,
      standardReplicaCodecs,
      { projector: operationCountProjection, ...options }
    );
    stores.push(store);
    return store;
  } catch (error) {
    driver.close();
    throw error;
  }
}
