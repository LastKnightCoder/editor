import { readContractDictionary } from "@tau/database-replication/main/content-contract-store";
// @vitest-environment node
import Database from "better-sqlite3";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createNodeDocument,
  createInitialNodeDocument,
  NodeTree,
  readDocumentIdentity,
  readNodeDocument,
  contentProjectionsEqual,
  type ContentNode,
} from "@tau/collaboration";
import * as Y from "yjs";
import {
  ContentSaveSnapshot,
  normalizeContentStateRead,
  observedContentStateHash,
  type ContentStateReadResponse,
  type ContentDocumentStateResponse,
} from "../../../../../../mobile/src/services/content-document-state";
import type { ContentDetailResponse } from "../../../../../../mobile/src/types";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { getContentLength } from "@/utils/helper";
import { restoreContentBinding } from "../../collaboration/content-repository";
import { SqliteContentProjection } from "../../content-runtime/sqlite-content-projection";
import { LocalContentSource } from "../../content-runtime/local-content-source";
import { reconcileContentState } from "../../content-runtime/reconcile-content-state";
import { LibraryHistory } from "../../content-runtime/library-history";
import { ContentDocumentTable } from "../content-document";
import { ContentDocumentStateTable } from "../content-document-state";
import { ContentDocumentIntents } from "../content-document-intents";
import { ContentDocumentBlocks } from "../content-document-blocks";

vi.mock("electron");
vi.mock("../../video-note-index-queue");

interface StorageFixture {
  fixtureVersion: number;
  sourceId: string;
  libraryBaselineId: string;
  documentId: string;
  contentId: number;
  createdAt: number;
  mobileWrittenAt: number;
  cardId: number;
  articleId: number;
  contracts: ContentContractDictionary;
  desktopInitial: ContentNode[];
  mobileExpected: ContentNode[];
  desktopExpected: ContentNode[];
  counts: { initial: number; mobile: number; desktop: number };
  expectedOwnerReferences: number;
}

interface SharedFixture {
  fixtureVersion: number;
  databaseName: string;
  binding: { documentId: string; serverUrl: string };
  contract: ContentContractDictionary;
  desktopNode: ContentNode;
  mobileNode: ContentNode;
  tables: { tableId: number; rowContentId: number; rowDocumentId: string }[];
  rowBefore: ContentNode[];
  rowAfter: ContentNode[];
  expectedBefore: { tableRefs: number[]; rowRefs: number[]; pendingRows: number[] };
  expectedAfter: SharedFixture["expectedBefore"];
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../../..");
const baselineBytes = readFileSync(
  join(root, "packages/db-schema/fixtures/content-storage-roundtrip-v1.json")
);
const sharedBytes = readFileSync(
  join(root, "packages/db-schema/fixtures/content-storage-roundtrip-g4.json")
);
const baseline = JSON.parse(baselineBytes.toString("utf8")) as StorageFixture;
const sharedFixture = JSON.parse(sharedBytes.toString("utf8")) as SharedFixture;
const execute = promisify(execFile);
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

function assertMain(
  db: Database.Database,
  fixture: StorageFixture,
  expected: ContentNode[],
  count: number,
  layout: number
) {
  const row = db
    .prepare("SELECT content,count,ref_count FROM content_snapshots WHERE id=?")
    .get(fixture.contentId) as {
    content: string;
    count: number;
    ref_count: number;
  };
  expect(JSON.parse(row.content)).toEqual(expected);
  expect(row.count).toBe(count);
  expect(row.ref_count).toBe(fixture.expectedOwnerReferences);
  const metadata = db
    .prepare(
      "SELECT document_id,format_version,contract_ids FROM content_documents WHERE content_id=?"
    )
    .get(fixture.contentId) as {
    document_id: string;
    format_version: number;
    contract_ids: string;
  };
  expect(metadata.document_id).toBe(fixture.documentId);
  expect(metadata.format_version).toBe(layout);
  expect(readContractDictionary(db, metadata.contract_ids)).toEqual(fixture.contracts);
  expect(db.prepare("SELECT source_id,baseline_id FROM library_identity WHERE id=1").get()).toEqual(
    { source_id: fixture.sourceId, baseline_id: fixture.libraryBaselineId }
  );
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.pragma("quick_check", { simple: true })).toBe("ok");
}

