// @vitest-environment node
import Database from "better-sqlite3";
import * as Y from "yjs";
import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { retainDocumentHistory, retainLibraryHistory } from "./history-retention";
import { requestHistoryCompression } from "./history-compression";
import { LibraryHistory, captureLibraryHistory } from "./library-history";
import { CollaborationLocalStore } from "../collaboration/local-store";
import { createHash } from "node:crypto";

const hash = (state: Uint8Array) => createHash("sha256").update(state).digest("hex");
function database(path = ":memory:") {
  const db = new Database(path);
  db.exec(schema);
  db.exec(
    "INSERT INTO library_identity(id,source_id,baseline_id,create_time) VALUES(1,'library','original',0);INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(1,1,1,'[]',0,1);INSERT INTO content_documents(content_id,document_id,format_version,contract_ids,revision) VALUES(1,'article',4,'[]','body')"
  );
  return db;
}
function branch(db: Database.Database, count: number, prefix = "v", offset = 0) {
  const doc = new Y.Doc({ gc: false });
  const expected = new Map<number, string>();
  const put = db.prepare(
    "INSERT INTO content_history_versions(id,document_id,sequence,version_key,previous_id,checkpoint,metadata,state) VALUES(?,'article',?,?,?,?,?,?)"
  );
  db.transaction(() => {
    for (let i = 0; i <= count; i++) {
      const vector = Y.encodeStateVector(doc);
      doc.getText("test").insert(doc.getText("test").length, `${prefix}${i};`);
      const checkpoint = i % 128 === 0;
      put.run(
        JSON.stringify(["article", `${prefix}:${i}`]),
        offset + i,
        `${prefix}:${i}`,
        i ? JSON.stringify(["article", `${prefix}:${i - 1}`]) : null,
        checkpoint ? 1 : 0,
        JSON.stringify({
          operationId: `${prefix}:${i}`,
          kind: i ? "edit" : "baseline",
          time: i,
          sealed: true,
        }),
        Buffer.from(Y.encodeStateAsUpdate(doc, checkpoint ? undefined : vector))
      );
      expected.set(offset + i, doc.getText("test").toString());
    }
  })();
  doc.destroy();
  return expected;
}
function rows(db: Database.Database) {
  return db.prepare("SELECT * FROM content_history_versions ORDER BY sequence").all();
}
function listed(db: Database.Database) {
  const history = new LibraryHistory(db),
    result = [];
  let before: number | undefined;
  for (;;) {
    const page = history.list("article", before);
    if (!page.length) return result;
    result.push(...page);
    before = page.at(-1)?.sequence;
  }
}

it.each([0, 99, 100, 101, 227, 500])(
  "%i条编辑的最近窗口及撤销前态逐版回放，检查点边界不丢先行增量",
  count => {
    const db = database();
    try {
      const expected = branch(db, count);
      const before = rows(db);
      db.transaction(() => retainDocumentHistory(db, "article"))();
      const entries = listed(db),
        history = new LibraryHistory(db);
      expect(entries.filter(e => e.kind !== "baseline").map(e => e.sequence)).toEqual(
        Array.from({ length: Math.min(count, 100) }, (_, i) => count - i)
      );
      if (count <= 100) expect(rows(db)).toEqual(before);
      for (const entry of entries) {
        for (const sequence of [
          entry.sequence,
          ...(entry.kind === "baseline"
            ? []
            : [history.previousSequence("article", entry.sequence)]),
        ]) {
          const doc = history.replay("article", sequence);
          try {
            expect(doc.getText("test").toString()).toBe(expected.get(sequence));
          } finally {
            doc.destroy();
          }
        }
      }
      if (count > 100) {
        expect(() => history.entry("article", 1)).toThrow("该历史版本不存在");
        const n = db
          .prepare("SELECT count(*) n FROM content_history_versions WHERE state IS NOT NULL")
          .get() as { n: number };
        expect(n.n).toBeLessThanOrEqual(229);
      }
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      const after = rows(db);
      expect(db.transaction(() => retainDocumentHistory(db, "article"))()).toEqual({
        retired: 0,
        pruned: 0,
      });
      expect(rows(db)).toEqual(after);
    } finally {
      db.close();
    }
  }
);

