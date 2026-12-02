// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { canonicalJson } from "@tau/db-schema/replication";
import { auditMainReplicationCatalog } from "@tau/db-schema/main-replication";
import { readReplicationCatalog } from "@tau/database-replication/catalog";
import type { ContentNode } from "@tau/collaboration";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { nativeResourcePort } from "./native-resource-port";
import {
  ContentSaveSnapshot,
  normalizeContentStateRead,
  type ContentStateReadResponse,
} from "../../../../mobile/src/services/content-document-state";
import type { ContentDetailResponse } from "../../../../mobile/src/types";
const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

it.runIf(process.env.TAU_NATIVE_CAPTURE_PRESSURE === "1")(
  "真实Rust正文事务在捕获分片失败、进程退出和重开后与原增量逐笔重放一致",
  async () => {
    const sourceInfo = JSON.parse(
        readFileSync(
          resolve("../../output/replica-business/mobile-resource-input-latest.json"),
          "utf8"
        )
      ) as { directory: string; samples: { id: number }[] },
      sourceFile = join(sourceInfo.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile)),
      source = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      directory = resolve("../../output/replica-business/native-capture", randomUUID());
    mkdirSync(directory, { recursive: true });
    const file = join(directory, "main.db");
    await source.backup(file);
    source.close();
    const db = new Database(file);
    ensureMainSchema(db);
    const readiness = auditMainReplicationCatalog(readReplicationCatalog(db));
    writeFileSync(
      resolve("../../output/replica-business/main-policy-readiness.json"),
      JSON.stringify(
        {
          total: readiness.total,
          classified: readiness.classified,
          unclassified: readiness.issues.filter(i => i.code === "unclassified").length,
          pending: readiness.issues.filter(i => i.code === "pending").length,
          missing: readiness.issues.filter(i => i.code === "missing-table").length,
          issues: readiness.issues,
        },
        null,
        2
      )
    );
    db.pragma("foreign_keys=ON");
    const tables = [
        "content_document_blocks",
        "content_document_node_blocks",
        "content_document_block_counts",
        "content_contract_definitions",
        "content_document_states",
        "content_documents",
        "content_entity_relations",
        "content_history_resources",
        "content_history_versions",
        "contents",
      ].sort(),
      configuration = {
        sourceId: "library",
        generation: "generation",
        epoch: "epoch",
        actor: "native-capture",
        profileHash: "a".repeat(64),
        tables,
      };
    const audit = (database: Database.Database) =>
        tables.map(table => ({
          table,
          rows: database
            .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
            .safeIntegers(true)
            .all()
            .map(row => {
              const digest = createHash("sha256");
              for (const [key, value] of Object.entries(
                row as Record<string, null | string | number | bigint | Buffer>
              )) {
                const field =
                  value instanceof Uint8Array
                    ? [key, "blob", value.length, hash(value)]
                    : [key, typeof value, typeof value === "bigint" ? value.toString() : value];
                digest.update(JSON.stringify(field));
              }
              return digest.digest("hex");
            })
            .sort(),
        })),
      beforeFacts = canonicalJson(audit(db));
    const open = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = open(),
      crashed = false,
      accepted = 0,
      rollbacks = 0,
      reopens = 0,
      crashes = 0,
      duplicates = 0,
      expectedBatches = 0;
    let replay: Database.Database | undefined;
    try {
      await port.request({ action: "configure", configuration });
      expect(canonicalJson(audit(db))).toBe(beforeFacts);
      await db.backup(join(directory, "replay.db"));
      replay = new Database(join(directory, "replay.db"));
      replay.pragma("foreign_keys=ON");
      const driver = new ReplicaDriver({}, replay);
      let after = 0;
      const batches: { id: number; hash: string; bytes: number; parts: number }[] = [];
      const advance = () => {
        const rows = db
          .prepare(
            "SELECT id,byte_length,part_count,payload_hash FROM replica_capture_batches WHERE id>? ORDER BY id"
          )
          .all(after) as {
          id: number;
          byte_length: number;
          part_count: number;
          payload_hash: string;
        }[];
        for (const row of rows) {
          const parts = db
            .prepare(
              "SELECT part,bytes,sha256 FROM replica_capture_parts WHERE batch_id=? ORDER BY part"
            )
            .all(row.id) as { part: number; bytes: Buffer; sha256: string }[];
          expect(parts.map(p => p.part)).toEqual(parts.map((_, i) => i));
          for (const part of parts) {
            expect(part.bytes.length).toBeLessThanOrEqual(512 * 1024);
            expect(hash(part.bytes)).toBe(part.sha256);
          }
          const bytes = Buffer.concat(parts.map(p => p.bytes));
          expect(bytes.length).toBe(row.byte_length);
          expect(parts.length).toBe(row.part_count);
          expect(hash(bytes)).toBe(row.payload_hash);
          replay?.transaction(() => driver.applyVerified(bytes, tables))();
          after = row.id;
          batches.push({
            id: row.id,
            hash: row.payload_hash,
            bytes: bytes.length,
            parts: parts.length,
          });
        }
        expect(canonicalJson(audit(replay as Database.Database))).toBe(canonicalJson(audit(db)));
      };
      for (let round = 0; round < 24; round++)
        for (const [index, sample] of sourceInfo.samples.entries()) {
          const stored = ContentDocumentTable.read(db, sample.id);
          if (!stored) throw new Error("actual body projection absent");
          const nodes = structuredClone(stored.content);
          let updated = false;
          const edit = (values: ContentNode[]) => {
            for (const node of values) {
              if (
                !updated &&
                node.type === "paragraph" &&
                node.children?.some(c => typeof c.text === "string")
              ) {
                const leaf = node.children.find(c => typeof c.text === "string");
                if (leaf) {
                  leaf.text = `[捕获${index}:${round}]${leaf.text}`;
                  updated = true;
                  return;
                }
              }
              if (node.children) edit(node.children);
            }
          };
          edit(nodes);
          if (!updated) throw new Error("actual editable paragraph absent");
          const payload = {
            contentId: sample.id,
            content: nodes,
            contracts: stored.contracts,
            expectedRevision: stored.revision,
            expectedDocumentId: stored.documentId,
            expectedSourceId: "library",
            expectedDatabaseName: "library",
            expectedGeneration: "generation",
            count: 0,
          };
          if (round % 6 === 0) {
            await port.request({ action: "fail" });
            const facts = canonicalJson(audit(db)),
              count = db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get();
            await expect(port.request({ action: "updateContent", payload })).rejects.toThrow(
              "native capture fault"
            );
            await port.request({ action: "resume" });
            expect(canonicalJson(audit(db))).toBe(facts);
            expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(
              count
            );
            rollbacks++;
          }
          if ((round === 3 || round === 11) && index === 0) {
            const pre = canonicalJson(audit(db)),
              count = db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get();
            if (round === 3) await port.request({ action: "armCrash" });
            await expect(
              port.request({ action: "updateContent", payload, crashAfter: round === 11 })
            ).rejects.toThrow();
            crashed = true;
            await port.close().catch(() => undefined);
            crashes++;
            port = open();
            crashed = false;
            if (round === 3) {
              expect(canonicalJson(audit(db))).toBe(pre);
              expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(
                count
              );
            } else {
              expectedBatches++;
              accepted++;
              advance();
            }
          }
          const prior = Number(
            db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()
          );
          await port.request({ action: "updateContent", payload });
          if (!(round === 11 && index === 0)) {
            expectedBatches++;
            accepted++;
          } else duplicates++;
          expect(
            Number(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get())
          ).toBe(prior + (round === 11 && index === 0 ? 0 : 1));
          advance();
          const current = await port.request<{
              detail: ContentDetailResponse;
              state: ContentStateReadResponse | null;
            }>({ action: "readContent", id: sample.id }),
            base = await normalizeContentStateRead(current.state, {
              sourceId: "library",
              documentId: stored.documentId,
            });
          if (!base) throw new Error("main checkpoint absent");
          const snapshot = await ContentSaveSnapshot.reconcile(
              current.detail,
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
          expectedBatches++;
          advance();
          if (round % 6 === 5 && index === sourceInfo.samples.length - 1) {
            await port.request({ action: "reopen" });
            reopens++;
          }
        }
      expect(batches.length).toBe(expectedBatches);
      expect(accepted).toBe(144);
      expect(db.prepare("SELECT count(*) FROM content_document_intents").pluck().get()).toBe(0);
      expect(canonicalJson(audit(replay))).toBe(canonicalJson(audit(db)));
      for (const conn of [db, replay]) {
        expect(conn.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(conn.pragma("foreign_key_check")).toEqual([]);
      }
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const report = {
        directory,
        sourceFile,
        sourceHash,
        configuration,
        documents: sourceInfo.samples.length,
        rounds: 24,
        acceptedColdWrites: accepted,
        batches: batches.length,
        rollbacks,
        reopens,
        crashes,
        duplicates,
        capturedBytes: batches.reduce((n, b) => n + b.bytes, 0),
        capturedParts: batches.reduce((n, b) => n + b.parts, 0),
        perBatchReplayEqual: true,
        sourceUnchanged: true,
        pendingIntents: 0,
        noWebViewCapture: true,
        commonEngineConversionPending: true,
        allWriteConnectionsPending: true,
        automaticMobileNetworkPending: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/native-capture-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      if (!crashed) await port.close();
      replay?.close();
      db.close();
    }
  },
  240000
);
