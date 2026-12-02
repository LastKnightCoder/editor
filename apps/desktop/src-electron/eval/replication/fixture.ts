import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type Database from "better-sqlite3";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import {
  ReplicaStore,
  type ReplicaStoreOptions,
} from "@tau/database-replication/store";
import type {
  ReplicaCheckpoint,
  ReplicaCheckpointSource,
  TablePolicy,
} from "@tau/db-schema/replication";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const require = createRequire(resolve(root, "apps/desktop/package.json"));
export const binding = resolve(
  dirname(require.resolve("better-sqlite3/package.json")),
  "build/Release/better_sqlite3.node"
);
export const schema = `
CREATE TABLE folders(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL UNIQUE);
CREATE TABLE notes(id INTEGER PRIMARY KEY AUTOINCREMENT,folder_id INTEGER REFERENCES folders(id),title TEXT NOT NULL UNIQUE,body TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),completed_at INTEGER,CHECK((done=0 AND completed_at IS NULL) OR (done=1 AND completed_at IS NOT NULL)));
CREATE TABLE links(note_id INTEGER NOT NULL REFERENCES notes(id),kind TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(kind,note_id));
CREATE TABLE opaque(id INTEGER PRIMARY KEY AUTOINCREMENT,bits BLOB,wide INTEGER,real_value REAL,nullable TEXT);
`;
export const policies: Record<string, TablePolicy> = {
  notes: { atomicGroups: [["done", "completed_at"]] },
};
export const namespace = { source: randomUUID(), epoch: randomUUID() };
export async function peer(
  checkpoint?: ReplicaCheckpoint | ReplicaCheckpointSource,
  filename = ":memory:",
  actor: string = randomUUID(),
  options?: {
    initialize?(db: Database.Database): void;
    policies?: Record<string, TablePolicy>;
    storeOptions?: ReplicaStoreOptions;
    codecs?: import("@tau/db-schema/replication").ReplicaCodecs;
  }
): Promise<ReplicaStore> {
  const driver = new ReplicaDriver({ nativeBinding: binding }, filename);
  driver.db.exec(schema.replaceAll("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS "));
  options?.initialize?.(driver.db);
  try {
    return await ReplicaStore.open(
      driver,
      { ...namespace, actor },
      options?.policies ?? policies,
      checkpoint,
      undefined,
      options?.codecs,
      options?.storeOptions
    );
  } catch (error) {
    driver.close();
    throw error;
  }
}
export async function exchange(
  source: ReplicaStore,
  target: ReplicaStore,
  reverse = false
): Promise<void> {
  const frames = source.frames();
  if (reverse) frames.reverse();
  for (const frame of frames) await target.receive(frame);
  target.reconcile();
}
export const visible = (store: ReplicaStore) =>
  store
    .logicalRows()
    .filter(row => !row.deleted)
    .map(row => ({
      ref: row.ref,
      fields: Object.fromEntries(
        Object.entries(row.fields).map(([id, field]) => [id, field.value])
      ),
    }));
