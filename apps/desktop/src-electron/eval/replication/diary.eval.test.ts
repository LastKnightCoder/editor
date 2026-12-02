// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createInitialNodeDocument, NodeTree } from "@tau/collaboration";
import { Element, Text } from "slate";
import * as Y from "yjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dirname } from "node:path";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { auditMainReplicationCatalog } from "@tau/db-schema/main-replication";
import { canonicalJson, type ReplicaCheckpoint } from "@tau/db-schema/replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { ReplicaStore } from "@tau/database-replication/store";
import { createContentPublicationPolicy } from "@tau/database-replication/main/content-publication";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { contentPublicationPolicy } from "../../main/modules/database-replication/content-publication";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ContentIdentityTable } from "../../main/modules/tables/content-identity";
import { ContentDocumentStateTable } from "../../main/modules/tables/content-document-state";
import { LocalContentSource } from "../../main/modules/content-runtime/local-content-source";
import ContentTable from "../../main/modules/tables/content";
import DiaryTable from "../../main/modules/tables/diary";
import CardTable from "../../main/modules/tables/card";
import { ordinary } from "./table-reference-fixture";
import { CollaborationLocalStore } from "../../main/modules/collaboration/local-store";
import { captureLibraryHistory } from "../../main/modules/content-runtime/library-history";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { sqliteDocumentHistory } from "../../main/modules/content-runtime/closed-content-history";
import { decodeHistoryPayload } from "../../main/modules/history-payload";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";
import { binding } from "./fixture";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";

const peers: ReplicaStore[] = [];
const historyCaches = new WeakMap<Database.Database, CollaborationLocalStore>(),
  caches: CollaborationLocalStore[] = [];