function seedDataTables(db: Database.Database) {
  for (const { tableId, rowContentId, rowDocumentId } of sharedFixture.tables) {
    db.prepare(
      "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,?,?,'[]',0,0)"
    ).run(rowContentId, baseline.createdAt, baseline.createdAt);
    db.prepare("INSERT INTO content_pending_releases VALUES(?,?)").run(
      rowContentId,
      baseline.createdAt
    );
    ContentDocumentTable.commit(
      db,
      rowContentId,
      {
        documentId: rowDocumentId,
        contracts: baseline.contracts,
        content: structuredClone(sharedFixture.rowBefore),
      },
      { installDocument: true, count: 4 }
    );
    db.prepare(
      "INSERT INTO data_tables(id,create_time,update_time,columns,rows,ref_count) VALUES (?,?,?,?,?,0)"
    ).run(
      tableId,
      baseline.createdAt,
      baseline.createdAt,
      JSON.stringify([{ id: "rt", type: "rich-text" }]),
      JSON.stringify([
        {
          id: "row",
          detailContentId: rowContentId,
          rt: [{ contentId: rowContentId }, { contentId: rowContentId }],
        },
      ])
    );
    db.prepare(
      "INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at) VALUES('data-table',?,?,?)"
    ).run(`roundtrip-database-${tableId}`, tableId, baseline.createdAt);
  }
}

function assertDataTables(db: Database.Database, migrated: boolean) {
  const expected = migrated ? sharedFixture.expectedAfter : sharedFixture.expectedBefore;
  expect(db.prepare("SELECT ref_count FROM data_tables ORDER BY id").pluck().all()).toEqual(
    expected.tableRefs
  );
  expect(
    db
      .prepare("SELECT ref_count FROM contents WHERE id<>? ORDER BY id")
      .pluck()
      .all(baseline.contentId)
  ).toEqual(expected.rowRefs);
  expect(
    db.prepare("SELECT content_id FROM content_pending_releases ORDER BY content_id").pluck().all()
  ).toEqual(expected.pendingRows);
  expect(db.prepare("SELECT table_id FROM data_table_pending_releases").pluck().all()).toEqual(
    migrated ? [sharedFixture.tables[0].tableId] : []
  );
  for (const [index, { rowContentId, rowDocumentId }] of sharedFixture.tables.entries()) {
    expect(ContentDocumentTable.read(db, rowContentId)).toMatchObject({
      documentId: rowDocumentId,
      contracts: baseline.contracts,
      content: migrated && index === 1 ? sharedFixture.rowAfter : sharedFixture.rowBefore,
    });
  }
}

