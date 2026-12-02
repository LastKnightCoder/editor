// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import * as Y from "yjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  buildDocumentHistoryUpdate,
  readNodeDocument,
  readDocumentIdentity,
} from "@tau/collaboration";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import { commitLocalHistoryUpdate } from "../../../../mobile/src/services/commit-local-history";
import { verifyHistoryVersionResources } from "../../../../mobile/src/features/collaboration/core/history-resources";
import type { LocalHistoryResourceVersion } from "../../../../mobile/src/services/content-history-resources";
import { nativeResourcePort } from "./native-resource-port";
import { ensureMainSchema } from "../../main/modules/main-schema";
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

it.runIf(process.env.TAU_MOBILE_HISTORY_PREVIEW_PRESSURE === "1")(
  "真实移动历史恢复在原生依据竞态、缓存回滚、丢确认和重开后沿原基线逐版保全",
  async () => {
    const original = JSON.parse(
        readFileSync(
          resolve("../../output/replica-business/mobile-history-preparation-latest.json"),
          "utf8"
        )
      ) as { path: string },
      directory = resolve("../../output/replica-business/mobile-history-preview", randomUUID());
    mkdirSync(directory, { recursive: true });
    const sourceFile = join(original.path, "library.db"),
      sourceHash = hash(readFileSync(sourceFile)),
      dbFile = join(directory, "library.db"),
      cacheFile = join(directory, "cache.db");
    const source = new Database(sourceFile, { readonly: true, fileMustExist: true });
    await source.backup(dbFile);
    source.close();
    const cacheSource = new Database(join(original.path, "cache.db"), {
      readonly: true,
      fileMustExist: true,
    });
    await cacheSource.backup(cacheFile);
    cacheSource.close();
    const db = new Database(dbFile),
      cache = new Database(cacheFile);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const before = db.prepare("SELECT * FROM content_history_versions ORDER BY id").all() as {
        id: string;
        document_id: string;
        sequence: number;
        state: Buffer;
        metadata: string;
      }[],
      archive = new LibraryHistory(db),
      documents = db
        .prepare(
          "SELECT c.id,c.create_time,d.document_id FROM contents c JOIN content_documents d ON d.content_id=c.id ORDER BY c.id"
        )
        .all() as { id: number; create_time: number; document_id: string }[],
      library = db.prepare("SELECT source_id FROM library_identity").pluck().get() as string,
      port = nativeResourcePort(directory, join(directory, "native.log"), {
        test: "history_resources::tests::real_history_resource_native_ports",
        environment: { TAU_MOBILE_HISTORY_RESOURCE_DB: dbFile },
        marker: "TAU_HISTORY_RESOURCE_REPLY:",
      });
    let restores = 0,
      rollbacks = 0,
      races = 0,
      acks = 0,
      reopens = 0;
    try {
      for (const [index, document] of documents.entries()) {
        const latest = before
          .filter(v => v.document_id === document.document_id)
          .sort((a, b) => a.sequence - b.sequence)
          .at(-1);
        if (!latest) throw new Error("historical source missing");
        const doc = archive.replay(document.document_id, latest.sequence),
          identity = readDocumentIdentity(doc);
        const scope = {
            expectedDatabaseName: "library",
            expectedGeneration: "mobile-pressure-generation",
            contentId: document.id,
            expectedCreatedAt: document.create_time,
            expectedSourceId: library,
            expectedDocumentId: document.document_id,
          },
          cacheId = `local:${library}:${document.document_id}:mobile-pressure-generation`;
        try {
          for (let round = 0; round < 12; round++) {
            const sequence = (round * 7 + index) % 36,
              version = await port.request<LocalHistoryResourceVersion>({
                action: "version",
                scope,
                sequence,
              }),
              proof = await verifyHistoryVersionResources(version, () => undefined),
              current = Y.encodeStateAsUpdate(doc),
              action = {
                operationId: `restore-${index}-${round}`,
                kind: "restore" as const,
                sequence,
                versionKey: version.versionKey,
                expectedRevision: hash(current),
              },
              update = await buildDocumentHistoryUpdate(
                archive,
                document.document_id,
                doc,
                action,
                hash(current),
                "local",
                true,
                { allowLocalResources: true }
              ),
              metadata = JSON.parse(
                String(
                  cache.prepare("SELECT metadata FROM sessions WHERE id=?").pluck().get(cacheId)
                )
              );
            const payload = (state: string, checkpoint?: string) => ({
              documentId: cacheId,
              metadata,
              resources: [],
              references: [],
              state,
              history: {
                ...action,
                targetVersion: version.versionKey,
                targetOperationId: version.entry.operationId,
                resourceProofs: [proof],
                checkpoint,
                strictGroup: true,
              },
            });
            if (round % 4 === 0) {
              await port.request({ action: "failCache" });
              await expect(
                commitLocalHistoryUpdate(doc, update, {
                  check: () => undefined,
                  origin: "history",
                  write: (state, checkpoint) =>
                    port.request({ action: "historyWrite", payload: payload(state, checkpoint) }),
                })
              ).rejects.toThrow("native historical write fault");
              await port.request({ action: "resumeCache" });
              expect(hash(Y.encodeStateAsUpdate(doc))).toBe(hash(current));
              rollbacks++;
            }
            if (round % 6 === 1) {
              const first = proof.chain[0];
              if (!first) throw new Error("proof chain missing");
              const raw = db
                .prepare("SELECT metadata FROM content_history_versions WHERE id=?")
                .pluck()
                .get(first.id) as string;
              db.prepare("UPDATE content_history_versions SET metadata=? WHERE id=?").run(
                raw + " ",
                first.id
              );
              await expect(
                commitLocalHistoryUpdate(doc, update, {
                  check: () => undefined,
                  origin: "history",
                  write: (state, checkpoint) =>
                    port.request({ action: "historyWrite", payload: payload(state, checkpoint) }),
                })
              ).rejects.toThrow("依据已变化");
              db.prepare("UPDATE content_history_versions SET metadata=? WHERE id=?").run(
                raw,
                first.id
              );
              expect(hash(Y.encodeStateAsUpdate(doc))).toBe(hash(current));
              races++;
            }
            let lost = round % 5 === 2;
            const write = async (state: string, checkpoint?: string) => {
              const reply = await port.request({
                action: "historyWrite",
                payload: payload(state, checkpoint),
              });
              if (lost) {
                lost = false;
                acks++;
                db.prepare(
                  "INSERT OR IGNORE INTO content_history_retirements(version_id,document_id,version_key)VALUES(?,?,?)"
                ).run(
                  JSON.stringify([document.document_id, version.versionKey]),
                  document.document_id,
                  version.versionKey
                );
                await port.request({ action: "reopen" });
                reopens++;
                await expect(
                  port.request({ action: "version", scope, sequence })
                ).rejects.toThrow();
                const attempted = payload(state, checkpoint);
                await expect(
                  port.request({
                    action: "historyWrite",
                    payload: {
                      ...attempted,
                      history: {
                        ...attempted.history,
                        operationId: action.operationId + "-retired",
                      },
                    },
                  })
                ).rejects.toThrow("已退役");
                throw new Error("receipt lost");
              }
              return reply;
            };
            if (lost) {
              await expect(
                commitLocalHistoryUpdate(doc, update, {
                  check: () => undefined,
                  origin: "history",
                  write,
                })
              ).rejects.toThrow("receipt lost");
              expect(hash(Y.encodeStateAsUpdate(doc))).toBe(hash(current));
            }
            await commitLocalHistoryUpdate(doc, update, {
              check: () => undefined,
              origin: "history",
              write,
            });
            restores++;
            expect(readDocumentIdentity(doc)).toEqual(identity);
            const expected = archive.replay(document.document_id, sequence);
            try {
              expect(readNodeDocument(doc)).toEqual(readNodeDocument(expected));
            } finally {
              expected.destroy();
            }
            if (round % 4 === 3) {
              await port.request({ action: "reopen" });
              reopens++;
            }
          }
          const final = Y.encodeStateAsUpdate(doc);
          writeFileSync(join(directory, `live-${index}.bin`), final);
          const base = cache
              .prepare("SELECT state FROM sessions WHERE id=?")
              .pluck()
              .get(cacheId) as Buffer,
            recovered = new Y.Doc({ gc: false });
          try {
            Y.applyUpdate(recovered, base);
            for (const row of cache
              .prepare("SELECT state FROM updates WHERE document_id=? ORDER BY id")
              .all(cacheId) as { state: Buffer }[])
              Y.applyUpdate(recovered, row.state);
            writeFileSync(
              join(directory, `recovered-${index}.bin`),
              Y.encodeStateAsUpdate(recovered)
            );
            expect(hash(Y.encodeStateAsUpdate(recovered))).toBe(hash(final));
          } finally {
            recovered.destroy();
          }
          await port.request({ action: "capture", document: document.document_id });
        } finally {
          doc.destroy();
        }
      }
      for (const version of before) {
        const found = db
          .prepare("SELECT state,metadata FROM content_history_versions WHERE id=?")
          .get(version.id) as { state: Buffer; metadata: string };
        expect(hash(found.state)).toBe(hash(version.state));
        expect(found.metadata).toBe(version.metadata);
      }
      const actions = cache
        .prepare(
          "SELECT operation_id,state FROM local_content_history WHERE json_extract(metadata,'$.kind')='restore'"
        )
        .all() as { operation_id: string; state: Buffer }[];
      expect(actions.length).toBe(restores);
      expect(new Set(actions.map(a => a.operation_id)).size).toBe(restores);
      for (const conn of [db, cache]) {
        expect(conn.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(conn.pragma("foreign_key_check")).toEqual([]);
      }
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const report = {
        directory,
        sourceFile,
        sourceHash,
        documents: documents.length,
        originalVersions: before.length,
        restores,
        rollbacks,
        races,
        acks,
        reopens,
        sourceUnchanged: true,
        sameBaseline: true,
        cacheReplayEqual: true,
        originalHistoricalBytesKept: true,
        nativeGuardedCacheCommits: true,
        actualMobileWebViewPending: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/mobile-history-preview-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await port.close();
      db.close();
      cache.close();
    }
  },
  240000
);
