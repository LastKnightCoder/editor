import type Database from "better-sqlite3";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import declarations from "@tau/db-schema/schema/main/57_recovery_records.replication";
import recoveryDeclarations from "@tau/db-schema/schema/main/59_operation_recovery.replication";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import type {
  ReplicaCheckpoint,
  ReplicaCheckpointSource,
  TablePolicy,
} from "@tau/db-schema/replication";
import {
  ReplicaStore,
  type ReplicaStoreOptions,
} from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { operationCountProjection } from "../../main/modules/database-replication/operation-count-projection";
import { operationSubjectPolicies, subjectTable } from "./operation-subject-fixture";
import { binding } from "./fixture";
const stores: ReplicaStore[] = [];
export function closeOperationRecoveryReplicas() {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
}
export async function operationRecoveryReplica(
  actor: string,
  checkpoint?: ReplicaCheckpoint | ReplicaCheckpointSource,
  initialize?: (db: Database.Database) => void,
  filename = ":memory:",
  options: ReplicaStoreOptions = {}
) {
  const driver = new ReplicaDriver({ nativeBinding: binding }, filename);
  driver.db.exec(MAIN_SQL);
  driver.db.exec(subjectTable);
  initialize?.(driver.db);
  const policies: Record<string, TablePolicy> = {
    ...operationSubjectPolicies(driver),
    ...Object.fromEntries(
      Object.entries({ ...declarations, ...recoveryDeclarations }).map(([name, value]) => [
        name,
        value.policy,
      ])
    ),
  };
  try {
    const store = await ReplicaStore.open(
      driver,
      { source: "recovery-activity", epoch: "epoch", actor },
      policies,
      checkpoint,
      undefined,
      standardReplicaCodecs,
      { projector: operationCountProjection, ...options }
    );
    stores.push(store);
    return { store, policies };
  } catch (error) {
    driver.close();
    throw error;
  }
}
export function copyRecoveryFacts(source: Database.Database, target: Database.Database) {
  for (const table of ["recovery_records", "recovery_record_parts", "operation_recovery"]) {
    const rows = source.prepare(`SELECT * FROM ${table}`).all() as Record<
      string,
      null | number | bigint | string | Buffer
    >[];
    for (const row of rows) {
      const names = Object.keys(row);
      target
        .prepare(
          `INSERT INTO ${table}(${names.join(",")})VALUES(${names.map(() => "?").join(",")})`
        )
        .run(...names.map(name => row[name]));
    }
  }
}
