import Database from "better-sqlite3";
import * as Y from "yjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WhiteboardModel } from "@tau/collaboration";
import { prepareWhiteboardContract } from "@tau/db-schema/content-contracts";
import type { ReplicaCheckpoint } from "@tau/db-schema/replication";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { WhiteboardDocumentRepository } from "../../main/modules/whiteboard-documents/repository";
import { stateHash } from "../../main/modules/whiteboard-documents/journal";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { whiteboardValidationPolicies } from "../../main/modules/database-replication/whiteboard-validation";
import { whiteboardReplicaProjection } from "../../main/modules/database-replication/whiteboard-projection";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { namespace } from "./fixture";

export const cleanup: (() => void)[] = [];
export function closeWhiteboardHosts() {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
}
export function directory() {
  const path = mkdtempSync(join(tmpdir(), "tau-board-host-"));
  cleanup.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
export const policies = (database: Database.Database) =>
  whiteboardValidationPolicies(readReplicationCatalog(database));
export async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  path = ":memory:",
  control = { fail: false },
  fullReplay = false
) {
  const database = new Database(path);
  database.exec(schema);
  if (!checkpoint && !database.prepare("SELECT 1 FROM replica_state").get())
    ContentIdentityTable.establishBaseline(database);
  const declaration = policies(database),
    store = await ReplicaStore.open(
      new ReplicaDriver({}, database),
      { ...namespace, actor },
      declaration,
      checkpoint,
      undefined,
      desktopReplicaCodecs,
      {
        eventWindow: fullReplay ? false : undefined,
        projector(db, profile) {
          const projection = whiteboardReplicaProjection(db, profile);
          return {
            tables: projection.tables,
            apply(changes) {
              const tables = projection.apply(changes);
              if (control.fail) throw new Error("board projection interrupted");
              return tables;
            },
          };
        },
      }
    );
  cleanup.push(() => {
    if (database.open) store.close();
  });
  store.reconcile();
  return { store, db: managedReplicaDatabase(store), declaration };
}
export function board(state?: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  if (state) Y.applyUpdate(doc, state);
  const model = new WhiteboardModel(doc);
  cleanup.push(() => {
    model.dispose();
    doc.destroy();
  });
  return model;
}
export function repository(db: Database.Database) {
  const ordinary = new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => target.prepare(sql).safeIntegers(false);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new WhiteboardDocumentRepository(ordinary, "library");
}
export function update(db: Database.Database, model: WhiteboardModel, documentId = "document") {
  const repo = repository(db),
    stored = repo.read(documentId);
  if (!stored) throw new Error("missing board");
  repo.project(
    {
      ...stored,
      revision: stored.revision + 1,
      hash: stateHash(Y.encodeStateAsUpdate(model.doc)),
      projectedRevision: stored.revision,
      projectedHash: stored.hash,
    },
    model
  );
}
export async function create(db: Database.Database, documentId = "document") {
  const model = board(),
    shape = await prepareWhiteboardContract("host-test", {
      type: "test.shape",
      dataVersion: 1,
      structure: { text: "plain" },
    });
  await model.installContracts({ [shape.id]: shape.contract });
  const [page, second] = model.submit(
    [
      { type: "create_page", title: "一" },
      { type: "create_page", title: "二" },
    ],
    "seed"
  ).createdIds;
  const id = model.submit(
    [
      {
        type: "create",
        contractId: shape.id,
        parent: { kind: "page", id: page },
        data: {},
        body: "真实白板",
        geometry: { x: 0, y: 0, width: 100, height: 80, rotation: 0 },
      },
    ],
    "seed"
  ).createdIds[0];
  const document = repository(db).create(documentId, model, "board");
  return { model, shape: shape.id, page, second, id, document };
}