afterEach(() => {
  for (const cache of caches.splice(0)) if (cache.db.open) cache.db.close();
  for (const store of peers.splice(0)) if (store.driver.db.open) store.close();
});
async function peer(
  actor: string,
  checkpoint?: ReplicaCheckpoint,
  options: {
    file?: string;
    resources?: boolean;
    history?: boolean;
    fullReplay?: boolean;
    portablePublication?: boolean;
    control?: { fail: boolean };
  } = {}
) {
  const raw = new Database(options.file ?? ":memory:");
  ensureMainSchema(raw);
  if (!checkpoint) ContentIdentityTable.establishBaseline(raw);
  const catalog = readReplicationCatalog(raw),
    policies = noteValidationPolicies(catalog, Boolean(options.history), options.resources),
    audit = auditMainReplicationCatalog(catalog);
  for (const name of ["diary_entries", "diary_segments", "diary_tag_settings", "daily_notes"])
    policies[name] = audit.policies[name];
  const reference = policies.entity_identities.references?.[0];
  if (!reference) throw new Error("identity declaration missing");
  policies.entity_identities = {
    ...policies.entity_identities,
    references: [
      { ...reference, variants: { ...reference.variants, "diary-moment": "diary_segments" } },
    ],
  };
  const store = await ReplicaStore.open(
    new ReplicaDriver({}, raw),
    {
      source:
        checkpoint?.source ??
        (raw.prepare("SELECT source_id FROM replica_state LIMIT 1").pluck().get() as
          | string
          | undefined) ??
        ContentIdentityTable.library(raw)?.sourceId ??
        "diary",
      epoch: "epoch",
      actor,
    },
    policies,
    checkpoint,
    undefined,
    desktopReplicaCodecs,
    {
      publicationPolicy: options.portablePublication
        ? createContentPublicationPolicy()
        : contentPublicationPolicy,
      eventWindow: options.fullReplay ? false : undefined,
      projector(db, profile) {
        const projection = contentReplicaProjection(db, profile);
        return {
          tables: projection.tables,
          apply(changes) {
            const result = projection.apply(changes);
            if (options.control?.fail) throw new Error("diary projection failure");
            return result;
          },
        };
      },
    }
  );
  peers.push(store);
  store.reconcile();
  const db = ordinary(managedReplicaDatabase(store));
  const cache = options.history
    ? new CollaborationLocalStore(dirname(options.file ?? "."), `${actor}-history.db`)
    : undefined;
  if (cache) {
    historyCaches.set(db, cache);
    caches.push(cache);
  }
  return {
    store,
    db,
    policies,
    close() {
      if (cache?.db.open) cache.db.close();
      if (store.driver.db.open) store.close();
    },
  };
}
async function input(text: string) {
  const { id, contract } = await prepareContentContract("host.paragraph", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
    isVoid: false,
  });
  return {
    content: [
      {
        type: "paragraph" as const,
        tauContract: id,
        children: [{ type: "formatted" as const, text }],
      },
    ],
    contracts: { [id]: contract },
  };
}
async function prepare(db: Database.Database, id: number) {
  const source = new LocalContentSource(db, "library", id),
    head = source.head(),
    stored = source.snapshot();
  if (!head?.librarySourceId || !stored || source.checkpoint())
    throw new Error("new source is not a fresh body");
  const doc = await createInitialNodeDocument(
    { sourceId: head.librarySourceId, documentId: stored.documentId, revision: stored.revision },
    { title: "", content: stored.content, bannerBg: "", bannerPosition: "center" },
    stored.contracts
  );
  try {
    source.commitCheckpoint({
      documentId: stored.documentId,
      librarySourceId: head.librarySourceId,
      revision: stored.revision,
      checkpoint: ContentDocumentStateTable.capture(doc),
      expectedTitle: "",
    });
  } finally {
    doc.destroy();
  }
  publishHistory(db, stored.documentId);
  return stored.documentId;
}
function publishHistory(db: Database.Database, document: string) {
  const cache = historyCaches.get(db);
  if (!cache) return;
  const row = db
    .prepare(
      "SELECT content_id,state_hash FROM content_documents JOIN content_document_states USING(content_id) WHERE document_id=?"
    )
    .get(document) as { content_id: number; state_hash: string };
  captureLibraryHistory(db, cache, document, false, undefined, {
    contentId: row.content_id,
    stateHash: row.state_hash,
  });
  if (!new HistoryResourceSets(db).prepare(document))
    throw new Error("new diary history resources did not fit its preparation page");
}
function material(db: Database.Database, table: string) {
  const key = table === "content_history_resources" ? "version_id" : "id";
  return db
    .prepare(`SELECT * FROM ${table} ORDER BY ${key}`)
    .all()
    .map(value => {
      const row = value as Record<string, unknown>,
        id = String(row[key]);
      if (table === "content_history_versions") {
        const codec = String(row.payload_codec),
          state = row.state;
        row.state = state === null ? null : hash(decodeHistoryPayload(codec, state as Buffer));
        delete row.sequence;
        delete row.payload_codec;
      }
      return { id, hash: hash(canonicalJson(row)) };
    });
}
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const flatText = (nodes: unknown[]): string =>
  nodes
    .map(node => {
      if (!node || typeof node !== "object") return "";
      const value = node as { text?: unknown; children?: unknown[] };
      return (
        (typeof value.text === "string" ? value.text : "") +
        (Array.isArray(value.children) ? flatText(value.children) : "")
      );
    })
    .join("");