describe.runIf(process.env.TAU_CONTENT_STORAGE_ROUNDTRIP === "1")(
  "桌面与真实移动 Rust 存储往返",
  () => {
    it.each([
      { label: "G0 普通正文", shared: false },
      { label: "G4 共享绑定、数据表及行正文", shared: true },
    ])(
      "$label 从布局 5 经移动写回布局 4，桌面继续块级保存",
      async ({ shared }) => {
        const fixture: StorageFixture = shared
          ? {
              ...baseline,
              fixtureVersion: sharedFixture.fixtureVersion,
              contracts: { ...baseline.contracts, ...sharedFixture.contract },
              desktopInitial: [...baseline.desktopInitial, sharedFixture.desktopNode],
              mobileExpected: [...baseline.mobileExpected, sharedFixture.mobileNode],
              desktopExpected: [...baseline.desktopExpected, sharedFixture.mobileNode],
            }
          : baseline;
        const directory = mkdtempSync(join(tmpdir(), "tau-content-storage-roundtrip-"));
        cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
        const path = join(directory, "roundtrip.db");
        const initial = new Database(path);
        cleanup.push(() => initial.open && initial.close());
        initial.exec(schema);
        initial
          .prepare(
            "INSERT INTO library_identity(id,source_id,baseline_id,create_time) VALUES(1,?,?,?)"
          )
          .run(fixture.sourceId, fixture.libraryBaselineId, fixture.createdAt);
        initial
          .prepare(
            "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,?,?,'[]',0,?)"
          )
          .run(
            fixture.contentId,
            fixture.createdAt,
            fixture.createdAt,
            fixture.expectedOwnerReferences
          );
        for (const id of [21, 22]) {
          initial
            .prepare(
              "INSERT INTO white_board_contents(id,create_time,update_time,data,ref_count) VALUES(?,?,?,'{}',0)"
            )
            .run(id, fixture.createdAt, fixture.createdAt);
          initial
            .prepare(
              "INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at) VALUES('whiteboard-content',?,?,?)"
            )
            .run(`roundtrip-board-${id}`, id, fixture.createdAt);
        }
        initial
          .prepare(
            "INSERT INTO cards(id,create_time,update_time,tags,content_id) VALUES(?,?,?,'[\"保留卡片标签\"]',?)"
          )
          .run(fixture.cardId, fixture.createdAt, fixture.createdAt, fixture.contentId);
        initial
          .prepare(
            "INSERT INTO articles(id,create_time,update_time,title,tags,content_id) VALUES(?,?,?,'保留文章标题','[\"保留文章标签\"]',?)"
          )
          .run(fixture.articleId, fixture.createdAt, fixture.createdAt, fixture.contentId);
        if (shared) seedDataTables(initial);
        const saved = ContentDocumentTable.commit(
          initial,
          fixture.contentId,
          {
            documentId: fixture.documentId,
            contracts: fixture.contracts,
            content: structuredClone(fixture.desktopInitial),
          },
          { installDocument: true, count: fixture.counts.initial }
        );
        ContentDocumentBlocks.commit(initial, fixture.contentId, {
          documentId: fixture.documentId,
          expectedRevision: saved.revision,
          contracts: fixture.contracts,
          blocks: structuredClone(fixture.desktopInitial),
          order: fixture.desktopInitial.map(node => String(node.collabId)),
          count: nodes => getContentLength(nodes as never),
          countRules: "roundtrip-v1",
        });
        assertMain(initial, fixture, fixture.desktopInitial, fixture.counts.initial, 5);
        const identity = {
          documentId: fixture.documentId,
          baselineId: "roundtrip-content-baseline",
          epoch: 0,
        };
        let checkpointHash: string | undefined;
        if (!shared) {
          const doc = await createNodeDocument(
            identity,
            {
              title: "保留文章标题",
              bannerBg: "",
              bannerPosition: "center",
              content: fixture.desktopInitial,
            },
            fixture.contracts,
            { allowLocalResources: true }
          );
          try {
            const checkpoint = ContentDocumentStateTable.capture(doc);
            const current = ContentDocumentTable.read(initial, fixture.contentId);
            if (!current) throw new Error("往返正文缺少当前修订");
            initial.transaction(() =>
              ContentDocumentStateTable.commit(
                initial,
                fixture.contentId,
                current.revision,
                checkpoint
              )
            )();
            checkpointHash = checkpoint.hash;
          } finally {
            doc.destroy();
          }
        }
        expect(
          initial.prepare("SELECT content FROM contents WHERE id=?").get(fixture.contentId)
        ).toEqual({ content: null });
        expect(
          initial.prepare("SELECT id,ref_count FROM white_board_contents ORDER BY id").all()
        ).toEqual([
          { id: 21, ref_count: 1 },
          { id: 22, ref_count: 0 },
        ]);
        if (shared) {
          assertDataTables(initial, false);
          initial
            .prepare(
              "INSERT INTO collaboration_bindings VALUES (?, ?, ?, ?, 'article', ?, '保留文章标题')"
            )
            .run(
              fixture.contentId,
              fixture.createdAt,
              sharedFixture.binding.serverUrl,
              sharedFixture.binding.documentId,
              fixture.articleId
            );
        }
        initial.close();

        const started = performance.now();
        const rust = await execute(
          "cargo",
          [
            "test",
            "--offline",
            "--locked",
            "--manifest-path",
            join(root, "apps/mobile/src-tauri/Cargo.toml"),
            "--lib",
            shared
              ? "database::collaboration::tests::desktop_shared_projection_roundtrip"
              : "database::content_contracts::tests::desktop_block_storage_roundtrip",
            "--",
            "--ignored",
            "--exact",
            "--nocapture",
          ],
          {
            cwd: root,
            timeout: 300_000,
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, TAU_CONTENT_STORAGE_ROUNDTRIP_DB: path },
          }
        );
        const rustElapsedMs = Math.round(performance.now() - started);
        expect(rust.stdout).toContain("TAU_CONTENT_STORAGE_ROUNDTRIP_RUST_OK");
        expect(rust.stdout).toMatch(/test result: ok\. 1 passed; 0 failed/);

        const returned = new Database(path);
        cleanup.push(() => returned.open && returned.close());
        assertMain(returned, fixture, fixture.mobileExpected, fixture.counts.mobile, 4);
        if (checkpointHash) {
          expect(ContentDocumentStateTable.read(returned, fixture.contentId)?.hash).toBe(
            checkpointHash
          );
        }
        for (const table of [
          "content_document_blocks",
          "content_document_node_blocks",
          "content_document_block_counts",
        ])
          expect(
            returned
              .prepare(`SELECT count(*) AS count FROM ${table} WHERE content_id=?`)
              .get(fixture.contentId)
          ).toEqual({ count: 0 });
        expect(
          returned.prepare("SELECT id,ref_count FROM white_board_contents ORDER BY id").all()
        ).toEqual([
          { id: 21, ref_count: 0 },
          { id: 22, ref_count: 1 },
        ]);
        expect(
          returned.prepare("SELECT content_id FROM white_board_content_pending_releases").all()
        ).toEqual([{ content_id: 21 }]);
        const entities = [
          {
            node_id: "roundtrip-board",
            source_id: fixture.sourceId,
            entity_kind: "whiteboard-content",
            entity_id: "roundtrip-board-22",
          },
        ];
        if (shared)
          entities.push({
            node_id: "roundtrip-database",
            source_id: fixture.sourceId,
            entity_kind: "data-table",
            entity_id: "roundtrip-database-32",
          });
        const readEntities = () =>
          returned
            .prepare(
              "SELECT node_id,source_id,entity_kind,entity_id FROM content_entity_relations ORDER BY entity_kind DESC"
            )
            .all();
        expect(readEntities()).toEqual(entities);
        expect(
          returned.prepare("SELECT tags,content_id FROM cards WHERE id=?").get(fixture.cardId)
        ).toEqual({ tags: '["保留卡片标签"]', content_id: fixture.contentId });
        expect(
          returned
            .prepare("SELECT title,tags,content_id FROM articles WHERE id=?")
            .get(fixture.articleId)
        ).toEqual({
          title: "保留文章标题",
          tags: '["保留文章标签"]',
          content_id: fixture.contentId,
        });
        const mobile = ContentDocumentTable.read(returned, fixture.contentId);
        if (!mobile) throw new Error("移动写回后正文不存在");
        expect(mobile.content).toEqual(fixture.mobileExpected);
        const blocks = {
          documentId: fixture.documentId,
          title: "",
          expectedRevision: mobile.revision,
          contracts: fixture.contracts,
          blocks: [structuredClone(fixture.desktopExpected[0])],
          count: (nodes: ContentNode[]) => getContentLength(nodes as never),
          countRules: "roundtrip-v1",
        };
        if (shared) {
          assertDataTables(returned, true);
          const { documentId, serverUrl } = sharedFixture.binding;
          const source = restoreContentBinding(
            returned,
            sharedFixture.databaseName,
            documentId,
            serverUrl
          );
          expect(source).toMatchObject({
            contentId: fixture.contentId,
            contentCreatedAt: fixture.createdAt,
            librarySourceId: fixture.sourceId,
            contentDocumentId: fixture.documentId,
            projectionRevision: mobile.revision,
            sourceType: "article",
            sourceId: fixture.articleId,
          });
          if (!source) throw new Error("移动写回后协作绑定不存在");
          const projection = new SqliteContentProjection(returned, source, {
            id: documentId,
            serverUrl,
            mode: "shared",
          });
          expect(projection.readHead().formatVersion).toBe(4);
          expect(() =>
            projection.commit({ kind: "blocks", ...blocks, expectedRevision: "失效修订" })
          ).toThrow(/修订/);
          expect(projection.commit({ kind: "blocks", ...blocks }).changed).toBe(true);
          assertDataTables(returned, true);
        } else ContentDocumentBlocks.commit(returned, fixture.contentId, blocks);
        assertMain(returned, fixture, fixture.desktopExpected, fixture.counts.desktop, 5);
        if (!shared) {
          await reconcileContentState(
            new LocalContentSource(returned, "roundtrip", fixture.contentId),
            () => undefined
          );
          const checkpoint = ContentDocumentStateTable.read(returned, fixture.contentId);
          if (!checkpoint) throw new Error("真实 Rust 往返后缺少协同检查点");
          const restored = ContentDocumentStateTable.restore(checkpoint);
          try {
            expect(readDocumentIdentity(restored)).toMatchObject(identity);
            expect(readNodeDocument(restored).content).toMatchObject(fixture.desktopExpected);
            expect(checkpoint.projectionRevision).toBe(
              ContentDocumentTable.read(returned, fixture.contentId)?.revision
            );
          } finally {
            restored.destroy();
          }
        }
        expect(readEntities()).toEqual(entities);
        expect(
          returned.prepare("SELECT id,ref_count FROM white_board_contents ORDER BY id").all()
        ).toEqual([
          { id: 21, ref_count: 0 },
          { id: 22, ref_count: 1 },
        ]);
        const report = {
          status: "passed",
          fixtureVersion: fixture.fixtureVersion,
          fixtureSha256: createHash("sha256").update(baselineBytes).digest("hex"),
          ...(shared
            ? {
                extensionSha256: createHash("sha256").update(sharedBytes).digest("hex"),
                stableSharedBinding: true,
                nativeWriteGuardsAndRollback: true,
                tableAndRowHolders: true,
              }
            : {}),
          node: process.version,
          rustElapsedMs,
          layouts: [5, 4, 5],
          rustSummary: rust.stdout.split("\n").filter(line => line.startsWith("test result:")),
        };
        console.info("[content-storage-roundtrip]", JSON.stringify(report));
        if (process.env.TAU_CONTENT_ROUNDTRIP_REPORT) {
          const path = shared
            ? `${process.env.TAU_CONTENT_ROUNDTRIP_REPORT}.shared.json`
            : process.env.TAU_CONTENT_ROUNDTRIP_REPORT;
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, JSON.stringify(report, null, 2) + "\n");
        }
      },
      330_000
    );
  }
);

