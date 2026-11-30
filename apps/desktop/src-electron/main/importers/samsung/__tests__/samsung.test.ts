// @vitest-environment node
import { expect, it } from "vitest";
import { resolve } from "node:path";
import type { ImportDocument, ImportItem } from "@tau/content-import";
import { ImportWorkspace } from "../../../services/import-workspace";
import importer from "../samsung.native";
import { convertSamsungText } from "../convert";
import { SpanType } from "../vendor/parse";

const fixture = (name: string) =>
  resolve(__dirname, "../../../../../src/importers/__tests__/fixtures/upstream/samsung", name);
function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

it("converts all four original SDOCX corpus files with typed formatting, table, code, seven placed images and ink", async () => {
  const files = [
    "01-basic-formatting.sdocx",
    "02-shapes-and-dot-calibration.sdocx",
    "03-image-placement.sdocx",
    "04-marker4-highlighter.sdocx",
  ];
  const documents: ImportDocument[] = [];
  for (const name of files) {
    const workspace = new ImportWorkspace(fixture(name));
    await workspace.index();
    try {
      const inputs = [];
      for (const file of workspace.paths(0).entries)
        inputs.push({ path: file.path, disk: await workspace.parserFile(file.path, file.version) });
      const items: ImportItem[] = [];
      await importer.run({
        inputs,
        outputDirectory: await workspace.parserDirectory(),
        checkpoint: () => undefined,
        progress: () => undefined,
        emit: async item => {
          items.push(item);
        },
        stage: (path, name) => workspace.registerParserAsset(path, name),
        locate: (paths, suffixes) => workspace.locateParserResource(paths, suffixes),
      });
      expect(items.filter(item => item.kind === "diagnostic" && item.severity === "error")).toEqual(
        []
      );
      const docs = items.filter((item): item is ImportDocument => item.kind === "document");
      expect(docs).toHaveLength(1);
      documents.push(docs[0]);
      for (const resource of docs[0].resources ?? []) {
        const xml = new TextDecoder().decode(
          await workspace.bytes(
            { kind: "source", path: resource.path },
            16 * 1024 * 1024,
            resource.version
          )
        );
        expect(xml.startsWith("<svg")).toBe(true);
        expect(xml.includes("<path")).toBe(true);
      }
    } finally {
      await workspace.close();
    }
  }
  const body = (index: number) =>
    "nodes" in documents[index].body ? documents[index].body.nodes : [];
  expect(nodes(body(0), "table")).toHaveLength(1);
  expect(nodes(body(0), "code-block")).toHaveLength(1);
  expect(nodes(body(0), "code-step")[0]).toMatchObject({
    code: 'fn main() {\n    println!("Markdown code fence");\n}',
  });
  expect(nodes(body(0), "formatted").some(leaf => leaf.bold === true)).toBe(true);
  expect(nodes(body(0), "formatted").some(leaf => leaf.underline === true)).toBe(true);
  expect(nodes(body(0), "numbered-list").length).toBeGreaterThan(0);
  expect(nodes(body(2), "inline-image")).toHaveLength(7);
  expect(documents[1].resources?.length).toBeGreaterThan(0);
  expect(documents[3].resources?.length).toBeGreaterThan(0);
  expect(documents.every(doc => typeof doc.metadata?.createdAt === "number")).toBe(true);
});

it("restores earlier overlapping styles when a later off-range ends and keeps source punctuation literal", () => {
  const result = convertSamsungText(
    {
      text: "abcdef",
      spans: [
        { type: SpanType.Bold, start: 0, end: 6, value: 1 },
        { type: SpanType.Bold, start: 2, end: 4, value: 0 },
        { type: SpanType.Italic, start: 1, end: 5, value: 1 },
      ],
      paragraphs: [],
      objects: [],
    },
    () => undefined,
    () => undefined,
    () => undefined
  );
  const leaves = nodes(result, "formatted").map(leaf => ({
    text: leaf.text,
    bold: leaf.bold === true,
    italic: leaf.italic === true,
  }));
  expect(leaves).toEqual([
    { text: "a", bold: true, italic: false },
    { text: "b", bold: true, italic: true },
    { text: "cd", bold: false, italic: true },
    { text: "e", bold: true, italic: true },
    { text: "f", bold: true, italic: false },
  ]);
  const literal = ":custom[原文] $$literal$$ **not a style**";
  expect(
    nodes(
      convertSamsungText(
        { text: literal, spans: [], paragraphs: [], objects: [] },
        () => undefined,
        () => undefined,
        () => undefined
      ),
      "formatted"
    )[0]
  ).toMatchObject({ text: literal });
});
