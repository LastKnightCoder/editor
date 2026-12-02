import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import {
  createNodeDocument,
  NodeTree,
  readNodeDocument,
  type CollaborationSession,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { assertContentNodes } from "@tau/plugins/content-input";
import schema from "@tau/db-schema/schema/main.sql?raw";
import agentSchema from "@tau/db-schema/schema/content-agent.sql?raw";
import { CollaborationLocalStore } from "../../main/modules/collaboration/local-store";
import { CollaborationAssetService } from "../../main/modules/collaboration/asset-service";
import {
  registerContentSession,
  unregisterContentSession,
} from "../../main/modules/collaboration/content-sessions";
import type { RuntimeSession } from "../../main/modules/collaboration/types";
import { createLocalContentRuntime } from "../../main/modules/content-runtime/composition";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import CardTable from "../../main/modules/tables/card";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function required<T>(value: T | null | undefined, message = "探针缺少必需数据"): T {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}
export function plain(doc: Y.Doc): string {
  const visit = (value: unknown): string => {
    if (!value || typeof value !== "object") return "";
    if ("text" in value && typeof value.text === "string") return value.text;
    if ("children" in value && Array.isArray(value.children))
      return value.children.map(visit).join("");
    return "";
  };
  return readNodeDocument(doc).content.map(visit).join("\n");
}
export const portableSchema = `CREATE TABLE IF NOT EXISTS spike_sync_state (
  document_id TEXT PRIMARY KEY REFERENCES content_documents(document_id) ON DELETE CASCADE,
  state BLOB NOT NULL, digest TEXT NOT NULL, projection_revision TEXT NOT NULL
);`;

export async function seedLibrary() {
  const root = mkdtempSync(join(tmpdir(), "tau-auto-sync-spike-"));
  const path = join(root, "seed.db");
  const db = new Database(path);
  db.exec(schema);
  db.exec(portableSchema);
  const paragraph = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const source = await prepareContentContract("spike.source", {
    type: "spike-source",
    dataVersion: 1,
    kind: "block",
    isVoid: true,
    collaboration: { textFields: ["code"] },
  });
  const contracts = { [paragraph.id]: paragraph.contract, [source.id]: source.contract };
  const content: unknown = [
    {
      type: "paragraph",
      collabId: "initial-a",
      tauContract: paragraph.id,
      children: [{ text: "原文。" }],
    },
    {
      type: "paragraph",
      collabId: "initial-b",
      tauContract: paragraph.id,
      children: [{ text: "尾段。" }],
    },
    {
      type: "spike-source",
      collabId: "initial-code",
      tauContract: source.id,
      code: "let count = 1;",
      custom: { keep: "未知属性🙂" },
      children: [{ text: "" }],
    },
  ];
  assertContentNodes(content);
  const card = CardTable.createCard(db, {
    content,
    contracts,
    count: 0,
    tags: [],
    isTop: false,
  });
  const stored = required(ContentDocumentTable.read(db, card.contentId));
  ContentIdentityTable.reference(db, "card", card.id);
  const doc = await createNodeDocument(
    { documentId: stored.documentId, baselineId: "spike-common-baseline", epoch: 0 },
    { title: "", bannerBg: "", bannerPosition: "center", content: stored.content },
    stored.contracts
  );
  const state = Y.encodeStateAsUpdate(doc);
  db.prepare("INSERT INTO spike_sync_state VALUES (?,?,?,?)").run(
    stored.documentId,
    state,
    sha256(state),
    stored.revision
  );
  const blocks = stored.content.map(node => String(node.collabId));
  doc.destroy();
  db.close();
  return {
    root,
    path,
    contentId: card.contentId,
    cardId: card.id,
    documentId: stored.documentId,
    blocks,
    contracts,
  };
}
export type Seed = Awaited<ReturnType<typeof seedLibrary>>;

/** 实验接线：稳定正文 ID 与可搬运状态尚未接入产品 open 路径。 */
export class Device {
  readonly db: Database.Database;
  readonly store: CollaborationLocalStore;
  readonly runtime: ReturnType<typeof createLocalContentRuntime>;
  readonly path: string;
  readonly directory: string;
  private stopped = false;
  constructor(
    readonly seed: Seed,
    readonly name: string,
    private readonly registry: Map<string, Database.Database>
  ) {
    this.directory = join(seed.root, name);
    mkdirSync(this.directory, { recursive: true });
    this.path = join(this.directory, "library.db");
    this.db = new Database(this.path);
    this.registry.set(name, this.db);
    this.store = new CollaborationLocalStore(join(this.directory, "journal"), "content.db");
    this.store.db.exec(agentSchema);
    const assets = new CollaborationAssetService(this.store, this.directory, async () => {
      throw new Error("探针不连接协作服务器");
    });
    this.runtime = createLocalContentRuntime(this.store, assets);
  }
  static clone(seed: Seed, name: string, registry: Map<string, Database.Database>) {
    const directory = join(seed.root, name);
    mkdirSync(directory, { recursive: true });
    copyFileSync(seed.path, join(directory, "library.db"));
    return new Device(seed, name, registry);
  }
  async nativeOpen() {
    const opened = await this.runtime.open(
      { db: this.db, name: this.name },
      { contentId: this.seed.contentId }
    );
    return required(this.runtime.sessions.get(opened.documentId));
  }
  canonicalOpen(): RuntimeSession {
    const stored = required(ContentDocumentTable.read(this.db, this.seed.contentId));
    const cached = this.store.list().find(info => info.id === stored.documentId);
    if (cached) {
      const loaded = this.store.load(cached.id);
      const session = this.runtime.restore(loaded.info, loaded.doc);
      registerContentSession(this.db, this.seed.contentId, session);
      return session;
    }
    const checkpoint = required(
      this.db
        .prepare(
          "SELECT state,digest,projection_revision FROM spike_sync_state WHERE document_id=?"
        )
        .get(stored.documentId) as
        | { state: Buffer; digest: string; projection_revision: string }
        | undefined
    );
    if (sha256(checkpoint.state) !== checkpoint.digest) throw new Error("PORTABLE_STATE_CORRUPT");
    if (checkpoint.projection_revision !== stored.revision) throw new Error("PORTABLE_STATE_STALE");
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, checkpoint.state);
    const created = required(
      this.db.prepare("SELECT create_time FROM contents WHERE id=?").get(this.seed.contentId) as
        | { create_time: number }
        | undefined
    );
    const info: CollaborationSession = {
      id: stored.documentId,
      mode: "local",
      status: "active",
      title: "",
      ownerId: "local",
      role: "owner",
      members: [],
      updatedAt: Date.now(),
      serverUrl: "",
      connection: "connected",
      pending: false,
      leaving: false,
      source: {
        databaseName: this.name,
        contentId: this.seed.contentId,
        contentCreatedAt: created.create_time,
        librarySourceId: required(ContentIdentityTable.library(this.db)).sourceId,
        contentDocumentId: stored.documentId,
        projectionRevision: stored.revision,
      },
    };
    this.store.create(info, doc);
    const session = this.runtime.restore(info, doc);
    registerContentSession(this.db, this.seed.contentId, session);
    return session;
  }
  async edit(session: RuntimeSession, change: (tree: NodeTree) => void) {
    const candidate = new Y.Doc({ gc: false });
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(session.doc));
    const vector = Y.encodeStateVector(candidate);
    const tree = new NodeTree(candidate);
    try {
      change(tree);
      const update = Y.encodeStateAsUpdate(candidate, vector);
      await this.runtime.acceptUpdates(session, update, () => {
        if (!this.db.open) throw new Error("原资料库已关闭");
      });
      return update;
    } finally {
      tree.dispose();
      candidate.destroy();
    }
  }
  async receive(session: RuntimeSession, state: Uint8Array) {
    await this.runtime.acceptUpdates(session, state, () => {
      if (!this.db.open) throw new Error("原资料库已关闭");
    });
  }
  async checkpoint(session: RuntimeSession) {
    await this.runtime.project(session);
    const stored = required(ContentDocumentTable.read(this.db, this.seed.contentId));
    const state = Y.encodeStateAsUpdate(session.doc);
    this.db
      .prepare(
        "INSERT INTO spike_sync_state VALUES (?,?,?,?) ON CONFLICT(document_id) DO UPDATE SET state=excluded.state,digest=excluded.digest,projection_revision=excluded.projection_revision"
      )
      .run(stored.documentId, state, sha256(state), stored.revision);
    return state;
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    this.runtime.shutdown();
    for (const session of this.runtime.sessions.values()) {
      unregisterContentSession(session);
      session.projectionTree?.dispose();
      session.awareness.destroy();
      session.doc.destroy();
    }
    this.runtime.sessions.clear();
    this.store.db.close();
    this.db.close();
    this.registry.delete(this.name);
  }
  reopen(dropJournal = false) {
    this.close();
    if (dropJournal) rmSync(join(this.directory, "journal"), { recursive: true, force: true });
    return new Device(this.seed, this.name, this.registry);
  }
}
