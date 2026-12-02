// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtemp, rm, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ImportWorkspace } from "../import-workspace";

const directories: string[] = [],
  workspaces: ImportWorkspace[] = [];
afterEach(async () => {
  await Promise.all(workspaces.splice(0).map(workspace => workspace.close()));
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "tau-import-database-"));
  directories.push(path);
  return path;
}

it("pages a selected source database without modifying it and rejects SQL, views and outside files", async () => {
  const path = await fixture(),
    file = join(path, "export.sqlite");
  const original = new Database(file);
  original.exec(
    "CREATE TABLE notes(id INTEGER PRIMARY KEY,body TEXT); CREATE VIEW computed AS SELECT * FROM notes"
  );
  const insert = original.prepare("INSERT INTO notes VALUES(?,?)");
  original.transaction(() => {
    for (let index = 0; index < 300; index++) insert.run(index, `正文-${index}`);
  })();
  original.close();
  const before = await readFile(file);
  const workspace = new ImportWorkspace([file]);
  workspaces.push(workspace);
  await workspace.index();
  const source = workspace.paths(0).entries[0];
  const reader = await workspace.openDatabase(source.path, "notes", ["id", "body"], source.version);
  const records = [];
  for (;;) {
    const page = await workspace.databasePage(reader);
    if (!page) break;
    expect(page.length).toBeLessThanOrEqual(128);
    records.push(...page);
  }
  expect(records).toHaveLength(300);
  expect(records.find(row => row.id === 299)?.body).toBe("正文-299");
  expect(await readFile(file)).toEqual(before);
  await expect(
    workspace.openDatabase(source.path, "notes; DROP TABLE notes", ["id"])
  ).rejects.toThrow("标识符");
  await expect(workspace.openDatabase(source.path, "computed", ["id"])).rejects.toThrow(
    "普通数据表"
  );
  await expect(workspace.openDatabase("../outside.sqlite", "notes", ["id"])).rejects.toThrow(
    "来源中没有"
  );
  await expect(workspace.openDatabase(source.path, "notes", ["id", "missing"])).rejects.toThrow(
    "存储字段"
  );
});

it("reads live WAL data from an isolated copy and stops when the selected source changes", async () => {
  const path = await fixture(),
    file = join(path, "export.sqlite"),
    original = new Database(file);
  original.pragma("journal_mode=WAL");
  original.pragma("wal_autocheckpoint=0");
  original.exec(
    "CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES(1,'WAL 中的正文')"
  );
  const workspace = new ImportWorkspace([file, file + "-wal"]);
  workspaces.push(workspace);
  try {
    await workspace.index();
    const reader = await workspace.openDatabase("export.sqlite", "notes", ["id", "body"]);
    expect(await workspace.databasePage(reader)).toEqual([{ id: 1, body: "WAL 中的正文" }]);
    expect(original.prepare("SELECT body FROM notes WHERE id=1").get()).toEqual({
      body: "WAL 中的正文",
    });
    original.exec("INSERT INTO notes VALUES(2,'changed in WAL')");
    await expect(workspace.databasePage(reader)).rejects.toThrow("变化");
  } finally {
    original.close();
  }
});

it("rejects oversized stored records before transporting blobs and releases canceled readers", async () => {
  const path = await fixture(),
    file = join(path, "export.sqlite"),
    db = new Database(file);
  db.exec(
    "CREATE TABLE notes(id INTEGER PRIMARY KEY, body BLOB); INSERT INTO notes VALUES(1,zeroblob(17*1024*1024))"
  );
  db.close();
  const workspace = new ImportWorkspace([file]);
  workspaces.push(workspace);
  await workspace.index();
  const reader = await workspace.openDatabase("export.sqlite", "notes", ["body"]);
  await expect(workspace.databasePage(reader)).rejects.toThrow("16 MiB");
  const second = await workspace.openDatabase("export.sqlite", "notes", ["id"]);
  workspace.close();
  await expect(workspace.databasePage(second)).rejects.toThrow("关闭");
});

it("includes an ordinary associated WAL when a database alone is selected and shares its immutable native snapshot", async () => {
  const path = await fixture(),
    file = join(path, "NoteStore.sqlite"),
    original = new Database(file);
  original.pragma("journal_mode=WAL");
  original.pragma("wal_autocheckpoint=0");
  original.exec(
    "CREATE TABLE notes(id INTEGER PRIMARY KEY,body TEXT); INSERT INTO notes VALUES(1,'日志中的笔记')"
  );
  const workspace = new ImportWorkspace([file]);
  workspaces.push(workspace);
  try {
    await workspace.index();
    const entry = workspace.paths(0).entries[0];
    const [first, second] = await Promise.all([
      workspace.parserDatabaseFile(entry.path, entry.version),
      workspace.parserDatabaseFile(entry.path, entry.version),
    ]);
    expect(first).toBe(second);
    const snapshot = new Database(first, { readonly: true, fileMustExist: true });
    try {
      expect(snapshot.prepare("SELECT body FROM notes WHERE id=1").get()).toEqual({
        body: "日志中的笔记",
      });
    } finally {
      snapshot.close();
    }
    original.exec("INSERT INTO notes VALUES(2,'changed')");
    await expect(workspace.parserDatabaseFile(entry.path, entry.version)).rejects.toThrow("变化");
  } finally {
    original.close();
  }
});

it("locates only selected assets, refuses ambiguous suffixes and revokes lookup on close", async () => {
  const path = await fixture();
  for (const account of ["a", "b"]) {
    await mkdir(join(path, account, "Media", "id"), { recursive: true });
    await writeFile(join(path, account, "Media", "id", "image.png"), Buffer.from([1, 2, 3]));
  }
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await workspace.index();
  const resource = await workspace.locateParserResource(["a/Media/id/image.png"]);
  expect(resource?.path).toBe("a/Media/id/image.png");
  expect(await workspace.locateParserResource(["not-selected.png"])).toBeUndefined();
  await expect(workspace.locateParserResource([], ["Media/id/image.png"])).rejects.toThrow(
    "不唯一"
  );
  await expect(workspace.locateParserResource(["../outside.png"])).rejects.toThrow("无效");
  await workspace.close();
  await expect(workspace.locateParserResource(["a/Media/id/image.png"])).rejects.toHaveProperty(
    "name",
    "AbortError"
  );
});