it("并行分支同一时间按稳定身份选择窗口，已淘汰撤销仍标记目标已撤销", () => {
  const db = database();
  try {
    const expected = new Map([...branch(db, 80, "A"), ...branch(db, 80, "B", 1000)]);
    // A retained version can have been undone on a device with an older clock.
    db.exec(
      "UPDATE content_history_versions SET target_id=json_array('article','B:80'),metadata=json_set(metadata,'$.kind','undo') WHERE version_key='A:1'"
    );
    db.transaction(() => retainDocumentHistory(db, "article"))();
    const entries = listed(db),
      history = new LibraryHistory(db);
    const keys = entries.map(e => e.versionKey);
    expect(keys).toHaveLength(100);
    expect(keys).toContain("A:31");
    expect(keys).toContain("B:31");
    expect(keys).not.toContain("A:30");
    expect(history.undone("article", 1080)).toBe(true);
    for (const entry of entries) {
      const doc = history.replay("article", entry.sequence);
      try {
        expect(doc.getText("test").toString()).toBe(expected.get(entry.sequence));
      } finally {
        doc.destroy();
      }
    }
  } finally {
    db.close();
  }
});

it("清理中写入故障回滚淘汰标记与载荷，重试不改变保留版本", () => {
  const db = database();
  try {
    branch(db, 500);
    const before = rows(db);
    db.exec(
      "CREATE TEMP TRIGGER fail_prune BEFORE UPDATE OF state ON content_history_versions WHEN NEW.state IS NULL BEGIN SELECT RAISE(ABORT,'storage failure');END"
    );
    expect(() => retainLibraryHistory(db)).toThrow("storage failure");
    expect(rows(db)).toEqual(before);
    db.exec("DROP TRIGGER fail_prune");
    expect(retainLibraryHistory(db)).toMatchObject({ processed: true, deferred: false });
    expect(listed(db)).toHaveLength(100);
  } finally {
    db.close();
  }
});

