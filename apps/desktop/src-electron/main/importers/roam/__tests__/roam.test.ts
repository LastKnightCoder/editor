// @vitest-environment node
import { expect, it } from "vitest";
import { join, resolve } from "node:path";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { ImportDocument, ImportItem } from "@tau/content-import";
import { ImportWorkspace } from "../../../services/import-workspace";
import { convertRoamPage, validateRoamPage } from "../convert";
import importer from "../roam.native";

const fixture = (name: string) =>
  resolve(__dirname, "../../../../../src/importers/__tests__/fixtures/upstream/roam", name);
async function convert(paths: string[]) {
  const workspace = new ImportWorkspace(paths);
  await workspace.index();
  const items: ImportItem[] = [];
  try {
    const inputs = [];
    for (const file of workspace.paths(0).entries)
      inputs.push({ path: file.path, disk: await workspace.parserFile(file.path, file.version) });
    const outputDirectory = await workspace.parserDirectory();
    await importer.run({
      inputs,
      outputDirectory,
      checkpoint: () => undefined,
      progress: () => undefined,
      emit: async item => {
        items.push(item);
      },
      stage: (path, name) => workspace.registerParserAsset(path, name),
      locate: (paths, suffixes) => workspace.locateParserResource(paths, suffixes),
    });
    expect((await readdir(outputDirectory)).some(file => file.endsWith(".sqlite"))).toBe(false);
    return items;
  } finally {
    await workspace.close();
  }
}
const documents = (items: ImportItem[]) =>
  items.filter((item): item is ImportDocument => item.kind === "document");
const markdown = (document: ImportDocument | undefined) =>
  document && "markdown" in document.body ? document.body.markdown : "";

it("streams the two real graphs and the separately identified synthetic reference corpus", async () => {
  const items = await convert(
    ["help-graph-excerpt.json", "small-test-graph.json", "shapes.json"].map(fixture)
  );
  expect(items.filter(item => item.kind === "diagnostic" && item.severity === "error")).toEqual([]);
  const docs = documents(items);
  expect(docs).toHaveLength(30);
  const references = docs.find(doc => doc.title === "References");
  expect(markdown(references)).toContain("The cognitive revolution is the turning point");
  expect(markdown(references)).toContain("[the turning point](tau-import-document:");
  expect(markdown(references)).toContain("((and considered))");
  expect(markdown(references)).toContain("((nosuchblk))");
  expect(references?.diagnostics?.some(warning => warning.code === "roam-block-reference")).toBe(
    true
  );
  expect(markdown(docs.find(doc => doc.title === "Source"))).toContain("const two = 2;\n```");
  expect(markdown(docs.find(doc => doc.title === "Tables"))).toContain("| Apple | Red |");
  expect(markdown(docs.find(doc => doc.title === "Queries"))).toContain(
    "{{query: {and: [[Sapiens]] [[Dune]]}}}"
  );
  // The real query examples use inline backticks spanning multiple source lines.
  expect(markdown(docs.find(doc => doc.title === "Query"))).not.toContain(
    "[TODO](tau-import-document:"
  );
  expect(docs.find(doc => doc.title === "Sapiens")?.metadata?.properties?.attributes).toMatchObject(
    { Author: "[[Yuval Noah Harari]]", Status: "read" }
  );
  expect(docs.find(doc => doc.title === "Sapiens")?.tags).toContain("history");
});

it("does not recursively expand cyclic embeds, rewrite code, or choose an ambiguous block", () => {
  const page = validateRoamPage({
    title: "Cycles",
    children: [
      { string: "{{embed: ((cycleone1))}}" },
      { string: "`((cycleone1)) [[Page]] ^^code^^`" },
      { string: "```\n[[Page]]\n((cycleone1))\n```" },
      { string: "((duplicate))" },
    ],
  });
  const converted = convertRoamPage(
    page,
    "source",
    {
      page: () => ({ sourceId: "page", text: "Page" }),
      block: uid =>
        uid === "cycleone1" ? { sourceId: "source", text: "((cycletwo2)) [[Page]]" } : undefined,
    },
    () => undefined
  );
  expect(converted.markdown.length).toBeLessThan(1000);
  expect(converted.markdown).toContain("`((cycleone1)) [[Page]] ^^code^^`");
  expect(converted.markdown).toContain("```\n[[Page]]\n((cycleone1))\n```");
  expect(converted.markdown).toContain("((duplicate))");
  expect(converted.markdown).not.toContain("TAUROAM");
  expect(converted.diagnostics.some(warning => warning.code === "roam-unresolved")).toBe(true);
});

it("rolls back malformed graph indexes and leaves unrelated graphs importable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-roam-invalid-"));
  try {
    const invalid = join(directory, "invalid.json");
    await writeFile(invalid, '[{"title":"Would have been partial","uid":"page1","children":[]},');
    const items = await convert([invalid, fixture("shapes.json")]);
    expect(documents(items)).toHaveLength(12);
    expect(documents(items).some(doc => doc.title === "Would have been partial")).toBe(false);
    expect(items.some(item => item.kind === "diagnostic" && item.code === "roam-invalid")).toBe(
      true
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