function edit(endpoint: Awaited<ReturnType<typeof peer>>, document: string, prefix: string) {
  const row = endpoint.db
    .prepare(
      "SELECT content_id,state FROM content_document_states JOIN content_documents USING(content_id) WHERE document_id=?"
    )
    .get(document) as { content_id: number; state: Buffer };
  const doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, row.state);
  const tree = new NodeTree(doc);
  try {
    const before = Y.encodeStateAsUpdate(doc),
      vector = Y.encodeStateVector(doc);
    const paragraph = tree.snapshot()[0];
    if (!paragraph) throw new Error("paragraph missing");
    tree.insertText(String(paragraph.collabId), 0, prefix, "diary edit");
    endpoint.store.write(db => {
      if (historyCaches.has(endpoint.db)) {
        const after = Y.encodeStateAsUpdate(doc);
        sqliteDocumentHistory(db).append(document, {
          operationId: randomUUID(),
          actor: { actorId: "diary", actorName: "本机", source: "日记编辑" },
          previousRevision: hash(before),
          revision: hash(after),
          update: Y.encodeStateAsUpdate(doc, vector),
          before: () => before,
          after: () => after,
          mergeable: false,
        });
      }
      return db
        .prepare("UPDATE content_document_states SET state=? WHERE content_id=?")
        .run(Buffer.from(Y.encodeStateAsUpdate(doc)), row.content_id);
    });
  } finally {
    tree.dispose();
    doc.destroy();
  }
  publishHistory(endpoint.db, document);
}
async function exchange(a: Awaited<ReturnType<typeof peer>>, b: Awaited<ReturnType<typeof peer>>) {
  for (const frame of a.store.frames().reverse()) {
    await b.store.receive(frame);
    await b.store.receive(frame);
  }
  b.store.reconcile();
}
function assertSame(...endpoints: Awaited<ReturnType<typeof peer>>[]) {
  for (const endpoint of endpoints) {
    expect(canonicalJson(endpoint.store.logicalRows())).toBe(
      canonicalJson(endpoints[0].store.logicalRows())
    );
    expect(endpoint.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
  }
}

it("两端离线首次写同一日期只合并分组，独立片段和各自正文保留且总字数重新汇总", async () => {
  const left = await peer("a"),
    right = await peer("b", left.store.checkpoint());
  const a = DiaryTable.createDiaryMoment(left.db, { date: "2026-12-02", ...(await input("甲")) }),
    b = DiaryTable.createDiaryMoment(right.db, { date: "2026-12-02", ...(await input("乙")) });
  expect(a.diaryId).toBe(b.diaryId);
  expect(a.contentId).toBe(b.contentId);
  expect(left.store.frames()).toEqual([]);
  const firstDocument = await prepare(left.db, a.contentId);
  await prepare(right.db, b.contentId);
  await exchange(left, right);
  await exchange(right, left);
  for (const endpoint of [left, right]) {
    const entries = DiaryTable.getAllDiaryEntries(endpoint.db);
    expect(entries).toHaveLength(1);
    expect(
      entries[0].segments
        .map(segment => JSON.stringify(segment.content))
        .sort()
        .join("|")
    ).toContain("甲");
    expect(
      entries[0].segments
        .map(segment => JSON.stringify(segment.content))
        .sort()
        .join("|")
    ).toContain("乙");
    expect(entries[0].wordCount).toBe(2);
    expect(endpoint.db.prepare("SELECT ref_count FROM contents ORDER BY id").pluck().all()).toEqual(
      [1, 1]
    );
  }
  assertSame(left, right);
  edit(left, firstDocument, "丙");
  await exchange(left, right);
  for (const endpoint of [left, right])
    expect(DiaryTable.getDiaryEntryByDate(endpoint.db, "2026-12-02")?.wordCount).toBe(3);
  assertSame(left, right);
});

it("兼容首段别名不重复计数，删除日记片段不抹除另一端新增拥有者的原正文", async () => {
  const left = await peer("a"),
    first = DiaryTable.createDiaryMoment(left.db, { date: "2026-12-02", ...(await input("甲")) });
  await prepare(left.db, first.contentId);
  left.db
    .prepare("UPDATE diary_entries SET content_id=? WHERE id=?")
    .run(first.contentId, first.diaryId);
  expect(
    left.db.prepare("SELECT ref_count FROM contents WHERE id=?").pluck().get(first.contentId)
  ).toBe(1);
  const right = await peer("b", left.store.checkpoint());
  await exchange(left, right);
  const body = DiaryTable.getDiaryEntryByDate(right.db, "2026-12-02")?.segments[0].contentId;
  if (!body) throw new Error("received body missing");
  CardTable.buildCardFromContent(right.db, body);
  DiaryTable.deleteDiarySegment(left.db, first.id);
  expect(ContentTable.getContentById(left.db, first.contentId)?.content).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: "paragraph" })])
  );
  await exchange(right, left);
  await exchange(left, right);
  for (const endpoint of [left, right]) {
    const row = endpoint.db
      .prepare(
        "SELECT c.ref_count,c.content FROM content_snapshots c JOIN cards k ON k.content_id=c.id"
      )
      .get() as { ref_count: number; content: string };
    expect(row.ref_count).toBe(1);
    expect(row.content).toContain("甲");
    expect(
      endpoint.db
        .prepare("SELECT word_count FROM diary_entries WHERE date='2026-12-02'")
        .pluck()
        .get()
    ).toBe(0);
  }
  assertSame(left, right);
  const card = left.db.prepare("SELECT id FROM cards").pluck().get() as number;
  CardTable.deleteCard(left.db, card);
  await exchange(left, right);
  for (const endpoint of [left, right]) {
    expect(
      ContentTable.collectPendingReleases(endpoint.db, {
        now: Date.now() + 365 * 86400000,
        graceMs: 0,
      })
    ).toBe(0);
    expect(endpoint.db.prepare("SELECT ref_count FROM contents").pluck().all()).toEqual([0]);
    expect(endpoint.db.prepare("SELECT content FROM content_snapshots").pluck().get()).toContain(
      "甲"
    );
  }
});