it("前台事务和外部写锁让位，后台请求完成条数清理且恢复busy timeout", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-history-retention-lock-"));
  const db = database(join(directory, "library.db")),
    other = new Database(db.name);
  try {
    branch(db, 300);
    db.pragma("busy_timeout=321");
    db.exec("BEGIN IMMEDIATE");
    expect(retainLibraryHistory(db)).toMatchObject({ deferred: true, processed: false });
    db.exec("ROLLBACK");
    other.exec("BEGIN IMMEDIATE");
    expect(retainLibraryHistory(db)).toMatchObject({ deferred: true, processed: false });
    expect(db.pragma("busy_timeout", { simple: true })).toBe(321);
    other.exec("ROLLBACK");
    requestHistoryCompression(db);
    await vi.waitFor(() => expect(listed(db)).toHaveLength(100));
    expect(db.pragma("busy_timeout", { simple: true })).toBe(321);
  } finally {
    other.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("旧缓存重复归档、旧资料库替换和备份重开均不复活淘汰记录，序号不复用", () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-history-retention-cache-"));
  const path = join(directory, "library.db"),
    blank = join(directory, "old.db");
  let db = database(path);
  const store = new CollaborationLocalStore(join(directory, "cache"));
  const doc = new Y.Doc({ gc: false });
  const id = JSON.stringify(["library", "article"]);
  function append(i: number) {
    const before = Y.encodeStateAsUpdate(doc),
      vector = Y.encodeStateVector(doc);
    doc.getText("test").insert(doc.getText("test").length, `[${i}]`);
    const after = Y.encodeStateAsUpdate(doc);
    store.history.append(id, {
      operationId: `edit-${i}`,
      actor: { actorId: "local", actorName: "local" },
      previousRevision: hash(before),
      revision: hash(after),
      before: () => before,
      after: () => after,
      update: Y.encodeStateAsUpdate(doc, vector),
      mergeable: false,
    });
  }
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
    copyFileSync(path, blank);
    for (let i = 0; i < 350; i++) append(i);
    captureLibraryHistory(db, store, undefined, true);
    const expected = listed(db).map(e => e.versionKey),
      high = (
        db.prepare("SELECT max(sequence) n FROM content_history_versions").get() as { n: number }
      ).n;
    expect(expected).toHaveLength(100);
    for (let i = 0; i < 2; i++) {
      captureLibraryHistory(db, store);
      expect(listed(db).map(e => e.versionKey)).toEqual(expected);
      db.close();
      copyFileSync(blank, path);
      db = new Database(path);
      db.exec(schema);
      captureLibraryHistory(db, store, undefined, true);
      expect(listed(db).map(e => e.versionKey)).toEqual(expected);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    }
    append(350);
    captureLibraryHistory(db, store);
    const latest = listed(db)[0];
    expect(latest.operationId).toBe("edit-350");
    expect(latest.sequence).toBeGreaterThan(high);
    const restored = new LibraryHistory(db).replay("article", latest.sequence);
    try {
      expect(restored.getText("test").toString()).toBe(doc.getText("test").toString());
    } finally {
      restored.destroy();
    }
  } finally {
    db.close();
    store.db.close();
    doc.destroy();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("被淘汰的合并组继续输入生成新版本，并按需补齐其已清空的旧基线", () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-history-retention-merge-"));
  const db = database(),
    a = new CollaborationLocalStore(join(directory, "a")),
    b = new CollaborationLocalStore(join(directory, "b"));
  const docA = new Y.Doc({ gc: false }),
    docB = new Y.Doc({ gc: false });
  const scope = JSON.stringify(["library", "article"]),
    start = 1_800_000_000_000;
  function append(
    store: CollaborationLocalStore,
    doc: Y.Doc,
    operationId: string,
    mergeable: boolean
  ) {
    const before = Y.encodeStateAsUpdate(doc),
      vector = Y.encodeStateVector(doc);
    doc.getText("test").insert(doc.getText("test").length, operationId);
    const after = Y.encodeStateAsUpdate(doc);
    store.history.append(scope, {
      operationId,
      actor: { actorId: "local", actorName: "local" },
      mergeable,
      previousRevision: hash(before),
      revision: hash(after),
      before: () => before,
      after: () => after,
      update: Y.encodeStateAsUpdate(doc, vector),
    });
  }
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    append(a, docA, "group-first", true);
    captureLibraryHistory(db, a, "article");
    for (let i = 0; i < 150; i++) {
      vi.setSystemTime(start + 1000 + i);
      append(b, docB, `other-${i}`, false);
    }
    captureLibraryHistory(db, b, "article");
    expect(
      db
        .prepare(
          "SELECT retired,state FROM content_history_versions WHERE version_key='op:group-first'"
        )
        .get()
    ).toEqual({ retired: 1, state: null });
    vi.setSystemTime(start + 2000);
    append(a, docA, "group-continued", true);
    expect(
      a.db.prepare("SELECT count(*) n FROM document_history_entries WHERE document_id=?").get(scope)
    ).toEqual({ n: 2 });
    captureLibraryHistory(db, a, "article");
    const latest = listed(db)[0];
    expect(latest.operationId).toBe("group-continued");
    expect(latest.versionKey).toBe("revision:group-continued");
    const restored = new LibraryHistory(db).replay("article", latest.sequence);
    try {
      expect(restored.getText("test").toString()).toBe("group-firstgroup-continued");
    } finally {
      restored.destroy();
    }
    captureLibraryHistory(db, a, "article");
    expect(listed(db)).toHaveLength(100);
  } finally {
    vi.useRealTimers();
    db.close();
    a.db.close();
    b.db.close();
    docA.destroy();
    docB.destroy();
    rmSync(directory, { recursive: true, force: true });
  }
});
