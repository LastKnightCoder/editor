import Database from "better-sqlite3";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import declarations from "@tau/db-schema/schema/main/50_learning.replication";
import type {
  ReplicaCheckpoint,
  ReplicaCheckpointSource,
  TablePolicy,
} from "@tau/db-schema/replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import {
  ReplicaStore,
  type ReplicaStoreOptions,
} from "@tau/database-replication/store";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import type { ExcerptInput } from "@/entity/excerpt/types";

export const excerptInput = (
  externalId: string,
  quote = "原始摘录",
  extra: Partial<ExcerptInput> = {}
): ExcerptInput => ({
  externalId,
  quote,
  note: "",
  location: "第1页",
  url: "https://example.com/source",
  anchor: { local_id: 42, path: "provider://original", start: 0 },
  color: null,
  sourceTime: 100,
  ...extra,
});

const stores: ReplicaStore[] = [];
export function closeExcerptReplicas() {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
}
export function excerptPolicies(db: Database.Database): Record<string, TablePolicy> {
  const policies: Record<string, TablePolicy> = Object.fromEntries(
    readReplicationCatalog(db).map(table => [table.name, { scope: "local" }])
  );
  for (const table of ["excerpt", "excerpt_provider", "web_page", "weread_notebook"] as const)
    policies[table] = declarations[table].policy;
  return policies;
}
export async function excerptReplica(
  actor: string,
  checkpoint?: ReplicaCheckpoint | ReplicaCheckpointSource,
  filename = ":memory:",
  options: ReplicaStoreOptions & { initialize?(db: Database.Database): void } = {}
) {
  const db = new Database(filename);
  db.exec(MAIN_SQL);
  // 目标仍可保留自己的设备配置，事实表必须由共同检查点安装。
  if (checkpoint && !db.prepare("SELECT 1 FROM replica_state LIMIT 1").get())
    db.exec("DELETE FROM excerpt_provider");
  options.initialize?.(db);
  const driver = new ReplicaDriver({}, db),
    policies = excerptPolicies(db);
  try {
    const store = await ReplicaStore.open(
      driver,
      { source: "excerpt-library", epoch: "epoch", actor },
      policies,
      checkpoint,
      undefined,
      undefined,
      options
    );
    stores.push(store);
    return { store, policies, db: managedReplicaDatabase(store) };
  } catch (error) {
    driver.close();
    throw error;
  }
}
export type ExcerptReplica = Awaited<ReturnType<typeof excerptReplica>>;
export async function exchangeExcerpts(source: ExcerptReplica, target: ExcerptReplica) {
  for (const frame of source.store.frames().reverse()) await target.store.receive(frame);
  target.store.reconcile();
}
export function excerptView(db: Database.Database) {
  return db
    .prepare(
      "SELECT source_type,external_id,source_key,source_title,quote,note,location,url,anchor,color,source_time,create_time,update_time,is_deleted FROM excerpt ORDER BY source_type,external_id"
    )
    .all();
}