it("Rust持久端接收日记拥有者和正文增量时，在同一安装事务更新字数与持有投影", async () => {
  const left = await peer("a"),
    native = await openRustReplicaPeer(mkdtempSync(join(tmpdir(), "tau-diary-native-")), schema);
  let endpoint: NativeReplicaEndpoint | undefined;
  try {
    endpoint = await NativeReplicaEndpoint.open(
      native.connection,
      { nativeBinding: binding },
      { ...left.store.configuration, actor: "phone" },
      left.policies,
      left.store.checkpoint(),
      desktopReplicaCodecs,
      { projector: contentReplicaProjection, publicationPolicy: contentPublicationPolicy }
    );
    const moment = DiaryTable.createDiaryMoment(left.db, {
      date: "2026-12-02",
      ...(await input("甲")),
    });
    const document = await prepare(left.db, moment.contentId);
    for (const frame of left.store.frames().reverse()) {
      await endpoint.receive(frame);
      await endpoint.receive(frame);
    }
    await endpoint.reconcile();
    expect(
      Number(
        (await endpoint.rows("SELECT word_count FROM diary_entries WHERE date='2026-12-02'"))[0]
          ?.word_count
      )
    ).toBe(1);
    edit(left, document, "乙");
    for (const frame of left.store.frames().reverse()) await endpoint.receive(frame);
    await endpoint.reconcile();
    expect(
      Number(
        (await endpoint.rows("SELECT word_count FROM diary_entries WHERE date='2026-12-02'"))[0]
          ?.word_count
      )
    ).toBe(2);
    expect(
      Number(
        (
          await endpoint.rows(
            "SELECT c.ref_count FROM contents c JOIN diary_segments s ON s.content_id=c.id"
          )
        )[0]?.ref_count
      )
    ).toBe(1);
    expect(await endpoint.rows("PRAGMA foreign_key_check")).toEqual([]);
  } finally {
    await endpoint?.close();
    await native.close();
  }
}, 45000);

