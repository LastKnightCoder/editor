// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import * as Y from "yjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, createServer } from "vite";
import { chromium } from "@playwright/test";
import {
  NodeTree,
  readNodeDocument,
  readDocumentIdentity,
  collectNodeDocumentResources,
  type ContentNode,
} from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { ContentDocumentBlocks } from "../../main/modules/tables/content-document-blocks";
import { getContentLength } from "@/utils/helper";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { contentPublicationPolicy } from "../../main/modules/database-replication/content-publication";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { CollaborationLocalStore } from "../../main/modules/collaboration/local-store";
import { captureLibraryHistory } from "../../main/modules/content-runtime/library-history";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { sqliteDocumentHistory } from "../../main/modules/content-runtime/closed-content-history";
import { ordinary } from "./table-reference-fixture";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import type {} from "../../../../mobile/validation/replication/business-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const logical = (db: Database.Database) =>
  db
    .prepare(
      "SELECT row_key,COALESCE(materialized,baseline) value FROM replica_rows ORDER BY row_key"
    )
    .all() as { row_key: string; value: Buffer }[];
function expectLogicalEqual(actual: Database.Database, expected: Database.Database) {
  const left = logical(actual),
    right = logical(expected);
  expect(left.map(row => row.row_key)).toEqual(right.map(row => row.row_key));
  // 二进制仍比较全部字节，避免通用对象比较器逐属性遍历数千万个字节。
  for (const [index, row] of left.entries())
    expect(row.value.equals(right[index].value), `logical row: ${row.row_key}`).toBe(true);
}
function state(db: Database.Database, documentId: string) {
  const row = db
    .prepare(
      "SELECT d.content_id,s.state,s.state_hash FROM content_documents d JOIN content_document_states s USING(content_id) WHERE d.document_id=?"
    )
    .safeIntegers(false)
    .get(documentId) as { content_id: number; state: Buffer; state_hash: string } | undefined;
  if (!row) throw new Error("actual document state absent");
  return row;
}
function opened(db: Database.Database, documentId: string) {
  const row = state(db, documentId),
    doc = new Y.Doc({ gc: false });
  Y.applyUpdate(doc, row.state);
  return { row, doc, tree: new NodeTree(doc) };
}
const text = (nodes: ContentNode[]): string =>
  nodes.map(node => String(node.text ?? "") + (node.children ? text(node.children) : "")).join("");
function projection(db: Database.Database, id: number) {
  return ContentDocumentTable.read(
    new Proxy(db, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => target.prepare(sql).safeIntegers(false);
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }),
    id
  );
}
const tasks = (db: Database.Database) =>
  db
    .prepare(
      "SELECT d.document_id,i.task_id,i.part_key FROM document_task_identities i JOIN content_documents d ON d.content_id=i.content_id ORDER BY 1,2,3"
    )
    .all();

