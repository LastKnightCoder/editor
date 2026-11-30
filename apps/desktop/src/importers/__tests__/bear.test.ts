import { afterEach, expect, it } from "vitest";
import { resolve } from "node:path";
import { join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import {
  ImporterRegistry,
  readImportSample,
  readPlanDocument,
  scanImportPlan,
} from "@tau/content-import";
import { collectAssetUrls } from "@/utils/content-transfer/assets";
import { convertBearMarkdown, uniqueBearNames } from "../bear";
import bear from "../bear.importer";
import textbundle from "../textbundle.importer";
import { openFixture } from "./source-fixture";

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of close.splice(0)) await dispose();
});
const find = (value: unknown, type: string): Record<string, unknown>[] => {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => find(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...find(node.children, type)];
};
async function fixture(name: string) {
  const opened = await openFixture(resolve(__dirname, "fixtures/upstream/bear", name));
  close.push(opened.host.close);
  const registry = new ImporterRegistry(),
    signal = new AbortController().signal;
  registry.register("fixture", bear, signal);
  registry.register("fixture", textbundle, signal);
  const matches = await registry.detect(
    {
      name: opened.source.name,
      kind: opened.source.kind,
      markers: opened.source.markers,
      paths: opened.host.files,
      extensions: new Set(opened.host.files.map(path => path.split(".").pop()!)),
      readSample: (path, signal) => readImportSample(opened.source.read(path, signal), signal),
    },
    signal
  );
  const plan = await scanImportPlan({
    source: opened.host,
    reader: opened.source,
    registry,
    importerId: "fixture:bear",
    signal,
    normalize: async body => {
      if (!("nodes" in body)) throw new Error("Expected native Bear body");
      return { content: body.nodes };
    },
    collectAssets: (nodes, contracts) => collectAssetUrls(nodes, undefined, contracts),
  });
  return { ...opened, plan, matches };
}

it.each(["backup.bear2bk", "backup-2.bear2bk"])(
  "reads original %s with resources and reports encrypted or trashed notes",
  async name => {
    const { plan, matches } = await fixture(name);
    expect(
      matches.filter(match => match.match.confidence === "certain").map(match => match.importer.id)
    ).toEqual(["fixture:bear"]);
    expect(plan.diagnostics?.filter(item => item.severity === "error")).toEqual([]);
    expect(plan.diagnostics?.some(item => item.code === "bear-encrypted")).toBe(true);
    expect(plan.diagnostics?.some(item => item.code === "bear-trashed")).toBe(true);
    expect(
      plan.docs.some(doc => doc.title === "Encrypted File" || doc.title === "Trashed file")
    ).toBe(false);
    const note = plan.docs.find(doc => doc.title === "File with asset, content, and a tag");
    if (!note) throw new Error("Missing exported note");
    expect(note.sourceTags).toContain("Test-Tag");
    expect(note.assetKeys).toHaveLength(1);
    expect(note.missingAssets).toEqual([]);
    const snapshot = await readPlanDocument(plan, note);
    expect(snapshot.metadata?.createdAt).toBeGreaterThan(1600000000000);
    expect(snapshot.metadata?.properties?.uniqueIdentifier).toBeTruthy();
    if (name === "backup-2.bear2bk")
      expect(plan.docs.find(doc => doc.title === "File with two assets")?.assetKeys).toHaveLength(
        2
      );
  }
);

it("reads the real Markdown corpus with tables, marks, image widths and linked notes", async () => {
  const { plan } = await fixture("markdown-samples.bear2bk");
  expect(plan.diagnostics?.filter(item => item.severity === "error")).toEqual([]);
  const note = plan.docs.find(doc => doc.title === "Markdown sample");
  if (!note) throw new Error("Missing Markdown sample");
  const body = await readPlanDocument(plan, note);
  expect(find(body.content, "table")).toHaveLength(2);
  expect(find(body.content, "underline")).toHaveLength(1);
  expect(find(body.content, "formatted").some(node => node.highlight === "yellow")).toBe(true);
  expect(note.linkCount).toBeGreaterThan(0);
  const welcome = plan.docs.find(doc => doc.title.startsWith("Welcome to Bear"));
  if (!welcome) throw new Error("Missing welcome");
  expect(
    find((await readPlanDocument(plan, welcome)).content, "image").some(node => node.width === 388)
  ).toBe(true);
  expect(plan.docs.flatMap(doc => doc.missingAssets)).toEqual([]);
});

it("preserves multilingual and space-containing Bear tags without rewriting their names", async () => {
  const { plan } = await fixture("tags.bear2bk");
  const tags = plan.docs.flatMap(note => note.sourceTags);
  expect(tags).toEqual(
    expect.arrayContaining([
      "two words",
      "项目 计划",
      "中文",
      "标签/子标签",
      "仕事",
      "일정",
      "Ελλάδα",
      "русский",
    ])
  );
});

