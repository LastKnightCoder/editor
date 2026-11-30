// @vitest-environment node
import { expect, it } from "vitest";
import { resolve, join } from "node:path";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { ImportItem, ImportDocument } from "@tau/content-import";
import { ImportWorkspace } from "../../../services/import-workspace";
import importer from "../onenote.native";

const fixture = (name: string) =>
  resolve(__dirname, "../../../../../src/importers/__tests__/fixtures/upstream/onenote", name);
async function convert(names: string[]) {
  const source = new ImportWorkspace(names.map(fixture));
  await source.index();
  const files = source.paths(0).entries,
    items: ImportItem[] = [];
  try {
    const inputs = [];
    for (const file of files)
      inputs.push({ path: file.path, disk: await source.parserFile(file.path, file.version) });
    await importer.run({
      inputs,
      outputDirectory: await source.parserDirectory(),
      checkpoint: () => undefined,
      emit: async item => {
        items.push(item);
      },
      stage: (path, name) => source.registerParserAsset(path, name),
      locate: (paths, suffixes) => source.locateParserResource(paths, suffixes),
      progress: () => undefined,
    });
    return {
      source,
      items,
      documents: items.filter((item): item is ImportDocument => item.kind === "document"),
    };
  } catch (error) {
    await source.close();
    throw error;
  }
}
function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

it("converts real sections, embedded Word bytes and ink into source-scoped native bodies", async () => {
  const result = await convert([
    "testOneNote2016.one",
    "testOneNoteEmbeddedWordDoc.one",
    "handwriting_recognition.one",
  ]);
  try {
    expect(
      result.items.filter(item => item.kind === "diagnostic" && item.severity === "error")
    ).toEqual([]);
    expect(result.documents.map(doc => doc.title).sort()).toEqual([
      "Embedded doc sheet",
      "So good",
      "Test Page",
      "Test Page",
    ]);
    expect(new Set(result.documents.map(doc => doc.sourceId)).size).toBe(result.documents.length);
    const bodies = result.documents.map(doc => ("nodes" in doc.body ? doc.body.nodes : []));
    expect(bodies.flatMap(body => nodes(body, "file-attachment"))).toHaveLength(1);
    const resources = result.documents.flatMap(doc => doc.resources ?? []);
    const word = resources.find(resource => resource.fileName.endsWith(".docx")),
      svg = resources.find(resource => resource.fileName.endsWith(".svg"));
    if (!word || !svg) throw new Error("Expected real embedded Word and ink assets");
    const wordBytes = await result.source.bytes(
      { kind: "source", path: word.path },
      1024 * 1024,
      word.version
    );
    expect([...wordBytes.subarray(0, 2)]).toEqual([0x50, 0x4b]);
    const ink = new TextDecoder().decode(
      await result.source.bytes({ kind: "source", path: svg.path }, 1024 * 1024, svg.version)
    );
    expect(ink.startsWith("<svg")).toBe(true);
    expect(ink.includes("<path")).toBe(true);
    expect(JSON.stringify(bodies).includes("file://")).toBe(false);
  } finally {
    await result.source.close();
  }
});

it("extracts the real makecab package and reports unsupported encodings without inventing documents", async () => {
  const result = await convert(["makecab-lzx-notebook.onepkg", "testOneNoteFromOffice365.one"]);
  try {
    expect(result.documents.length).toBeGreaterThan(0);
    expect(
      result.items.some(
        item => item.kind === "diagnostic" && item.code === "ONENOTE_NOT_REVISION_STORE"
      )
    ).toBe(true);
    expect(
      result.documents.every(doc => !doc.sourceId.startsWith("testOneNoteFromOffice365.one"))
    ).toBe(true);
    expect(result.documents.every(doc => doc.folder.length > 0)).toBe(true);
  } finally {
    await result.source.close();
  }
});

it("keeps committed pages and reports ignored trailing bytes instead of silently hiding them", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-one-tail-"));
  try {
    const file = join(directory, "tail.one");
    await writeFile(
      file,
      Buffer.concat([await readFile(fixture("testOneNote2016.one")), Buffer.from("uncommitted")])
    );
    const result = await convert([file]);
    try {
      expect(result.documents.map(document => document.title)).toEqual(["So good"]);
      expect(
        result.items.some(
          item =>
            item.kind === "diagnostic" &&
            item.code === "ONENOTE_TRAILING_DATA" &&
            item.severity === "warning"
        )
      ).toBe(true);
    } finally {
      await result.source.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
