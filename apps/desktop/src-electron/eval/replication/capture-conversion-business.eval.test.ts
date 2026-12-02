// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import * as Y from "yjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readNodeDocument, type ContentNode } from "@tau/collaboration";
import {
  canonicalJson,
  compileReplicationProfile,
  replicaMetadataPolicies,
} from "@tau/db-schema/replication";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ReplicaStore } from "@tau/database-replication/store";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import { noteValidationPolicies } from "../../main/modules/database-replication/content-validation";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import { contentPublicationPolicy } from "../../main/modules/database-replication/content-publication";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import {
  convertCapturedSource,
  CapturedSourcePlanner,
  type CapturedSourceAccess,
} from "@tau/database-replication/captured-source";
import { nativeResourcePort, nativeCaptureTail } from "./native-resource-port";
import {
  ContentSaveSnapshot,
  normalizeContentStateRead,
  type ContentStateReadResponse,
} from "../../../../mobile/src/services/content-document-state";
import type { ContentDetailResponse } from "../../../../mobile/src/types";
import {
  prepareHistoryResources,
  type HistoryResourceCandidate,
} from "../../../../mobile/src/services/content-history-resources";

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
it.runIf(process.env.TAU_CAPTURE_CONVERSION_BUSINESS === "1")(
  "真实六篇正文的原生冷写和检查点积压转增量，分页确认保留领先投影且接收端正文与资源一致",
  async () => {
    const includeHistory = process.env.TAU_CAPTURE_HISTORY === "1";
    const retained = process.env.TAU_CAPTURE_RETAINED === "1";
    const continuous = process.env.TAU_CAPTURE_CONTINUOUS === "1";
    const runName = `${continuous ? "capture-tail" : retained ? "capture-planner" : "capture-conversion"}-${includeHistory ? "history" : "business"}`;
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string; samples: { id: number }[] };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve(`../../output/replica-business/${runName}`, randomUUID());
    mkdirSync(directory, { recursive: true });
    const source = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await source.backup(file);
    source.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const catalog = readReplicationCatalog(db),
      policies = noteValidationPolicies(catalog, includeHistory, true);
    const profile = await compileReplicationProfile(
      catalog,
      { ...policies, ...replicaMetadataPolicies },
      async bytes => hash(bytes)
    );
    const tables = [
      ...new Set([
        ...profile.tables.map(t => t.name),
        ...catalog.filter(t => policies[t.name]?.scope === "projection").map(t => t.name),
        "content_document_intents",
        "content_document_cache_receipts",
        "content_document_history_receipts",
        "content_history_versions",
        "content_history_resources",
      ]),
    ].sort();
    const configuration = {
      sourceId: "library",
      generation: "generation",
      epoch: "body-capture",
      actor: "native-body",
      profileHash: profile.hash,
      tables,
    };
    const port = nativeResourcePort(directory, join(directory, "native.log"), {
      test: "database::capture::tests::native_capture_ports",
      environment: { TAU_NATIVE_CAPTURE_DB: file },
      marker: "TAU_NATIVE_CAPTURE_REPLY:",
    });
    const portTimings = { snapshotMs: 0, inverseMs: 0, commitMs: 0 };
    const access: CapturedSourceAccess = {
      tail: input => nativeCaptureTail(port, configuration, input),
      observe: () =>
        port.request<{ stamp: string; pending: boolean }>({
          action: "observe",
          scope: { database: "library", configuration },
        }),
      async snapshot() {
        const started = performance.now();
        const value = await port.request<{ stamp: string; image: string }>({ action: "snapshot" });
        portTimings.snapshotMs += performance.now() - started;
        return { stamp: value.stamp, image: Buffer.from(value.image, "base64") };
      },
      async inverse(receipt) {
        const started = performance.now();
        const result = Buffer.from(
          await port.request<string>({
            action: "inverse",
            scope: { database: "library", configuration },
            receipt,
          }),
          "base64"
        );
        portTimings.inverseMs += performance.now() - started;
        return result;
      },
      async commit(input) {
        const started = performance.now();
        try {
          return await port.request<string | null>({
            action: "convert",
            scope: { database: "library", configuration },
            ...input,
            bytes: Buffer.from(input.bytes).toString("base64"),
          });
        } finally {
          portTimings.commitMs += performance.now() - started;
        }
      },
      check() {
        if (!db.open) throw new Error("capture fixture database closed");
      },
    };
    const physical = () =>
      tables.map(table => ({
        table,
        digest: hash(
          canonicalJson(
            db
              .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
              .safeIntegers(true)
              .all()
              .map(row =>
                Object.fromEntries(
                  Object.entries(row as Record<string, unknown>).map(([key, value]) => [
                    key,
                    typeof value === "bigint"
                      ? ["integer", String(value)]
                      : value instanceof Uint8Array
                        ? ["blob", hash(value)]
                        : value,
                  ])
                )
              )
          )
        ),
      }));
    const typedRow = (row: unknown) =>
      Object.fromEntries(
        Object.entries(row as Record<string, unknown>).map(([key, value]) => [
          key,
          value instanceof Uint8Array ? { bytes: value.length, sha256: hash(value) } : value,
        ])
      );
    const oldHistory = db
      .prepare("SELECT * FROM content_history_versions ORDER BY id")
      .all()
      .map(typedRow);
    const stores: ReplicaStore[] = [];
    let converted = 0,
      coldWrites = 0,
      rollbacks = 0,
      reopens = 0,
      waitingPrefixes = 0,
      metadataBytes = 0;
    let receiver: ReplicaStore | undefined, fullReplay: ReplicaStore | undefined;
    const timings: { converted: number; conversionMs: number; receiveMs: number }[] = [];
    const options = {
      createDriver: (image: Uint8Array) => new ReplicaDriver({}, Buffer.from(image)),
      configuration,
      policies,
      codecs: desktopReplicaCodecs,
      storeOptions: {
        projector: contentReplicaProjection,
        publicationPolicy: contentPublicationPolicy,
      },
      maxBatches: 17,
    };
    const planner = new CapturedSourcePlanner(access, options);
    const receive = async () => {
      const previous = { ...portTimings };
      const started = performance.now();
      const before = physical(),
        result = retained ? await planner.convert() : await convertCapturedSource(access, options);
      const conversionMs = performance.now() - started;
      expect(physical()).toEqual(before);
      if (result.status !== "committed") throw new Error("business capture did not commit");
      converted += result.converted;
      metadataBytes += result.metadataBytes;
      if (!receiver) {
        for (const actor of ["body-receiver", "body-full-replay"]) {
          const driver = new ReplicaDriver({}, join(directory, `${actor}.db`));
          driver.db.exec(schema);
          const store = await ReplicaStore.open(
            driver,
            { source: "library", epoch: configuration.epoch, actor },
            policies,
            result.checkpoint,
            undefined,
            desktopReplicaCodecs,
            {
              projector: contentReplicaProjection,
              eventWindow: actor === "body-full-replay" ? false : undefined,
            }
          );
          stores.push(store);
        }
        [receiver, fullReplay] = stores;
      }
      if (!receiver || !fullReplay) throw new Error("body receivers absent");
      for (const frame of [...result.frames].reverse()) {
        await receiver.receive(frame);
        await receiver.receive(frame);
        await fullReplay.receive(frame);
      }
      receiver.reconcile();
      fullReplay.reconcile();
      const timing = {
        converted: result.converted,
        conversionMs,
        receiveMs: performance.now() - started - conversionMs,
        snapshotMs: portTimings.snapshotMs - previous.snapshotMs,
        inverseMs: portTimings.inverseMs - previous.inverseMs,
        commitMs: portTimings.commitMs - previous.commitMs,
      };
      timings.push(timing);
      console.log("capture conversion timing", timing);
      if (Number(db.prepare("SELECT count(*) FROM replica_publication_pending").pluck().get()))
        waitingPrefixes++;
    };
    try {
      await port.request({ action: "configure", configuration });
      if (includeHistory) {
        const baseline = await ReplicaStore.open(
          new ReplicaDriver({}, file),
          { source: "library", epoch: configuration.epoch, actor: configuration.actor },
          policies,
          undefined,
          undefined,
          desktopReplicaCodecs
        );
        baseline.close();
      }
      for (let round = 0; round < (includeHistory ? 6 : 12); round++) {
        for (const [index, sample] of material.samples.entries()) {
          const current = ContentDocumentTable.read(db, sample.id);
          if (!current) throw new Error("actual body absent");
          const content = structuredClone(current.content);
          let edited = false;
          const edit = (nodes: ContentNode[]) => {
            for (const node of nodes) {
              if (!edited && node.type === "paragraph") {
                const leaf = node.children?.find(child => typeof child.text === "string");
                if (leaf) {
                  leaf.text =
                    round % 4 === 3
                      ? `[删除后${round}:${index}]`
                      : `[增量${round}:${index}]${leaf.text}`;
                  edited = true;
                }
              }
              if (node.children) edit(node.children);
            }
          };
          edit(content);
          if (!edited) throw new Error("actual editable paragraph absent");
          const payload = {
            contentId: sample.id,
            content,
            contracts: current.contracts,
            expectedRevision: current.revision,
            expectedDocumentId: current.documentId,
            expectedSourceId: "library",
            expectedDatabaseName: "library",
            expectedGeneration: "generation",
            count: 0,
          };
          await port.request({ action: "updateContent", payload });
          coldWrites++;
          const read = await port.request<{
            detail: ContentDetailResponse;
            state: ContentStateReadResponse | null;
          }>({ action: "readContent", id: sample.id });
          const base = await normalizeContentStateRead(read.state, {
            sourceId: "library",
            documentId: current.documentId,
          });
          if (!base) throw new Error("actual checkpoint absent");
          const snapshot = await ContentSaveSnapshot.reconcile(
              read.detail,
              { database: "library", generation: "generation", version: 0 },
              base
            ),
            prepared = await snapshot.prepare();
          await port.request({
            action: "updateContent",
            payload: {
              ...prepared,
              expectedDatabaseName: "library",
              expectedGeneration: "generation",
              count: 0,
            },
          });
          if (includeHistory) {
            const head = db
              .prepare(
                "SELECT c.create_time,d.document_id,d.revision,s.state_hash FROM contents c JOIN content_documents d ON d.content_id=c.id JOIN content_document_states s ON s.content_id=c.id WHERE c.id=?"
              )
              .get(sample.id) as {
              create_time: number;
              document_id: string;
              revision: string;
              state_hash: string;
            };
            const scope = {
              expectedDatabaseName: "library",
              expectedGeneration: "generation",
              contentId: sample.id,
              expectedCreatedAt: head.create_time,
              expectedSourceId: "library",
              expectedDocumentId: head.document_id,
            };
            const archived = await port.request<{ prepared: boolean }>({
              action: "prepareHistory",
              payload: {
                ...scope,
                expectedRevision: head.revision,
                expectedStateHash: head.state_hash,
              },
            });
            expect(archived.prepared).toBe(true);
            const ready = await prepareHistoryResources(
              {
                read: () =>
                  port.request<HistoryResourceCandidate>({ action: "readHistoryResources", scope }),
                async commit(value) {
                  await port.request({
                    action: "commitHistoryResources",
                    request: { ...value, scope },
                  });
                },
                check: access.check,
              },
              16
            );
            expect(ready).toBe(true);
          }
          if (continuous) {
            if (round % 3 === 2 && index === 0) {
              await port.request({ action: "failConversion" });
              const before = physical();
              await expect(planner.convert()).rejects.toThrow("native conversion fault");
              expect(physical()).toEqual(before);
              rollbacks++;
              await port.request({ action: "resumeConversion" });
            }
            while (Number(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()))
              await receive();
            if (round % 3 === 2 && index === material.samples.length - 1) {
              await port.request({ action: "reopen" });
              reopens++;
            }
          }
        }
        if (!continuous && round % 3 === 2) {
          await port.request({ action: "failConversion" });
          const pending = db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get(),
            before = physical();
          await expect(convertCapturedSource(access, options)).rejects.toThrow(
            "native conversion fault"
          );
          rollbacks++;
          expect(physical()).toEqual(before);
          expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(
            pending
          );
          await port.request({ action: "resumeConversion" });
          while (Number(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()))
            await receive();
          await port.request({ action: "reopen" });
          reopens++;
        }
      }
      if (!receiver || !fullReplay) throw new Error("actual receiver absent");
      if (retained) {
        const snapshots = planner.diagnostics.snapshots;
        expect((await planner.convert()).status).toBe("idle");
        expect((await planner.convert()).status).toBe("idle");
        expect(planner.diagnostics.snapshots).toBe(snapshots);
        if (continuous) expect(planner.diagnostics.tails).toBeGreaterThan(0);
        else expect(planner.diagnostics.reuses).toBeGreaterThan(0);
        expect(snapshots).toBeLessThan(timings.length);
        if (continuous) expect(planner.diagnostics.tailBatches).toBeGreaterThan(0);
      }
      expect(db.prepare("SELECT count(*) FROM replica_publication_pending").pluck().get()).toBe(0);
      expect(db.prepare("SELECT count(*) FROM content_document_intents").pluck().get()).toBe(0);
      const projections = (connection: Database.Database) =>
        connection
          .prepare(
            "SELECT d.document_id,c.content,s.state FROM content_documents d JOIN contents c ON c.id=d.content_id JOIN content_document_states s ON s.content_id=c.id ORDER BY d.document_id"
          )
          .all()
          .map(row => {
            const value = row as { document_id: string; content: string; state: Buffer },
              document = new Y.Doc({ gc: false });
            try {
              Y.applyUpdate(document, value.state);
              return {
                document: value.document_id,
                content: JSON.parse(value.content),
                state: readNodeDocument(document),
              };
            } finally {
              document.destroy();
            }
          });
      for (const store of stores) {
        expect(canonicalJson(projections(store.driver.db))).toBe(canonicalJson(projections(db)));
        expect(store.driver.db.prepare("SELECT * FROM resource_blobs ORDER BY id").all()).toEqual(
          db.prepare("SELECT * FROM resource_blobs ORDER BY id").all()
        );
        if (includeHistory) {
          const history = (connection: Database.Database) =>
            connection
              .prepare(
                "SELECT id,document_id,version_key,previous_id,target_id,checkpoint,metadata,state,retired FROM content_history_versions ORDER BY id"
              )
              .safeIntegers(false)
              .all()
              .map(typedRow);
          expect(history(store.driver.db)).toEqual(history(db));
          expect(
            store.driver.db
              .prepare("SELECT * FROM content_history_resources ORDER BY version_id")
              .all()
          ).toEqual(
            db.prepare("SELECT * FROM content_history_resources ORDER BY version_id").all()
          );
        }
      }
      for (const row of oldHistory) {
        if (typeof row.id !== "string") throw new Error("original history identity absent");
        expect(
          typedRow(db.prepare("SELECT * FROM content_history_versions WHERE id=?").get(row.id))
        ).toEqual(row);
      }
      for (const connection of [db, ...stores.map(s => s.driver.db)]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const report = {
        directory,
        sourceFile,
        sourceHash,
        documents: material.samples.length,
        coldWrites,
        converted,
        rollbacks,
        reopens,
        waitingPrefixes,
        metadataBytes,
        timings,
        includeHistory,
        retained,
        continuous,
        plannerDiagnostics: planner.diagnostics,
        historyVersions: Number(
          db.prepare("SELECT count(*) FROM content_history_versions").pluck().get()
        ),
        events: Number(db.prepare("SELECT count(*) FROM replica_events").pluck().get()),
        sourceHistoryVersionsKept: oldHistory.length,
        originalProjectionUnchangedByConfirmation: true,
        originalDatabaseUnchanged: true,
        finalBodyAndResourcesEqual: true,
        automaticMobileHostPending: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve(`../../output/replica-business/${runName}-latest.json`),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await planner.close();
      await port.close();
      for (const store of stores.reverse()) if (store.driver.db.open) store.close();
      db.close();
    }
  },
  1200000
);