it.each([false, true])(
  "已接收历史的正文复用和片段删除可发布，旧依据不能放行未封口历史或新正文（资源=%s）",
  async resources => {
    const directory = resolve("../../output/replica-business/diary-publication", randomUUID());
    mkdirSync(directory, { recursive: true });
    const left = await peer("left", undefined, {
        file: join(directory, "left.db"),
        history: true,
        resources,
      }),
      right = await peer("right", left.store.checkpoint(), {
        file: join(directory, "right.db"),
        history: true,
        resources,
        portablePublication: true,
      });
    const created = DiaryTable.createDiaryMoment(left.db, {
        date: "2026-12-02",
        ...(await input("原片段")),
      }),
      document = await prepare(left.db, created.contentId);
    await exchange(left, right);
    const id = right.db
      .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
      .pluck()
      .get(document) as number;
    expect(
      right.db.prepare("SELECT 1 FROM content_document_history_receipts WHERE content_id=?").get(id)
    ).toBeUndefined();
    CardTable.buildCardFromContent(right.db, id);
    const segment = right.db
      .prepare("SELECT id FROM diary_segments WHERE content_id=?")
      .pluck()
      .get(id) as number;
    DiaryTable.deleteDiarySegment(right.db, segment);
    await exchange(right, left);
    expect(
      left.db.prepare("SELECT 1 FROM cards WHERE content_id=?").get(created.contentId)
    ).toEqual({
      1: 1,
    });
    expect(
      left.db.prepare("SELECT ref_count FROM contents WHERE id=?").pluck().get(created.contentId)
    ).toBe(1);
    expect(
      right.db.prepare("SELECT 1 FROM replica_publication_pending LIMIT 1").get()
    ).toBeUndefined();
    const before = right.store.frames().map(hash),
      state = right.db
        .prepare("SELECT state FROM content_document_states WHERE content_id=?")
        .pluck()
        .get(id) as Buffer,
      doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, state);
    const tree = new NodeTree(doc);
    try {
      const baseKey = `base:${hash(state)}`,
        openKey = `op:${randomUUID()}`;
      right.store.write(db => {
        const insert = db.prepare(
            "INSERT INTO content_history_versions(id,document_id,version_key,previous_id,checkpoint,metadata,state)VALUES(?,?,?,?,?,?,?)"
          ),
          baseId = JSON.stringify([document, baseKey]);
        insert.run(
          baseId,
          document,
          baseKey,
          null,
          1,
          JSON.stringify({
            kind: "baseline",
            sequence: 0,
            operationId: "baseline:0",
            time: 0,
            actorId: "",
            actorName: "",
          }),
          state
        );
        insert.run(
          JSON.stringify([document, openKey]),
          document,
          openKey,
          baseId,
          0,
          JSON.stringify({
            kind: "edit",
            sequence: 1,
            operationId: openKey,
            time: 1,
            actorId: "fixture",
            actorName: "本机",
            sealed: false,
          }),
          Buffer.from(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc)))
        );
      });
      expect(right.store.frames().map(hash)).toEqual(before);
      const paragraph = tree.snapshot()[0];
      if (!paragraph) throw new Error("published paragraph missing");
      tree.insertText(String(paragraph.collabId), 0, "未归档 ", "unprepared-edit");
      right.store.write(db =>
        db
          .prepare("UPDATE content_document_states SET state=? WHERE content_id=?")
          .run(Buffer.from(Y.encodeStateAsUpdate(doc)), id)
      );
      expect(right.store.frames().map(hash)).toEqual(before);
      expect(right.db.prepare("SELECT 1 FROM replica_publication_pending LIMIT 1").get()).toEqual({
        1: 1,
      });
    } finally {
      tree.dispose();
      doc.destroy();
    }
  }
);

