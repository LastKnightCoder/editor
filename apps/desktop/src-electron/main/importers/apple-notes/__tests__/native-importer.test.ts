// @vitest-environment node
import { expect, it } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ImportDocument, ImportItem } from "@tau/content-import";
import { ImportWorkspace } from "../../../services/import-workspace";
import importer from "../apple-notes.native";
import { createAppleFixture, encodeNote, noteB } from "./fixture";

async function scan(workspace: ImportWorkspace) {
  const entry = workspace.paths(0).entries.find(file => file.path === "NoteStore.sqlite");
  if (!entry) throw new Error("Missing constructed source database");
  const items: ImportItem[] = [];
  await importer.run({
    inputs: [
      { path: entry.path, disk: await workspace.parserDatabaseFile(entry.path, entry.version) },
    ],
    outputDirectory: await workspace.parserDirectory(),
    checkpoint: () => undefined,
    progress: () => undefined,
    emit: async item => {
      items.push(item);
    },
    stage: (path, name) => workspace.registerParserAsset(path, name),
    locate: (paths, suffixes) => workspace.locateParserResource(paths, suffixes),
  });
  return items;
}

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

it("reads the Core Data envelope with original public body blobs, resources, tables, identities and explicit skipped states", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-apple-source-"));
  let workspace: ImportWorkspace | undefined;
  try {
    const fixture = await createAppleFixture(directory, { public: true }),
      original = await readFile(fixture.file);
    workspace = new ImportWorkspace(directory);
    await workspace.index();
    const items = await scan(workspace);
    const documents = items.filter((item): item is ImportDocument => item.kind === "document");
    expect(documents).toHaveLength(13);
    const a = documents.find(doc => doc.title === "Note A"),
      b = documents.find(doc => doc.title === "Note B");
    if (!a || !b) throw new Error("Missing valid synthetic test notes");
    const content = "nodes" in a.body ? a.body.nodes : [];
    expect(a.folder).toEqual(["Work／2024"]);
    expect(a.tags).toContain("测试标签");
    expect(a.metadata?.createdAt).toBe(1678307200000);
    expect(a.metadata?.properties?.pinned).toBe(true);
    expect(nodes(content, "check-list-item").map(item => item.checked)).toEqual([false, true]);
    expect(nodes(content, "table")).toHaveLength(1);
    expect(nodes(content, "image").length).toBeGreaterThanOrEqual(3);
    expect(nodes(content, "file-attachment")).toHaveLength(1);
    expect(
      nodes(content, "link").filter(node => String(node.url).startsWith("tau-import-document:"))
        .length
    ).toBeGreaterThan(0);
    expect(a.resources).toHaveLength(4);
    expect(
      items.filter(item => item.kind === "diagnostic" && item.code === "apple-note-skipped")
    ).toHaveLength(3);
    expect(
      items
        .filter(item => item.kind === "diagnostic" && item.code === "apple-note-skipped")
        .every(item => item.kind === "diagnostic" && item.skipped === true)
    ).toBe(true);
    expect(
      items.filter(item => item.kind === "diagnostic" && item.code === "apple-note-invalid")
    ).toHaveLength(2);
    expect(a.diagnostics?.some(warning => warning.code === "apple-note-attachment")).toBe(true);
    expect(await readFile(fixture.file)).toEqual(original);
  } finally {
    await workspace?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps same-titled folders distinct, rejects cyclic folder data and does not guess duplicate note UUIDs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-apple-identities-"));
  let workspace: ImportWorkspace | undefined;
  const fixture = await createAppleFixture(directory, { wal: true });
  try {
    if (!fixture.db) throw new Error("Expected mutable test envelope");
    fixture.db.exec(
      "INSERT INTO ZICCLOUDSYNCINGOBJECT(Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE2,ZPARENT,ZOWNER) VALUES(500,2,'WORK-TWIN','Work/2024',2,1),(600,2,'CYCLE-A','A',601,1),(601,2,'CYCLE-B','B',600,1)"
    );
    const note = fixture.db.prepare(
        "INSERT INTO ZICCLOUDSYNCINGOBJECT(Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZFOLDER) VALUES(?,3,?,?,?)"
      ),
      data = fixture.db.prepare("INSERT INTO ZICNOTEDATA VALUES(?,?,?)");
    for (const [id, uuid, title, folder] of [
      [501, "TWIN", "Twin", 500],
      [602, "CYCLE", "Cycle", 600],
      [700, noteB, "Duplicate B", fixture.folder],
    ] as const) {
      note.run(id, uuid, title, folder);
      data.run(id, id, encodeNote([{ text: title }]));
    }
    workspace = new ImportWorkspace(directory);
    await workspace.index();
    const items = await scan(workspace),
      docs = items.filter((item): item is ImportDocument => item.kind === "document");
    expect(docs).toHaveLength(4);
    expect(new Set(docs.map(doc => doc.sourceId)).size).toBe(docs.length);
    const a = docs.find(doc => doc.title === "Note A"),
      twin = docs.find(doc => doc.title === "Twin");
    if (!a || !twin) throw new Error("Missing unambiguous source notes");
    expect(a.folder).not.toEqual(twin.folder);
    expect(docs.some(doc => doc.title === "Cycle")).toBe(false);
    expect(
      items.some(item => item.kind === "diagnostic" && item.message.includes("目录循环"))
    ).toBe(true);
    expect(a.diagnostics?.some(item => item.code === "apple-note-link")).toBe(true);
    expect(
      nodes("nodes" in a.body ? a.body.nodes : [], "link").some(link =>
        String(link.url).startsWith("tau-import-document:")
      )
    ).toBe(false);
  } finally {
    await workspace?.close();
    fixture.close();
    await rm(directory, { recursive: true, force: true });
  }
});