it("resolves stable note IDs, rejects ambiguous names and leaves fenced and inline examples unchanged", () => {
  const notes = [
    { path: "one/text.md", title: "Same", id: "ID-ONE" },
    { path: "two/text.md", title: "Same", id: "ID-TWO" },
  ];
  const resolve = uniqueBearNames(notes);
  expect(resolve("Same")).toBeNull();
  const code =
    "`~example~ #code bear://x-callback-url/open-note?id=ID-TWO`\n\n```md\n~example~ #code\n```";
  const result = convertBearMarkdown(
    `[source](bear://x-callback-url/open-note?id=ID-TWO)\n\n[[Same]]\n\n${code}`,
    "one/text.md",
    "Same",
    notes.map(note => note.path),
    resolve
  );
  expect(find(result.content, "link").map(node => node.url)).toContain(
    "tau-import-document:two%2Ftext.md"
  );
  expect(find(result.content, "underline")).toEqual([]);
  expect(result.tags).toEqual([]);
  expect(JSON.stringify(result.content)).toContain("~example~ #code");
  expect(result.diagnostics.some(item => item.code === "bear-link")).toBe(true);
});

it("streams an Application Data database with duplicate-named and explicitly referenced unowned attachments", async () => {
  // The Core Data schema comes from the upstream fixture builder, not an actual device export.
  const directory = await mkdtemp(join(tmpdir(), "tau-bear-appdata-"));
  const databasePath = join(directory, "Application Data", "database.sqlite");
  await mkdir(join(directory, "Application Data"));
  const database = new Database(databasePath);
  database.exec(`CREATE TABLE ZSFNOTE(Z_PK INTEGER PRIMARY KEY,ZUNIQUEIDENTIFIER TEXT,ZTITLE TEXT,ZTEXT TEXT,ZCREATIONDATE REAL,ZMODIFICATIONDATE REAL,ZARCHIVED INTEGER,ZARCHIVEDDATE REAL,ZTRASHED INTEGER,ZTRASHEDDATE REAL,ZENCRYPTED INTEGER,ZPERMANENTLYDELETED INTEGER);
    CREATE TABLE ZSFNOTEFILE(Z_PK INTEGER PRIMARY KEY,ZNOTE INTEGER,ZPERMANENTLYDELETED INTEGER,ZUNUSED INTEGER,ZFILENAME TEXT,ZUNIQUEIDENTIFIER TEXT);`);
  const insert = database.prepare(
    "INSERT INTO ZSFNOTE VALUES(?,?,?,?,1.0004,2.9996,0,NULL,?,?,?,?)"
  );
  insert.run(
    1,
    "NOTE-1",
    "Source",
    "# Source\n![](photo.png)\n![](photo.png)\n![](FILE-3/orphan.png)\n[target](bear://x-callback-url/open-note?id=NOTE-2)",
    0,
    null,
    0,
    0
  );
  insert.run(2, "NOTE-2", "Target", "正文 #项目 计划#", 0, null, 0, 0);
  insert.run(3, "NOTE-3", "Deleted", "gone", 0, null, 0, 1);
  insert.run(4, "NOTE-4", "Secret", null, 0, null, 1, 0);
  insert.run(5, "NOTE-5", "Trash", "gone", 1, 3, 0, 0);
  database.exec(
    "INSERT INTO ZSFNOTEFILE VALUES(1,1,0,0,'photo.png','FILE-1'),(2,1,0,0,'photo.png','FILE-2'),(3,NULL,0,0,'orphan.png','FILE-3'),(4,1,0,1,'unused.png','FILE-4')"
  );
  database.close();
  for (const [id, name] of [
    ["FILE-1", "photo.png"],
    ["FILE-2", "photo.png"],
    ["FILE-3", "orphan.png"],
  ]) {
    const path = join(directory, "Local Files", id);
    await mkdir(path, { recursive: true });
    await writeFile(join(path, name), new Uint8Array([1, 2, 3]));
  }
  const opened = await openFixture(directory);
  try {
    const registry = new ImporterRegistry(),
      signal = new AbortController().signal;
    registry.register("fixture", bear, signal);
    const plan = await scanImportPlan({
      source: opened.host,
      reader: opened.source,
      registry,
      importerId: "fixture:bear",
      signal,
      normalize: async body => {
        if (!("nodes" in body)) throw new Error("Expected body");
        return { content: body.nodes };
      },
      collectAssets: nodes => collectAssetUrls(nodes),
    });
    expect(plan.docs.map(doc => doc.title).sort()).toEqual(["Source", "Target"]);
    const source = plan.docs.find(doc => doc.title === "Source")!;
    expect(source.assetKeys).toHaveLength(3);
    expect(source.missingAssets).toEqual([]);
    expect(source.linkCount).toBe(1);
    const body = await readPlanDocument(plan, source);
    expect(
      [...find(body.content, "image"), ...find(body.content, "inline-image")].map(node => node.url)
    ).toEqual(
      expect.arrayContaining([
        "tau-import-resource:Local%20Files%2FFILE-1%2Fphoto.png",
        "tau-import-resource:Local%20Files%2FFILE-2%2Fphoto.png",
        "tau-import-resource:Local%20Files%2FFILE-3%2Forphan.png",
      ])
    );
    expect(body.metadata).toMatchObject({ createdAt: 978307201000, updatedAt: 978307202999 });
    expect(plan.diagnostics?.map(diagnostic => diagnostic.code)).toEqual(
      expect.arrayContaining(["bear-encrypted", "bear-trashed"])
    );
    expect(plan.diagnostics?.filter(diagnostic => diagnostic.severity === "error")).toEqual([]);
  } finally {
    opened.workspace.close();
    await rm(directory, { recursive: true, force: true });
  }
});