it.runIf(process.env.TAU_MOBILE_CONTENT_BROWSER === "1")(
  "真实正文在移动工作线程和Rust主库合入并发修改，投影回滚及重开后契约与任务读取保持同一权威",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/mobile-content-browser", randomUUID());
    mkdirSync(directory, { recursive: true });
    const startedAt = Date.now(),
      progress = (stage: string, details: Record<string, unknown> = {}) =>
        writeFileSync(
          join(directory, "progress.json"),
          JSON.stringify({ stage, elapsedMs: Date.now() - startedAt, ...details }, null, 2)
        );
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await original.backup(file);
    original.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const archivedBaselineVersions = Number(
      db.prepare("SELECT count(*) FROM content_history_versions").pluck().get()
    );
    progress("source-open", { archivedBaselineVersions });
    const candidates = db
      .prepare(
        "SELECT document_id FROM content_documents ORDER BY length((SELECT state FROM content_document_states WHERE content_id=content_documents.content_id)),document_id"
      )
      .pluck()
      .all() as string[];
    const documents = candidates
      .filter(id => {
        const value = opened(db, id);
        try {
          return value.tree
            .snapshot()
            .some(
              node => node.type === "paragraph" && typeof node.children?.[0]?.text === "string"
            );
        } finally {
          value.tree.dispose();
          value.doc.destroy();
        }
      })
      .slice(0, 2);
    if (documents.length !== 2) throw new Error("two actual readable node documents required");
    const first = state(db, documents[0]),
      stored = ContentDocumentTable.read(db, first.content_id);
    if (!stored) throw new Error("initial projection absent");
    ContentDocumentBlocks.commit(db, first.content_id, {
      documentId: stored.documentId,
      expectedRevision: stored.revision,
      contracts: stored.contracts,
      blocks: stored.content,
      order: stored.content.map(node => String(node.collabId)),
      count: nodes => getContentLength(nodes as import("slate").Descendant[]),
      countRules: "browser-content-pressure",
    });
    db.prepare(
      "UPDATE content_document_states SET projection_revision=(SELECT revision FROM content_documents WHERE content_id=?) WHERE content_id=?"
    ).run(first.content_id, first.content_id);
    expect(
      db.prepare("SELECT content FROM contents WHERE id=?").pluck().get(first.content_id)
    ).toBeNull();
    const policies = noteValidationPolicies(readReplicationCatalog(db), true, true);
    const captureTables = [
      ...new Set([
        ...Object.entries(policies)
          .filter(([, policy]) => policy.scope !== "local")
          .map(([name]) => name),
        "content_document_intents",
        "content_document_intent_log",
        "content_document_initial_states",
        "content_document_projection_receipts",
        "content_document_cache_receipts",
        "content_document_history_receipts",
      ]),
    ]
      .filter(
        name =>
          Boolean(
            db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name)
          ) && !name.startsWith("replica_")
      )
      .sort();
    const sourceStore = await ReplicaStore.open(
      new ReplicaDriver({}, file),
      { source: "library", epoch: "mobile-content", actor: "mobile" },
      policies,
      undefined,
      undefined,
      desktopReplicaCodecs,
      { projector: contentReplicaProjection, publicationPolicy: contentPublicationPolicy }
    );
    const checkpoint = sourceStore.checkpoint(),
      configuration = {
        sourceId: "library",
        generation: "generation",
        epoch: "mobile-content",
        actor: "mobile",
        profileHash: sourceStore.profile.hash,
        tables: captureTables,
      };
    sourceStore.close();
    const savedState = db.prepare("SELECT * FROM replica_state").get() as Record<string, unknown>;
    db.exec("DELETE FROM replica_state");
    const openNative = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = openNative();
    let desktop: ReplicaStore | undefined,
      full: ReplicaStore | undefined,
      sync: AutomaticReplicaSync | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let desktopHistory: CollaborationLocalStore | undefined;
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") });
    const site = join(directory, "site");
    await build({
      configFile: false,
      root: resolve("../mobile"),
      logLevel: "error",
      build: {
        outDir: site,
        rolldownOptions: { input: resolve("../mobile/validation/replication/business.html") },
      },
    });
    const server = await createServer({
      configFile: false,
      root: site,
      logLevel: "error",
      plugins: [
        {
          name: "native-content-verification",
          configureServer(current) {
            current.middlewares.use((request, response, next) => {
              if (request.url !== "/replica-native") {
                next();
                return;
              }
              void (async () => {
                try {
                  let raw = "";
                  for await (const chunk of request) raw += String(chunk);
                  const result = await port.request(JSON.parse(raw));
                  response.setHeader("content-type", "application/json");
                  response.end(JSON.stringify({ result }));
                } catch (error) {
                  response.statusCode = 500;
                  response.end(
                    JSON.stringify({
                      error: error instanceof Error ? error.message : String(error),
                    })
                  );
                }
              })();
            });
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/objects": relay.url, "/changes": relay.url },
      },
    });
    let writes = 0,
      faults = 0,
      reopens = 0;
    try {
      await port.request({ action: "configure", configuration });
      const keys = Object.keys(savedState);
      db.prepare(
        `INSERT INTO replica_state(${keys.join(",")})VALUES(${keys.map(() => "?").join(",")})`
      ).run(...Object.values(savedState));
      await db.backup(join(directory, "baseline.db"));
      const create = async (actor: string) => {
        const driver = new ReplicaDriver({}, join(directory, `${actor}.db`));
        driver.db.exec(schema);
        return ReplicaStore.open(
          driver,
          { source: "library", epoch: configuration.epoch, actor },
          policies,
          checkpoint,
          undefined,
          desktopReplicaCodecs,
          {
            projector: contentReplicaProjection,
            publicationPolicy: contentPublicationPolicy,
            eventWindow: actor === "full" ? false : undefined,
          }
        );
      };
      desktop = await create("desktop");
      full = await create("full");
      desktopHistory = new CollaborationLocalStore(directory, "desktop-history.db");
      progress("replicas-open");
      const peer = desktop;
      const desktopDatabase = ordinary(managedReplicaDatabase(peer)),
        desktopOperations: string[] = [],
        nativeOperations: string[] = [],
        nativeOperationStates: { operationId: string; documentId: string; stateHash: string }[] =
          [];
      const commitDesktopEdit = (value: ReturnType<typeof opened>) => {
        if (!desktopHistory) throw new Error("desktop history cache unavailable");
        const document = value.doc.getMap("meta").get("documentId") as string;
        const before = new Y.Doc({ gc: false });
        Y.applyUpdate(before, value.row.state);
        try {
          const operationId = randomUUID(),
            after = Buffer.from(Y.encodeStateAsUpdate(value.doc));
          peer.write(() => {
            sqliteDocumentHistory(desktopDatabase).append(document, {
              operationId,
              actor: { actorId: "desktop", actorName: "本机", source: "桌面编辑" },
              previousRevision: hash(value.row.state),
              revision: hash(after),
              update: Y.encodeStateAsUpdate(value.doc, Y.encodeStateVector(before)),
              before: () => value.row.state,
              after: () => after,
              mergeable: false,
            });
            desktopDatabase
              .prepare("UPDATE content_document_states SET state=? WHERE content_id=?")
              .run(after, value.row.content_id);
          });
          desktopOperations.push(operationId);
          const current = state(desktopDatabase, document);
          captureLibraryHistory(desktopDatabase, desktopHistory, document, false, undefined, {
            contentId: current.content_id,
            stateHash: current.state_hash,
          });
          if (!new HistoryResourceSets(desktopDatabase).prepare(document))
            throw new Error("desktop history preparation page remained pending");
        } finally {
          before.destroy();
        }
      };
      sync = new AutomaticReplicaSync(
        peer,
        new LoopbackReplicaProvider(relay.url, relay.token),
        1,
        600000
      );
      progress("checkpoint-publish");
      await sync.start();
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("content server absent");
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TAU_BROWSER_CHANNEL ?? "msedge",
      });
      const page = await browser.newPage(),
        errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/validation/replication/business.html`);
      await page.waitForFunction(() => Boolean(window.mobileBusiness), {}, { timeout: 30000 });
      progress("worker-open");
      await page.evaluate(input => window.mobileBusiness.open(input), {
        scope: { database: "library", configuration },
        options: { policies, maxBatches: 31, projections: ["content"] as const },
        relayToken: relay.token,
      });
      progress("worker-ready");
      const flush = async () => {
        await page.evaluate(() => window.mobileBusiness.flush());
        await sync?.flush();
        await page.evaluate(() => window.mobileBusiness.flush());
      };
      const taskContract = await prepareContentContract("tau.check-list-pressure", {
        type: "check-list-item",
        kind: "block",
        dataVersion: 1,
      });
      const markers: Record<string, string[]> = Object.fromEntries(documents.map(id => [id, []]));
      const initialRemote = opened(peer.driver.db, documents[0]);
      try {
        const paragraph = initialRemote.tree
          .snapshot()
          .find(node => node.type === "paragraph" && typeof node.children?.[0]?.text === "string");
        if (!paragraph) throw new Error("initial remote paragraph absent");
        initialRemote.tree.insertText(
          String(paragraph.collabId),
          0,
          "纯远端分块接收 ",
          "initial-remote-edit"
        );
        commitDesktopEdit(initialRemote);
      } finally {
        initialRemote.tree.dispose();
        initialRemote.doc.destroy();
      }
      await sync.flush();
      await flush();
      expect(
        db
          .prepare("SELECT count(*) FROM content_document_blocks WHERE content_id=?")
          .pluck()
          .get(first.content_id)
      ).toBe(0);
      expect(text(projection(db, first.content_id)?.content ?? [])).toContain("纯远端分块接收 ");
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0);
      markers[documents[0]].push("纯远端分块接收 ");
      for (let round = 0; round < 12; round++) {
        const documentId = documents[round % 2],
          native = opened(db, documentId),
          remote = opened(peer.driver.db, documentId);
        const detail = ContentDocumentTable.read(db, native.row.content_id);
        if (!detail) throw new Error("native projection absent");
        const cacheId = `local:library:${documentId}:generation`;
        let cached = await port.request<{
          metadata: Record<string, unknown>;
          state: string;
          updates: string[];
          revision: string;
        } | null>({ action: "readHistoryCache", id: cacheId });
        if (!cached) {
          const identity = readDocumentIdentity(native.doc),
            metadata = {
              id: cacheId,
              mode: "local",
              pending: false,
              baselineId: identity.baselineId,
              epoch: identity.epoch,
              source: {
                databaseName: "library",
                generation: "generation",
                librarySourceId: "library",
                contentDocumentId: documentId,
                contentId: native.row.content_id,
                contentCreatedAt: db
                  .prepare("SELECT create_time FROM contents WHERE id=?")
                  .pluck()
                  .get(native.row.content_id),
              },
            };
          await port.request({
            action: "writeHistoryCache",
            snapshot: true,
            payload: {
              documentId: cacheId,
              metadata,
              state: native.row.state.toString("base64"),
              resources: collectNodeDocumentResources(native.doc),
            },
          });
          cached = await port.request({ action: "readHistoryCache", id: cacheId });
        }
        if (!cached) throw new Error("native cache baseline absent");
        let payload: Record<string, unknown>;
        try {
          await native.tree.installContracts(
            { [taskContract.id]: taskContract.contract },
            "native-contract"
          );
          const paragraph = native.tree
            .snapshot()
            .find(
              node => node.type === "paragraph" && typeof node.children?.[0]?.text === "string"
            );
          if (!paragraph) throw new Error("native editable paragraph absent");
          native.tree.insertText(String(paragraph.collabId), 0, `手机-${round} `, "native-edit");
          native.tree.insertNode(
            {
              type: "check-list-item",
              collabId: `task-node-${round}`,
              tauContract: taskContract.id,
              taskId: `browser-task-${round}`,
              checked: false,
              children: [{ text: `待办-${round}` }],
            },
            null,
            native.tree.snapshot().length,
            "native-task",
            true
          );
          if (round >= 4) native.tree.removeNode(`task-node-${round - 4}`, "remove-task");
          const snapshot = readNodeDocument(native.doc),
            bytes = Buffer.from(Y.encodeStateAsUpdate(native.doc));
          const cachedDocument = new Y.Doc({ gc: false }),
            operationId = randomUUID();
          let cacheRevision: string;
          try {
            Y.applyUpdate(cachedDocument, Buffer.from(cached.state, "base64"));
            for (const update of cached.updates)
              Y.applyUpdate(cachedDocument, Buffer.from(update, "base64"));
            cacheRevision = await port.request<string>({
              action: "writeHistoryCache",
              payload: {
                documentId: cacheId,
                metadata: { ...cached.metadata, pending: true },
                state: Buffer.from(
                  Y.encodeStateAsUpdate(native.doc, Y.encodeStateVector(cachedDocument))
                ).toString("base64"),
                resources: collectNodeDocumentResources(native.doc),
                history: { operationId },
              },
            });
          } finally {
            cachedDocument.destroy();
          }
          nativeOperations.push(operationId);
          nativeOperationStates.push({ operationId, documentId, stateHash: hash(bytes) });
          payload = {
            contentId: native.row.content_id,
            content: snapshot.content,
            contracts: native.doc.getMap("node-tree:contracts").toJSON(),
            expectedRevision: detail.revision,
            expectedDocumentId: documentId,
            expectedSourceId: "library",
            expectedDatabaseName: "library",
            expectedGeneration: "generation",
            count: 0,
            documentState: {
              title: snapshot.title,
              state: bytes.toString("base64"),
              hash: hash(bytes),
              expectedHash: native.row.state_hash,
              cacheReceipt: { cacheId, cacheRevision },
            },
          };
          const other = remote.tree
            .snapshot()
            .find(
              node => node.type === "paragraph" && typeof node.children?.[0]?.text === "string"
            );
          if (!other) throw new Error("desktop editable paragraph absent");
          remote.tree.insertText(String(other.collabId), 0, `电脑-${round} `, "desktop-edit");
          remote.doc.getText("title").insert(0, `标题-${round} `);
          commitDesktopEdit(remote);
        } finally {
          native.tree.dispose();
          native.doc.destroy();
          remote.tree.dispose();
          remote.doc.destroy();
        }
        if (round % 4 === 0) {
          const before = ContentDocumentTable.read(db, native.row.content_id);
          await port.request({ action: "fail" });
          await expect(port.request({ action: "updateContent", payload })).rejects.toThrow(
            "native capture fault"
          );
          expect(ContentDocumentTable.read(db, native.row.content_id)).toEqual(before);
          await port.request({ action: "resume" });
          faults++;
        }
        await port.request({ action: "updateContent", payload });
        writes++;
        await sync.flush();
        if (round % 4 === 1) {
          const before = ContentDocumentTable.read(db, native.row.content_id);
          await port.request({
            action: "unmanaged",
            sql: `CREATE TEMP TRIGGER fail_content_receive BEFORE UPDATE ON main.contents WHEN NEW.id=${native.row.content_id} BEGIN SELECT RAISE(ABORT,'content receive fault');END`,
          });
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "Native apply refused"
          );
          expect(ContentDocumentTable.read(db, native.row.content_id)).toEqual(before);
          await port.request({ action: "unmanaged", sql: "DROP TRIGGER fail_content_receive" });
          faults++;
        }
        if (round % 4 === 2) {
          await page.evaluate(() => window.mobileBusiness.arm("lost"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "acknowledgement lost"
          );
          faults++;
        }
        if (round === 7) {
          await page.evaluate(() => window.mobileBusiness.arm("crash"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "exited 95"
          );
          await expect(port.close()).rejects.toThrow("exited 95");
          port = openNative();
          faults++;
          reopens++;
        }
        await flush();
        markers[documentId].push(`手机-${round} `, `电脑-${round} `);
        for (const connection of [db, peer.driver.db]) {
          const value = opened(connection, documentId);
          try {
            const snapshot = readNodeDocument(value.doc);
            for (const marker of markers[documentId])
              expect(text(snapshot.content)).toContain(marker);
            const projected = projection(connection, value.row.content_id);
            expect(projected?.content).toEqual(snapshot.content);
            expect(projected?.contracts).toEqual(value.doc.getMap("node-tree:contracts").toJSON());
          } finally {
            value.tree.dispose();
            value.doc.destroy();
          }
        }
        expectLogicalEqual(db, peer.driver.db);
        expect(tasks(db)).toEqual(tasks(peer.driver.db));
        if (round % 4 === 3 && round !== 7) {
          await port.request({ action: "reopen" });
          reopens++;
          await flush();
        }
        progress("round-complete", {
          round,
          writes,
          faults,
          reopens,
          diagnostics: await page.evaluate(() => window.mobileBusiness.diagnostics()),
        });
      }
      progress("full-replay", { writes, faults, reopens });
      for (const frame of [...peer.frames()].reverse()) {
        await full.receive(frame);
        await full.receive(frame);
      }
      full.reconcile();
      expectLogicalEqual(db, full.driver.db);
      expect(tasks(db)).toEqual(tasks(full.driver.db));
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0);
      for (const connection of [db, peer.driver.db, full.driver.db]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      expect(errors).toEqual([]);
      const diagnostics = await page.evaluate(() => window.mobileBusiness.diagnostics());
      const nativeHistory = new Database(join(directory, "history-cache.db"), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        expect(
          nativeHistory
            .prepare(
              "SELECT operation_id FROM local_content_history WHERE json_extract(metadata,'$.kind')!='baseline' ORDER BY operation_id"
            )
            .pluck()
            .all()
        ).toEqual([...nativeOperations].sort());
      } finally {
        nativeHistory.close();
      }
      expect(nativeOperations.length).toBe(writes);
      const expectedOperations = [...new Set([...desktopOperations, ...nativeOperations])];
      for (const connection of [db, peer.driver.db, full.driver.db])
        for (const operation of expectedOperations)
          expect(
            Number(
              connection
                .prepare(
                  "SELECT count(*) FROM content_history_versions v JOIN content_history_resources r ON r.version_id=v.id WHERE json_extract(v.metadata,'$.operationId')=? OR json_extract(v.metadata,'$.groupOperationId')=?"
                )
                .pluck()
                .get(operation, operation)
            )
          ).toBe(1);
      for (const connection of [db, peer.driver.db, full.driver.db])
        for (const expected of nativeOperationStates)
          expect(
            connection
              .prepare(
                "SELECT json_extract(r.data,'$.stateHash') FROM content_history_versions v JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=? AND json_extract(v.metadata,'$.operationId')=?"
              )
              .pluck()
              .get(expected.documentId, expected.operationId)
          ).toBe(expected.stateHash);
      await page.evaluate(() => window.mobileBusiness.close());
      await db.backup(join(directory, "final-native.db"));
      const report = {
        directory,
        sourceFile,
        sourceHash,
        documents,
        rounds: 12,
        writes,
        faults,
        reopens,
        markers,
        configuration,
        diagnostics,
        productionBrowser: true,
        sharedContentProjection: true,
        nativeDesktopAndFullReplayEqual: true,
        contractsAndDocumentTasksEqual: true,
        initialBlockStorageUsed: true,
        remoteBlockResetVerified: true,
        historyProfileIncluded: true,
        archivedBaselineVersions,
        desktopOperations,
        nativeOperations,
        nativeOperationStates,
        allExpectedHistoryOperationsPrepared: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/mobile-content-browser-latest.json"),
        JSON.stringify(report, null, 2)
      );
      progress("complete", { writes, faults, reopens });
    } finally {
      await sync?.stop();
      await browser?.close();
      await server.close();
      await relay.close();
      await port.close();
      desktop?.close();
      full?.close();
      if (desktopHistory?.db.open) desktopHistory.db.close();
      if (db.open) db.close();
    }
  },
  900000
);
