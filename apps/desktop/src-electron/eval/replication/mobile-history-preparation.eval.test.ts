// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import * as Y from "yjs";
import { join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  NodeTree,
  createInitialNodeDocument,
  readNodeDocument,
  readDocumentIdentity,
  type ContentNode,
} from "@tau/collaboration";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import { ContentDocumentStateTable } from "../../main/modules/tables/content-document-state";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
it.runIf(process.env.TAU_MOBILE_HISTORY_PRESSURE === "1")(
  "真实正文的移动原生历史在无WebView分页、迟到输入、事务故障和重开后逐版回放并保留资源依赖",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/resource-input-business-latest.json"),
        "utf8"
      )
    ) as { path: string };
    const originalFile = join(material.path, "left/main.db"),
      originalHash = hash(readFileSync(originalFile)),
      source = new Database(originalFile, { readonly: true, fileMustExist: true });
    const path = resolve("../../output/replica-business/mobile-history-preparation", randomUUID());
    mkdirSync(path, { recursive: true });
    const db = new Database(join(path, "library.db"));
    db.exec(schema);
    db.pragma("foreign_keys=ON");
    const library = source.prepare("SELECT * FROM library_identity").get() as {
      id: number;
      source_id: string;
      baseline_id: string;
      create_time: number;
    };
    db.prepare(
      "INSERT INTO library_identity(id,source_id,baseline_id,create_time)VALUES(?,?,?,?)"
    ).run(1, library.source_id, library.baseline_id, library.create_time);
    db.prepare(
      "INSERT INTO schema_meta(key,value,updated_at)VALUES('local_generation','mobile-pressure-generation',1)"
    ).run();
    for (const row of source.prepare("SELECT * FROM resource_blobs").all() as {
      id: string;
      manifest: string;
    }[])
      db.prepare("INSERT INTO resource_blobs VALUES(?,?)").run(row.id, row.manifest);
    const docs: {
      contentId: number;
      createdAt: number;
      document: string;
      baseline: string;
      states: {
        state: string;
        delta: string;
        revision: string;
        content: ContentNode[];
        hash: string;
      }[];
    }[] = [];
    const rounds = 36;
    try {
      const sourceContents = source
        .prepare("SELECT content_id FROM content_document_states ORDER BY content_id")
        .pluck()
        .all() as number[];
      expect(sourceContents.length).toBeGreaterThan(0);
      for (let index = 0; index < 6; index++) {
        const originalId = sourceContents[index % sourceContents.length];
        if (originalId === undefined) throw new Error("real body missing");
        const stored = ContentDocumentTable.read(source, originalId);
        if (!stored) throw new Error("real source projection missing");
        const document = randomUUID(),
          contentId = index + 100,
          createdAt = index + 1;
        db.prepare(
          "INSERT INTO contents(id,create_time,update_time,content,count,ref_count)VALUES(?,?,?,'[]',0,1)"
        ).run(contentId, createdAt, createdAt);
        const projection = ContentDocumentTable.commit(
          db,
          contentId,
          { documentId: document, content: stored.content, contracts: stored.contracts },
          { installDocument: true, count: 0 }
        );
        const doc = await createInitialNodeDocument(
          { sourceId: library.source_id, documentId: document, revision: projection.revision },
          {
            title: "真实移动历史正文",
            bannerBg: "",
            bannerPosition: "center",
            content: stored.content,
          },
          stored.contracts,
          { allowLocalResources: true }
        );
        const tree = new NodeTree(doc);
        try {
          const states: (typeof docs)[number]["states"] = [],
            record = (vector?: Uint8Array) => {
              const state = Y.encodeStateAsUpdate(doc),
                value = readNodeDocument(doc);
              return {
                state: Buffer.from(state).toString("base64"),
                delta: Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64"),
                revision: hash(JSON.stringify(value.content)),
                content: value.content,
                hash: hash(state),
              };
            };
          states.push(record());
          db.transaction(() =>
            ContentDocumentStateTable.commit(
              db,
              contentId,
              projection.revision,
              ContentDocumentStateTable.capture(doc)
            )
          )();
          const first = states[0];
          if (!first) throw new Error("baseline missing");
          first.revision = projection.revision;
          let textId = "";
          const find = (nodes: ContentNode[]) => {
            for (const node of nodes) {
              if (
                !textId &&
                node.type === "paragraph" &&
                typeof node.collabId === "string" &&
                node.children?.some(
                  child => typeof child.text === "string" && child.text.length > 2
                )
              )
                textId = node.collabId;
              if (node.children) find(node.children);
            }
          };
          find(stored.content);
          if (!textId) throw new Error("real editable paragraph missing");
          for (let round = 1; round <= rounds; round++) {
            const vector = Y.encodeStateVector(doc);
            if (round % 7 === 0) tree.deleteText(textId, 0, 1, "mobile-user");
            else tree.insertText(textId, 0, `[移动${index}:${round}]`, "mobile-user");
            states.push(record(vector));
          }
          docs.push({
            contentId,
            createdAt,
            document,
            baseline: readDocumentIdentity(doc).baselineId,
            states,
          });
        } finally {
          tree.dispose();
          doc.destroy();
        }
      }
    } finally {
      source.close();
      db.close();
    }
    writeFileSync(
      join(path, "fixture.json"),
      JSON.stringify({ source: library.source_id, rounds, documents: docs })
    );
    const run = spawnSync(
      process.execPath,
      [resolve("../../output/run-mobile-history-native.mjs"), path],
      {
        cwd: resolve("../.."),
        encoding: "utf8",
        windowsHide: true,
        timeout: 300000,
        maxBuffer: 4 * 1024 * 1024,
      }
    );
    writeFileSync(join(path, "native.log"), (run.stdout ?? "") + (run.stderr ?? ""));
    expect(run.status).toBe(0);
    const installed = new Database(join(path, "library.db"), { fileMustExist: true });
    try {
      const archive = new LibraryHistory(installed),
        sets = new HistoryResourceSets(installed);
      for (const sample of docs) {
        const versions = installed
          .prepare(
            "SELECT id,sequence,metadata,state FROM content_history_versions WHERE document_id=? ORDER BY sequence"
          )
          .all(sample.document) as {
          id: string;
          sequence: number;
          metadata: string;
          state: Buffer;
        }[];
        expect(versions.length).toBe(rounds + 1);
        for (const [index, version] of versions.entries()) {
          const expected = sample.states[index];
          if (!expected) throw new Error("expected mobile version missing");
          const replayed = archive.replay(sample.document, version.sequence);
          try {
            expect(hash(Y.encodeStateAsUpdate(replayed))).toBe(expected.hash);
            expect(readNodeDocument(replayed).content).toEqual(expected.content);
          } finally {
            replayed.destroy();
          }
          const inventory = sets.prepareVersion(version.id);
          expect(sets.verify(version.id)).toEqual(inventory);
          expect(inventory.stateHash).toBe(expected.hash);
          expect(inventory.unresolved).toEqual([]);
        }
      }
      expect(installed.pragma("integrity_check", { simple: true })).toBe("ok");
      expect(installed.pragma("foreign_key_check")).toEqual([]);
    } finally {
      installed.close();
    }
    expect(hash(readFileSync(originalFile))).toBe(originalHash);
    const native = JSON.parse(readFileSync(join(path, "native-summary.json"), "utf8")),
      report = {
        path,
        originalFile,
        originalHash,
        sourceUnchanged: true,
        realBodySamples: true,
        independentDesktopReplay: true,
        inventoryPreparedByDesktopVerifier: true,
        mobileResourceInventoryPending: true,
        ...native,
      };
    writeFileSync(join(path, "summary.json"), JSON.stringify(report, null, 2));
    writeFileSync(
      resolve("../../output/replica-business/mobile-history-preparation-latest.json"),
      JSON.stringify(report, null, 2)
    );
  },
  600000
);
