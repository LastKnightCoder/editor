// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import * as Y from "yjs";
import { resolve, join } from "node:path";
import { mkdirSync, writeFileSync, createReadStream, existsSync, readdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { WhiteboardModel } from "@tau/collaboration";
import {
  WhiteboardJournal,
  journalKey,
  stateHash,
} from "../../main/modules/whiteboard-documents/journal";
import { WhiteboardDocumentSessions } from "../../main/modules/whiteboard-documents/sessions";
import { WhiteboardDocumentRepository } from "../../main/modules/whiteboard-documents/repository";
import { ensureMainSchema } from "../../main/modules/main-schema";

vi.mock("../../main/modules/whiteboard-documents/append-worker", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../main/modules/whiteboard-documents/append-worker")>();
  return {
    WhiteboardAppendWorker: class extends actual.WhiteboardAppendWorker {
      constructor() {
        super(resolve("dist-electron/main/whiteboard-append-worker.js"));
      }
    },
  };
});
const dispose: (() => void)[] = [];
afterEach(() => {
  for (const close of dispose.splice(0).reverse()) close();
});
it.runIf(Boolean(process.env.TAU_REPLICA_BUSINESS_SOURCE))(
  "真实旧库白板原位接收、Worker 校验和持久日志重开保留全部页面及来源",
  async () => {
    const filename = process.env.TAU_REPLICA_BUSINESS_SOURCE;
    if (!filename) throw new Error("缺少只读资料来源");
    const digest = async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(filename)) hash.update(chunk);
      return hash.digest("hex");
    };
    const beforeHash = await digest(),
      source = new Database(filename, { readonly: true, fileMustExist: true }),
      path = resolve("../../output/replica-business/whiteboard-session-business", randomUUID());
    mkdirSync(path, { recursive: true });
    try {
      await source.backup(join(path, "main.db"));
    } finally {
      source.close();
    }
    const db = new Database(join(path, "main.db"));
    dispose.push(() => db.close());
    ensureMainSchema(db);
    const before = db
        .prepare("SELECT id,create_time,page_key FROM white_board_contents ORDER BY id")
        .all(),
      repo = new WhiteboardDocumentRepository(db, "library");
    const records = db
      .prepare(
        "SELECT d.document_id,p.content_id FROM whiteboard_documents d JOIN whiteboard_document_pages p USING(document_id) GROUP BY d.document_id ORDER BY d.document_id"
      )
      .all() as { document_id: string; content_id: number }[];
    expect(records.length).toBeGreaterThan(0);
    const journalFile = join(path, "journal.db"),
      journal = new WhiteboardJournal(journalFile);
    dispose.push(() => {
      if (journal.db.open) journal.close();
    });
    const models = new Map<string, WhiteboardModel>(),
      events: string[] = [],
      sessions = new WhiteboardDocumentSessions(
        journal,
        () => db,
        (_owner, event) => {
          events.push(event.documentId);
          const view = models.get(event.documentId);
          if (view && event.update) Y.applyUpdate(view.doc, event.update, "replica-received");
        },
        () => {
          throw new Error("仅改标题不应改变实体持有");
        },
        undefined,
        undefined,
        undefined,
        undefined,
        () => true
      );
    dispose.push(() => sessions.dispose());
    let workerDocuments = 0,
      sharedDocuments = 0;
    for (const row of records) {
      const opened = await sessions.open("library", row.content_id, 7, `view-${row.document_id}`),
        doc = new Y.Doc({ gc: false }),
        model = new WhiteboardModel(doc);
      Y.applyUpdate(doc, opened.state);
      models.set(row.document_id, model);
      dispose.push(() => {
        model.dispose();
        doc.destroy();
      });
      if (doc.share.has("meta")) {
        sharedDocuments++;
        continue;
      }
      const original = repo.read(row.document_id);
      if (!original) throw new Error("白板来源不存在");
      if (original.state.length >= 128 * 1024) workerDocuments++;
      const remoteDoc = new Y.Doc({ gc: false }),
        remote = new WhiteboardModel(remoteDoc);
      try {
        Y.applyUpdate(remoteDoc, original.state);
        remote.submit(
          [{ type: "edit_title", edit: { offset: 0, remove: 0, text: "远端隔离验证" } }],
          "remote"
        );
        repo.project(
          {
            ...original,
            revision: original.revision + 1,
            hash: stateHash(Y.encodeStateAsUpdate(remoteDoc)),
            projectedRevision: original.revision,
            projectedHash: original.hash,
          },
          remote
        );
        const time = db
            .prepare("SELECT update_time FROM whiteboard_documents WHERE document_id=?")
            .pluck()
            .get(row.document_id),
          lease = opened.leaseId;
        const result = await sessions.refreshReplica("library");
        expect(result.find(result => result.documentId === row.document_id)?.status).toBe("merged");
        expect(model.read()).toEqual(remote.read());
        expect(sessions.snapshot(lease, 7).leaseId).toBe(lease);
        expect(sessions.snapshot(lease, 7).pageId).toBe(opened.pageId);
        expect(
          db
            .prepare("SELECT update_time FROM whiteboard_documents WHERE document_id=?")
            .pluck()
            .get(row.document_id)
        ).toBe(time);
        const durable = journal.load(journalKey(opened.identity));
        if (!durable) throw new Error("真实日志缺失");
        expect(durable.revision).toBe(durable.projectedRevision);
        expect(durable.hash).toBe(durable.projectedHash);
      } finally {
        remote.dispose();
        remoteDoc.destroy();
      }
    }
    expect(workerDocuments).toBeGreaterThan(0);
    expect(events.length).toBe(records.length - sharedDocuments);
    expect(
      db.prepare("SELECT id,create_time,page_key FROM white_board_contents ORDER BY id").all()
    ).toEqual(before);
    sessions.dispose();
    journal.close();
    const reopenedJournal = new WhiteboardJournal(journalFile),
      reopenedSessions = new WhiteboardDocumentSessions(
        reopenedJournal,
        () => db,
        undefined,
        () => {
          throw new Error("重开不能改变持有");
        },
        undefined,
        undefined,
        undefined,
        undefined,
        () => true
      );
    dispose.push(() => reopenedJournal.close());
    dispose.push(() => reopenedSessions.dispose());
    for (const row of records) {
      const opened = await reopenedSessions.open(
          "library",
          row.content_id,
          7,
          `reopen-${row.document_id}`
        ),
        doc = new Y.Doc({ gc: false }),
        model = new WhiteboardModel(doc);
      try {
        Y.applyUpdate(doc, opened.state);
        expect(model.read()).toEqual(models.get(row.document_id)?.read());
      } finally {
        model.dispose();
        doc.destroy();
      }
    }
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(existsSync(join(path, "discarded")) ? readdirSync(join(path, "discarded")) : []).toEqual(
      []
    );
    expect(await digest()).toBe(beforeHash);
    writeFileSync(
      join(path, "summary.json"),
      JSON.stringify(
        {
          status: "passed",
          documents: records.length,
          personalDocuments: records.length - sharedDocuments,
          sharedDocumentsUnchanged: sharedDocuments,
          workerDocuments,
          pageIdsAndCreationTimesPreserved: true,
          sameViewsAndLeasesPreserved: true,
          sourceUnchanged: true,
          persistentReopen: true,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  },
  120000
);