it.runIf(process.env.TAU_DIARY_STRESS === "1")(
  "实际资料副本上三端同日分组、片段并发、编辑与释放经故障重开后与完整重放一致",
  async () => {
    const sourceMaterial = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(sourceMaterial.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/diary-pressure", randomUUID());
    mkdirSync(directory, { recursive: true });
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true });
    await original.backup(join(directory, "a.db"));
    original.close();
    const controls = [{ fail: false }, { fail: false }, { fail: false }];
    let left = await peer("a", undefined, {
      file: join(directory, "a.db"),
      resources: true,
      history: true,
      control: controls[0],
    });
    const baseline = left.store.checkpoint();
    let right = await peer("b", baseline, {
      file: join(directory, "b.db"),
      resources: true,
      history: true,
      control: controls[1],
    });
    const third = await peer("c", baseline, {
      file: join(directory, "c.db"),
      resources: true,
      history: true,
      control: controls[2],
    });
    const oracle = await peer("oracle", baseline, {
      file: join(directory, "oracle.db"),
      resources: true,
      history: true,
      fullReplay: true,
    });
    const originals = [
      "content_history_versions",
      "content_history_resources",
      "resource_blobs",
    ].map(table => ({
      table,
      rows: material(left.db, table),
    }));
    const originalStates = left.db
      .prepare(
        "SELECT d.document_id,s.state FROM content_documents d JOIN content_document_states s USING(content_id) ORDER BY document_id"
      )
      .all() as { document_id: string; state: Buffer }[];
    const sample = (
      left.db.prepare("SELECT id FROM contents ORDER BY id").pluck().all() as number[]
    )
      .map(id => ContentTable.getContentById(left.db, id))
      .flatMap(value =>
        value?.contracts
          ? value.content
              .filter(
                node =>
                  node.type === "paragraph" &&
                  node.children?.every(child => Text.isText(child)) &&
                  node.children.some(child => Text.isText(child) && child.text.trim().length > 0)
              )
              .map(node => ({ node, contracts: value.contracts }))
          : []
      )[0];
    if (!sample) throw new Error("actual paragraph material is empty");
    const make = (marker: string) => {
      const node = structuredClone(sample.node);
      if (!Element.isElement(node)) throw new Error("actual paragraph is not an element");
      const content = [node];
      const last = node.children.at(-1);
      if (!last || !Text.isText(last)) throw new Error("actual paragraph text is missing");
      last.text += marker;
      return { content, contracts: sample.contracts };
    };
    const expected: Record<
      string,
      { date: string; textHash: string; segment: boolean; card: boolean }
    > = {};
    let sourceRollbacks = 0,
      receiveRollbacks = 0,
      reopens = 0,
      duplicates = 0;
    const sync = async () => {
      const endpoints = [left, right, third];
      for (const target of endpoints) {
        const known = new Set(target.store.frames().map(frame => hash(frame)));
        let incoming = false;
        for (const source of endpoints)
          for (const frame of source.store.frames().reverse()) {
            if (!known.has(hash(frame))) incoming = true;
            await target.store.receive(frame);
            await target.store.receive(frame);
            duplicates++;
          }
        if (receiveRollbacks < 6 && incoming) {
          const old = hash(canonicalJson(target.store.logicalRows()));
          const control = controls[endpoints.indexOf(target)];
          control.fail = true;
          expect(() => target.store.reconcile()).toThrow("diary projection failure");
          expect(hash(canonicalJson(target.store.logicalRows()))).toBe(old);
          receiveRollbacks++;
          control.fail = false;
        }
        target.store.reconcile();
      }
    };
    for (let round = 0; round < 24; round++) {
      const date = new Date(Date.UTC(2026, 10, 1 + round)).toISOString().slice(0, 10);
      if (round % 4 === 1) {
        const before = hash(canonicalJson(left.store.logicalRows()));
        controls[0].fail = true;
        expect(() =>
          DiaryTable.createDiaryMoment(left.db, { date, ...make(" source rollback") })
        ).toThrow("diary projection failure");
        controls[0].fail = false;
        expect(hash(canonicalJson(left.store.logicalRows()))).toBe(before);
        sourceRollbacks++;
      }
      const aInput = make(` A-${round}`),
        bInput = make(` B-${round}`);
      const a = DiaryTable.createDiaryMoment(left.db, { date, ...aInput }),
        b = DiaryTable.createDiaryMoment(right.db, { date, ...bInput });
      const aDoc = await prepare(left.db, a.contentId),
        bDoc = await prepare(right.db, b.contentId);
      expected[aDoc] = {
        date,
        textHash: hash(flatText(aInput.content)),
        segment: true,
        card: false,
      };
      expected[bDoc] = {
        date,
        textHash: hash(flatText(bInput.content)),
        segment: true,
        card: false,
      };
      await sync();
      if (round % 3 === 0) {
        edit(left, aDoc, "改 ");
        expected[aDoc].textHash = hash("改 " + flatText(aInput.content));
        await sync();
      }
      if (round % 4 === 2) {
        const id = right.db
          .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
          .pluck()
          .get(aDoc) as number;
        CardTable.buildCardFromContent(right.db, id);
        expected[aDoc].card = true;
        const segment = left.db
          .prepare(
            "SELECT s.id FROM diary_segments s JOIN content_documents d USING(content_id) WHERE d.document_id=?"
          )
          .pluck()
          .get(aDoc) as number;
        DiaryTable.deleteDiarySegment(left.db, segment);
        expected[aDoc].segment = false;
        await sync();
      }
      if (round % 4 === 3) {
        const entry = DiaryTable.getDiaryEntryByDate(left.db, date);
        if (!entry) throw new Error("date owner missing");
        for (const segment of entry.segments) DiaryTable.deleteDiarySegment(left.db, segment.id);
        expected[aDoc].segment = false;
        expected[bDoc].segment = false;
        const cInput = make(` late C-${round}`),
          c = DiaryTable.createDiaryMoment(third.db, { date, ...cInput }),
          cDoc = await prepare(third.db, c.contentId);
        expected[cDoc] = {
          date,
          textHash: hash(flatText(cInput.content)),
          segment: true,
          card: false,
        };
        await sync();
      }
      if (round === 7 || round === 15) {
        left.close();
        right.close();
        left = await peer("a", undefined, {
          file: join(directory, "a.db"),
          resources: true,
          history: true,
          control: controls[0],
        });
        right = await peer("b", undefined, {
          file: join(directory, "b.db"),
          resources: true,
          history: true,
          control: controls[1],
        });
        reopens += 2;
      }
      writeFileSync(
        join(directory, "progress.json"),
        JSON.stringify(
          {
            round,
            directory,
            sourceFile,
            sourceHash,
            sourceRollbacks,
            receiveRollbacks,
            reopens,
            duplicates,
            expected,
            originals,
            originalStates: originalStates.map(row => ({
              documentId: row.document_id,
              hash: hash(row.state),
            })),
            heapUsed: process.memoryUsage().heapUsed,
            fullObjectiveComplete: false,
          },
          null,
          2
        )
      );
    }
    for (const source of [left, right, third])
      for (const frame of source.store.frames()) await oracle.store.receive(frame);
    oracle.store.reconcile();
    const late = await peer("late", left.store.checkpoint(), {
      file: join(directory, "late.db"),
      resources: true,
      history: true,
    });
    await exchange(left, late);
    const reference = hash(canonicalJson(oracle.store.logicalRows()));
    for (const endpoint of [left, right, third, oracle, late]) {
      expect(hash(canonicalJson(endpoint.store.logicalRows()))).toBe(reference);
      expect(endpoint.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
      expect(
        endpoint.db.prepare("SELECT 1 FROM replica_publication_pending LIMIT 1").get()
      ).toBeUndefined();
      for (const [document, model] of Object.entries(expected)) {
        const row = endpoint.db
          .prepare(
            "SELECT c.id,c.content,c.ref_count FROM content_documents d JOIN content_snapshots c ON c.id=d.content_id WHERE d.document_id=?"
          )
          .get(document) as { id: number; content: string; ref_count: number };
        expect(hash(flatText(JSON.parse(row.content)))).toBe(model.textHash);
        expect(row.ref_count).toBe(Number(model.segment) + Number(model.card));
        expect(
          Boolean(
            endpoint.db.prepare("SELECT 1 FROM diary_segments WHERE content_id=?").get(row.id)
          )
        ).toBe(model.segment);
      }
      for (const entry of DiaryTable.getAllDiaryEntries(endpoint.db))
        expect(entry.wordCount).toBe(
          entry.segments.reduce((sum, segment) => sum + segment.wordCount, 0)
        );
      for (const saved of originals) {
        const current = new Map(material(endpoint.db, saved.table).map(row => [row.id, row.hash]));
        for (const original of saved.rows)
          expect(current.get(original.id), `${saved.table}:${original.id}`).toBe(original.hash);
      }
      for (const saved of originalStates)
        expect(
          endpoint.db
            .prepare(
              "SELECT state FROM content_document_states JOIN content_documents USING(content_id) WHERE document_id=?"
            )
            .pluck()
            .get(saved.document_id)
        ).toEqual(saved.state);
      expect(endpoint.db.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(endpoint.db.pragma("foreign_key_check")).toEqual([]);
    }
    const report = {
      directory,
      sourceFile,
      sourceHash,
      sourceHashUnchanged: hash(readFileSync(sourceFile)) === sourceHash,
      rounds: 24,
      sourceRollbacks,
      receiveRollbacks,
      reopens,
      duplicates,
      logicalPeers: 5,
      events: left.store.frames().length,
      expected,
      originalMaterials: originals.map(({ table, rows }) => ({ table, rows: rows.length })),
      originalStates: originalStates.length,
      fullReplayEqual: true,
      fullObjectiveComplete: false,
    };
    expect(report.sourceHashUnchanged).toBe(true);
    writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      resolve("../../output/replica-business/diary-pressure-latest.json"),
      JSON.stringify(report, null, 2)
    );
  },
  600000
);
