import { expect } from "vitest";
import Database from "better-sqlite3";
import { createInitialNodeDocument } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import type { ReplicaCheckpoint, TablePolicy } from "@tau/db-schema/replication";
import type { ICreateContent } from "@/types/content";
import { dataTableReplicationPolicy } from "@tau/db-schema/schema/main/20_content.replication";
import { ensureMainSchema } from "../../main/modules/main-schema";
import ContentTable from "../../main/modules/tables/content";
import DataTableTable from "../../main/modules/tables/data-table";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { LocalContentSource } from "../../main/modules/content-runtime/local-content-source";
import { ContentDocumentStateTable } from "../../main/modules/tables/content-document-state";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { contentPublicationPolicy } from "../../main/modules/database-replication/content-publication";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
const cleanup: (() => void | Promise<void>)[] = [];
export const namespace = { source: "table-references", epoch: "epoch" };
export const columns = [
  { id: "name", title: "名称", type: "text" },
  { id: "body", title: "正文", type: "rich-text" },
  { id: "number", title: "数值", type: "number" },
];

export function ordinary(db: Database.Database) {
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => target.prepare(sql).safeIntegers(false);
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
export function policies(db: Database.Database): Record<string, TablePolicy> {
  const result = noteValidationPolicies(readReplicationCatalog(db));
  result.data_tables = dataTableReplicationPolicy;
  return result;
}
export async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  filename = ":memory:",
  control = { fail: false },
  fullReplay = false
) {
  const db = new Database(filename);
  ensureMainSchema(db);
  if (!checkpoint && !db.prepare("SELECT 1 FROM replica_state").get())
    ContentIdentityTable.establishBaseline(db);
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, db),
    { ...namespace, actor },
    policies(db),
    checkpoint,
    undefined,
    desktopReplicaCodecs,
    {
      eventWindow: fullReplay ? false : undefined,
      publicationPolicy: contentPublicationPolicy,
      projector(database, profile) {
        const projection = contentReplicaProjection(database, profile);
        return {
          tables: projection.tables,
          apply(changes) {
            const tables = projection.apply(changes);
            if (control.fail) throw new Error("table-reference projection interrupted");
            return tables;
          },
        };
      },
    }
  );
  cleanup.push(() => {
    if (db.open) store.close();
  });
  store.reconcile();
  return store;
}
export async function createBody(
  store: ReplicaStore,
  text: string | Pick<ICreateContent, "content" | "contracts">
) {
  const paragraph = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
    isVoid: false,
  });
  const db = ordinary(managedReplicaDatabase(store));
  const node = {
    type: "paragraph" as const,
    tauContract: paragraph.id,
    children: [{ type: "formatted" as const, text: typeof text === "string" ? text : "" }],
  };
  const id = ContentTable.createPendingContent(
    db,
    typeof text === "string"
      ? {
          content: [node],
          contracts: { [paragraph.id]: paragraph.contract },
        }
      : text
  );
  const repository = new LocalContentSource(db, "library", id);
  // 只为本次新建且未建立检查点的正文确认空缓存，存量材料沿正式保全入口处理。
  expect(
    db.prepare("SELECT state_established FROM content_documents WHERE content_id=?").pluck().get(id)
  ).toBe(0);
  const head = repository.head(),
    stored = repository.snapshot();
  if (!head?.librarySourceId || !stored || repository.checkpoint())
    throw new Error("新正文来源或初始状态不一致");
  const doc = await createInitialNodeDocument(
    { sourceId: head.librarySourceId, documentId: stored.documentId, revision: stored.revision },
    { title: "", content: stored.content, bannerBg: "", bannerPosition: "center" },
    stored.contracts
  );
  try {
    repository.commitCheckpoint({
      documentId: stored.documentId,
      librarySourceId: head.librarySourceId,
      revision: stored.revision,
      checkpoint: ContentDocumentStateTable.capture(doc),
      expectedTitle: "",
    });
  } finally {
    doc.destroy();
  }
  return id;
}
export function table(db: Database.Database, marker = "row") {
  const id = Number(
    db
      .prepare(
        "SELECT id FROM data_tables WHERE EXISTS(SELECT 1 FROM json_each(rows) WHERE json_extract(value,'$.id')=?)"
      )
      .pluck()
      .get(marker)
  );
  const value = DataTableTable.getById(ordinary(db), id);
  if (!value) throw new Error("missing referenced table");
  return value;
}
export function bodyText(db: Database.Database, id: number) {
  const stored = ContentDocumentTable.read(ordinary(db), id);
  if (!stored) throw new Error("missing referenced body");
  return JSON.stringify(stored.content);
}
export function assertHealthy(store: ReplicaStore) {
  expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
}

export async function closeTableReferencePeers() {
  for (const close of cleanup.splice(0).reverse()) await close();
}