it.runIf(process.env.TAU_CONTENT_STORAGE_ROUNDTRIP === "1").each([false, true])(
  "移动保存候选经真实 Rust 原子提交，晚到输入、只改状态和仅删除保持正确基线（首笔后台：%s）",
  async initialCold => {
    const directory = mkdtempSync(join(tmpdir(), "tau-content-storage-roundtrip-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "roundtrip.db"),
      database = new Database(path);
    cleanup.push(() => database.open && database.close());
    database.exec(schema);
    const generation = crypto.randomUUID(),
      content = [structuredClone(baseline.desktopInitial[0])];
    database
      .prepare("INSERT INTO schema_meta(key,value,updated_at) VALUES('local_generation',?,1)")
      .run(generation);
    database
      .prepare("INSERT INTO library_identity VALUES(1,?,?,NULL,1)")
      .run(baseline.sourceId, baseline.libraryBaselineId);
    database
      .prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(7,1,2,'[]',0,1)"
      )
      .run();
    ContentDocumentTable.commit(
      database,
      7,
      { documentId: baseline.documentId, contracts: baseline.contracts, content },
      { installDocument: true, count: getContentLength(content as never) }
    );
    const initial = ContentDocumentTable.read(database, 7);
    if (!initial) throw new Error("缺少初始正文");
    const projected = structuredClone(content);
    const leaf = projected[0].children?.[0];
    if (!leaf) throw new Error("缺少初始文本");
    delete leaf.type;
    ContentDocumentBlocks.commit(database, 7, {
      documentId: baseline.documentId,
      expectedRevision: initial.revision,
      contracts: baseline.contracts,
      blocks: projected,
      order: projected.map(node => String(node.collabId)),
      count: nodes => getContentLength(nodes as never),
      countRules: "candidate-count-rules",
    });
    let initialTime = database.prepare("SELECT update_time FROM contents WHERE id=7").pluck().get();
    let initialBlocks = database
      .prepare("SELECT * FROM content_document_blocks WHERE content_id=7")
      .all();
    let initialLayout = 5,
      initialOperations = 0;
    const head = ContentDocumentTable.read(database, 7);
    if (!head) throw new Error("缺少初始正文");
    const doc = await createInitialNodeDocument(
      { sourceId: baseline.sourceId, documentId: baseline.documentId, revision: head.revision },
      {
        title: initialCold ? "" : "原有标题",
        bannerBg: "",
        bannerPosition: "center",
        content: head.content,
      },
      baseline.contracts,
      { allowLocalResources: true }
    );
    const tree = new NodeTree(doc),
      block = String(content[0].collabId);
    const insertOwners = () =>
      database.exec(`INSERT INTO articles(id,title,create_time,update_time,content_id) VALUES(1,'原有标题',1,1,7);
      INSERT INTO project_item(id,title,content_id,create_time,update_time) VALUES(2,'原有标题',7,1,1);`);
    if (!initialCold) insertOwners();
    expect(ContentDocumentStateTable.read(database, 7)).toBeUndefined();
    let checkpoint: ContentDocumentStateResponse | undefined;
    let receipt:
      | {
          document: ContentDetailResponse;
          checkpoint: ContentDocumentStateResponse;
          operations: number;
        }
      | undefined;
    const exchange = async (value: Record<string, unknown> | Record<string, unknown>[]) => {
      const context = (item: Record<string, unknown>) => ({
        ...item,
        contentId: 7,
        expectedDatabaseName: "roundtrip",
        expectedGeneration: generation,
      });
      writeFileSync(
        join(directory, "prepared-state.json"),
        JSON.stringify(Array.isArray(value) ? value.map(context) : context(value))
      );
      const rust = await execute(
        "cargo",
        [
          "test",
          "--offline",
          "--locked",
          "--manifest-path",
          join(root, "apps/mobile/src-tauri/Cargo.toml"),
          "--lib",
          "database::content_state::tests::desktop_prepared_snapshot_roundtrip",
          "--",
          "--ignored",
          "--exact",
          "--nocapture",
        ],
        {
          cwd: root,
          timeout: 300_000,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, TAU_CONTENT_STORAGE_ROUNDTRIP_DB: path },
        }
      );
      expect(rust.stdout).toMatch(/test result: ok\. 1 passed; 0 failed/);
      const result = JSON.parse(readFileSync(join(directory, "state-receipt.json"), "utf8")) as {
        document: ContentDetailResponse;
        checkpoint: ContentStateReadResponse;
        operations: number;
      };
      const checkpoint = await normalizeContentStateRead(result.checkpoint, {
        sourceId: baseline.sourceId,
        documentId: baseline.documentId,
      });
      if (!checkpoint) throw new Error("缺少原生正文状态或初始化锚");
      return { ...result, checkpoint };
    };
    try {
      for (let step = 0; step < 9; step++) {
        let coldVersions: { id: string; content: ContentNode[] }[] = [];
        let expectedInitialHistory: unknown;
        if (step === 0) {
          const extra = await prepareContentContract("candidate.heading", {
            type: "header",
            kind: "block",
            dataVersion: 1,
          });
          await tree.installContracts({ [extra.id]: extra.contract }, {});
        } else if (step === 1) tree.insertText(block, 0, "已捕获", {});
        else if (step <= 3) doc.getText("title").insert(0, `标题${step}`);
        else if (step === 4) {
          const vector = Y.encodeStateVector(doc);
          tree.deleteText(block, 0, 1, {});
          expect(Y.encodeStateVector(doc)).toEqual(vector);
        }
        if (step === 5) database.exec("UPDATE project_item SET title='原生队列改名' WHERE id=2");
        if (step === 6) {
          tree.insertText(block, 0, "本机未投影", {});
          const stored = ContentDocumentTable.read(database, 7);
          if (!stored) throw new Error("缺少冷写来源");
          const changed = structuredClone(stored.content);
          const last = changed[0].children?.at(-1);
          if (!last || typeof last.text !== "string") throw new Error("缺少冷写文本");
          last.text += "后台";
          ContentDocumentTable.commit(
            database,
            7,
            { ...stored, content: changed },
            {
              projection: true,
              expectedRevision: stored.revision,
              count: getContentLength(changed as never),
            }
          );
        }
        if (step === 0 && initialCold) {
          const current = ContentDocumentTable.read(database, 7);
          if (!current) throw new Error("缺少未初始化原投影");
          const versions: ContentNode[][] = [],
            commands: Record<string, unknown>[] = [];
          let changed = structuredClone(current.content);
          for (let index = 0; index < 2; index++) {
            changed = structuredClone(changed);
            const last = changed[0].children?.at(-1);
            if (!last || typeof last.text !== "string") throw new Error("缺少首笔后台文本");
            last.text += `首笔后台${index}`;
            commands.push({
              content: changed,
              contracts: current.contracts,
              count: getContentLength(changed as never),
              expectedSourceId: baseline.sourceId,
              expectedDocumentId: baseline.documentId,
              expectedRevision: current.revision,
            });
            versions.push(changed);
          }
          const raw = await exchange(commands);
          expect(raw.document.stateHash ?? undefined).toBeUndefined();
          expect(raw.checkpoint.initial?.kind).toBe("initial");
          expect(
            raw.checkpoint.intents?.map(intent => JSON.parse(intent.payload).after.content)
          ).toEqual(versions);
          coldVersions = (raw.checkpoint.intents ?? []).map((intent, index) => ({
            id: intent.id,
            content: versions[index],
          }));
          insertOwners();
          checkpoint = {
            ...raw.checkpoint,
            intents: ContentDocumentIntents.read(database, 7).filter(
              intent => intent.kind !== "initial"
            ),
          };
          receipt = { ...raw, checkpoint };
          initialTime = database
            .prepare("SELECT update_time FROM contents WHERE id=7")
            .pluck()
            .get();
          initialBlocks = database
            .prepare("SELECT * FROM content_document_blocks WHERE content_id=7")
            .all();
          initialLayout = 4;
          initialOperations = raw.operations;
        }
        if (step >= 7) {
          if (!checkpoint) throw new Error("缺少已有原生检查点");
          const baseHash = checkpoint.hash;
          const current = ContentDocumentTable.read(database, 7);
          if (!current) throw new Error("缺少真实 Rust 冷写基准");
          const commands: Record<string, unknown>[] = [],
            versions: ContentNode[][] = [];
          let changed = structuredClone(current.content);
          const rounds = process.env.TAU_CONTENT_INTENT_STRESS === "1" ? 160 : 2;
          for (let index = 0; index < rounds; index++) {
            changed = structuredClone(changed);
            const original = changed.find(node => node.collabId === block),
              text = original?.children?.at(-1);
            if (!text || typeof text.text !== "string") throw new Error("缺少真实 Rust 冷写文本");
            text.text += `原生${step}-${index}`;
            if (rounds > 2 && original) {
              if (index % 9 === 1)
                changed.push({ ...structuredClone(original), collabId: `new-${step}-${index}` });
              if (index % 9 === 4 && changed.length > 1) {
                const position = changed.findIndex(node => node.collabId !== block);
                if (position >= 0) changed.splice(position, 1);
              }
              if (index % 5 === 3) changed.reverse();
            }
            commands.push({
              content: changed,
              contracts: current.contracts,
              count: getContentLength(changed as never),
              expectedSourceId: baseline.sourceId,
              expectedDocumentId: baseline.documentId,
              expectedRevision: current.revision,
            });
            versions.push(changed);
          }
          const raw = await exchange(commands);
          expect(raw.checkpoint.hash).toBe(baseHash);
          expect(
            raw.checkpoint.intents?.map(intent => JSON.parse(intent.payload).after.content)
          ).toEqual(versions);
          coldVersions = (raw.checkpoint.intents ?? []).map((intent, index) => ({
            id: intent.id,
            content: versions[index],
          }));
          receipt = raw;
          checkpoint = raw.checkpoint;
          tree.insertText(block, 0, `原生写入期间的本机输入${step}`, {});
          if (step === 8) {
            if (!receipt) throw new Error("缺少跨端恢复投影");
            const mobile = await (
              await ContentSaveSnapshot.reconcile(
                receipt.document,
                { database: "roundtrip", generation, version: 0 },
                checkpoint
              )
            ).prepare();
            await reconcileContentState(
              new LocalContentSource(database, "roundtrip", 7),
              () => undefined
            );
            const restored = ContentDocumentStateTable.read(database, 7);
            if (!restored) throw new Error("桌面未提交原生冷写检查点");
            expect(restored.hash).toBe(mobile.documentState.hash);
            Y.applyUpdate(doc, restored.state);
            checkpoint = { ...restored, state: Buffer.from(restored.state).toString("base64") };
          }
        }
        const observed = ContentDocumentTable.read(database, 7);
        if (!observed) throw new Error("缺少保存观察头");
        const source = {
          contentId: 7,
          librarySourceId: baseline.sourceId,
          documentId: baseline.documentId,
          revision: observed.revision,
          stateHash: observedContentStateHash(checkpoint),
          documentTitle: receipt?.document.documentTitle ?? "原有标题",
        };
        let snapshot: ContentSaveSnapshot;
        if (step >= 5 || checkpoint?.initial) {
          if (!checkpoint) throw new Error("缺少恢复检查点");
          const pending = ContentDocumentIntents.read(database, 7).filter(
            intent => intent.kind !== "initial"
          );
          const actual = {
            ...receipt?.document,
            ...source,
            createTime: 1,
            updateTime: 2,
            card: null,
            count: 0,
            content: observed.content as ContentDetailResponse["content"],
            contracts: observed.contracts,
            stateIntent: pending.at(-1)?.id,
          };
          const recovered = await ContentSaveSnapshot.reconcile(
            actual,
            { database: "roundtrip", generation, version: 0 },
            { ...checkpoint, intents: pending }
          );
          const prepared = await recovered.prepare();
          if (step === 0 && initialCold) {
            const clone = join(directory, "desktop-initial.db");
            await database.backup(clone);
            const other = new Database(clone);
            try {
              other.pragma("foreign_keys=ON");
              await reconcileContentState(
                new LocalContentSource(other, "roundtrip", 7),
                () => undefined,
                () => undefined
              );
              expect(ContentDocumentStateTable.read(other, 7)?.hash).toBe(
                prepared.documentState.hash
              );
              expectedInitialHistory = other
                .prepare(
                  "SELECT version_key,json_extract(previous_id,'$[1]') AS previous_key,checkpoint,metadata,state FROM content_history_versions WHERE document_id=? ORDER BY sequence"
                )
                .all(baseline.documentId)
                .map(row => {
                  const item = row as { metadata: string };
                  return { ...item, metadata: JSON.parse(item.metadata) };
                });
              expect(other.pragma("foreign_key_check")).toEqual([]);
            } finally {
              other.close();
            }
          }
          Y.applyUpdate(doc, Buffer.from(prepared.documentState.state, "base64"));
          snapshot = recovered.withDocument(doc);
        } else
          snapshot = ContentSaveSnapshot.capture(
            doc,
            source,
            { database: "roundtrip", generation, version: 0 },
            { base: checkpoint }
          );
        const prepared = await snapshot.prepare();
        if (step === 1) tree.insertText(block, 0, "等待期间的输入", {});
        const previous = receipt;
        const contentOperations = database
          .prepare("SELECT COUNT(*) FROM operation WHERE operation_content_type='content'")
          .pluck()
          .get();
        receipt = await exchange({
          ...prepared,
          count: getContentLength(prepared.content as never),
        });
        if (!receipt) throw new Error("缺少原生提交回执");
        await snapshot.assertCommitted(receipt.document);
        expect(database.prepare("SELECT title FROM articles WHERE id=1").pluck().get()).toBe(
          prepared.documentState.title
        );
        expect(database.prepare("SELECT title FROM project_item WHERE id=2").pluck().get()).toBe(
          prepared.documentState.title
        );
        expect(database.prepare("SELECT intent_id FROM content_document_intents").all()).toEqual(
          []
        );
        if (expectedInitialHistory) {
          const nativeHistory = database
            .prepare(
              "SELECT version_key,json_extract(previous_id,'$[1]') AS previous_key,checkpoint,metadata,state FROM content_history_versions WHERE document_id=? ORDER BY sequence"
            )
            .all(baseline.documentId)
            .map(row => {
              const item = row as { metadata: string };
              return { ...item, metadata: JSON.parse(item.metadata) };
            });
          expect(nativeHistory).toEqual(expectedInitialHistory);
        }
        const history = new LibraryHistory(database);
        for (const version of coldVersions) {
          const sequence = database
            .prepare(
              "SELECT sequence FROM content_history_versions WHERE document_id=? AND version_key=?"
            )
            .pluck()
            .get(baseline.documentId, `op:content-intent:${version.id}`) as number;
          expect(Number.isSafeInteger(sequence)).toBe(true);
          const restored = history.replay(baseline.documentId, sequence);
          try {
            expect(
              contentProjectionsEqual(readNodeDocument(restored).content, version.content)
            ).toBe(true);
          } finally {
            restored.destroy();
          }
        }
        const restored = ContentDocumentStateTable.restore({
          state: Buffer.from(receipt.checkpoint.state, "base64"),
          hash: receipt.checkpoint.hash,
        });
        try {
          expect(Y.encodeStateAsUpdate(restored)).toEqual(
            new Uint8Array(Buffer.from(prepared.documentState.state, "base64"))
          );
          expect(readNodeDocument(restored).content).toEqual(prepared.content);
          if (step === 0) {
            expect(
              database.prepare("SELECT update_time FROM contents WHERE id=7").pluck().get()
            ).toBe(initialTime);
            expect(
              database.prepare("SELECT * FROM content_document_blocks WHERE content_id=7").all()
            ).toEqual(initialBlocks);
            expect(
              database
                .prepare("SELECT format_version FROM content_documents WHERE content_id=7")
                .pluck()
                .get()
            ).toBe(initialLayout);
            expect(receipt.operations).toBe(initialOperations);
          }
          if (step === 1) expect(JSON.stringify(prepared.content)).not.toContain("等待期间的输入");
          if (step === 5) expect(restored.getText("title").toString()).toBe("原生队列改名");
          if (step === 6) {
            expect(JSON.stringify(prepared.content)).toContain("本机未投影");
            expect(JSON.stringify(prepared.content)).toContain("后台");
          }
          if (step >= 7)
            expect(JSON.stringify(prepared.content)).toContain(`原生写入期间的本机输入${step}`);
          if (step === 3 && previous) {
            expect(receipt.document.revision).toBe(previous.document.revision);
            expect(receipt.document.updateTime).toBe(previous.document.updateTime);
            expect(receipt.operations).toBe(previous.operations + 2);
            expect(
              database
                .prepare("SELECT COUNT(*) FROM operation WHERE operation_content_type='content'")
                .pluck()
                .get()
            ).toBe(contentOperations);
            expect(receipt.checkpoint.hash).not.toBe(previous.checkpoint.hash);
          }
        } finally {
          restored.destroy();
        }
        checkpoint = receipt.checkpoint;
      }
      expect(database.pragma("foreign_key_check")).toEqual([]);
      expect(database.pragma("integrity_check", { simple: true })).toBe("ok");
    } finally {
      tree.dispose();
      doc.destroy();
    }
  },
  process.env.TAU_CONTENT_INTENT_STRESS === "1" ? 600_000 : 330_000
);
