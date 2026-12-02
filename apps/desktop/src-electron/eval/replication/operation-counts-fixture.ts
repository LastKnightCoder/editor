import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import declarations from "@tau/db-schema/schema/main/10_core.replication";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import {
  ReplicaStore,
  type ReplicaStoreOptions,
} from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { binding } from "./fixture";

const stores: ReplicaStore[] = [];
export function closeOperationReplicas() {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
}
export function operationCountPolicies(driver: ReplicaDriver): Record<string, TablePolicy> {
  return Object.fromEntries(
    readReplicationCatalog(driver.db).map(table => [
      table.name,
      table.name === "operation"
        ? { ...declarations.operation.policy, appendOnly: false, jsonReferences: {}, codecs: {} }
        : { scope: table.name === "operation_daily_counts" ? "projection" : "local" },
    ])
  );
}
export async function operationCountReplica(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  options: ReplicaStoreOptions = {}
) {
  const driver = new ReplicaDriver({ nativeBinding: binding }, filename);
  driver.db.exec(MAIN_SQL);
  const policies = operationCountPolicies(driver);
  try {
    const store = await ReplicaStore.open(
      driver,
      { source: "operation-counts", epoch: "epoch", actor },
      policies,
      checkpoint,
      undefined,
      undefined,
      { ...options, projector: operationCountProjection }
    );
    stores.push(store);
    store.reconcile();
    return { store, db: managedReplicaDatabase(store), policies };
  } catch (error) {
    driver.close();
    throw error;
  }
}
