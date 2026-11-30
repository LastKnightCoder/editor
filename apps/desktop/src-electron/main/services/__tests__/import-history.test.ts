// @vitest-environment node
import { expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { ImportHistory, importHistory } from "../import-history";

it("keeps failed undo receipts across reopen and pages only the remaining objects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-import-history-test-"));
  const path = join(directory, "history.sqlite");
  let history = new ImportHistory(path);
  try {
    history.begin("run-1", "library");
    for (let index = 0; index < 300; index++)
      history.add("run-1", {
        kind: "article",
        id: index + 1,
        sourceId: "library",
        createdAt: index + 10,
      });
    const first = history.page("run-1", "library", 0);
    expect(first.map(entry => entry.receipt.id)).toEqual(
      Array.from({ length: 128 }, (_, index) => index + 1)
    );
    for (const entry of first) if (entry.receipt.id !== 7) history.remove("run-1", entry.id);
    history.close();
    history = new ImportHistory(path);
    expect(history.page("run-1", "library", 0)[0].receipt.id).toBe(7);
    expect(history.count("run-1", "library")).toBe(173);
    const retained = history.page("run-1", "library", 0)[0];
    expect(history.receipt("run-1", "library", retained.id).id).toBe(7);
    history.begin("run-2", "library");
    expect(() => history.receipt("run-2", "library", retained.id)).toThrow("不存在");
    expect(() => history.page("run-1", "other-library", 0)).toThrow("另一份");
  } finally {
    history.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("upgrades old receipts without retaining bodies and never reuses a retired receipt cursor", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-history-upgrade-"));
  const file = join(directory, "history.sqlite");
  const receipt = {
    kind: "article" as const,
    id: 7,
    sourceId: "library",
    createdAt: 10,
    contentId: 11,
    documentId: "document",
  };
  const legacy = new Database(file);
  legacy.exec(
    "CREATE TABLE runs(id TEXT PRIMARY KEY,source_id TEXT NOT NULL); CREATE TABLE receipts(id INTEGER PRIMARY KEY,run_id TEXT NOT NULL,receipt TEXT NOT NULL); INSERT INTO runs VALUES('run','library');"
  );
  legacy
    .prepare("INSERT INTO receipts VALUES(41,'run',?)")
    .run(JSON.stringify({ ...receipt, content: "body that must stay out of receipts" }));
  legacy.close();
  const history = new ImportHistory(file);
  try {
    expect(history.page("run", "library", 0)).toEqual([{ id: 41, receipt }]);
    history.remove("run", 41);
    history.add("run", Object.assign({}, receipt, { content: "still not receipt data" }));
    const [next] = history.page("run", "library", 0);
    expect(next.id).toBeGreaterThan(41);
    expect(next.receipt).toEqual(receipt);
  } finally {
    history.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("相同运行身份在两个独立库分别记账，关闭后仍从各自目录读取", async () => {
  const root = await mkdtemp(join(tmpdir(), "tau-library-import-history-"));
  const databases: Database.Database[] = [];
  try {
    for (const name of ["A", "B"]) {
      const directory = join(root, name);
      await mkdir(directory);
      const db = new Database(join(directory, name + ".db"));
      databases.push(db);
      const history = importHistory(db);
      history.begin("same-run", name);
      history.add("same-run", {
        kind: "article",
        id: name === "A" ? 1 : 2,
        sourceId: name,
        createdAt: 10,
      });
    }
    importHistory(databases[0]).close();
    expect(
      importHistory(databases[0])
        .page("same-run", "A", 0)
        .map(row => row.receipt.id)
    ).toEqual([1]);
    expect(
      importHistory(databases[1])
        .page("same-run", "B", 0)
        .map(row => row.receipt.id)
    ).toEqual([2]);
    expect(() => importHistory(databases[0]).count("same-run", "B")).toThrow("另一份");
  } finally {
    for (const db of databases) {
      importHistory(db).close();
      db.close();
    }
    await rm(root, { recursive: true, force: true });
  }
});
