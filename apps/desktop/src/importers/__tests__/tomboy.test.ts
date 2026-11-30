import { afterEach, expect, it } from "vitest";
import { resolve } from "node:path";
import { ImporterRegistry, readPlanDocument, scanImportPlan } from "@tau/content-import";
import { openFixture } from "./source-fixture";
import { convertTomboy, parseTomboy } from "../tomboy";
import tomboy from "../tomboy.importer";

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of close.splice(0)) await dispose();
});
function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}
async function fixture() {
  const opened = await openFixture(resolve(__dirname, "fixtures/upstream/tomboy"));
  close.push(opened.host.close);
  const registry = new ImporterRegistry(),
    signal = new AbortController().signal;
  registry.register("fixture", tomboy, signal);
  return scanImportPlan({
    source: opened.host,
    reader: opened.source,
    registry,
    importerId: "fixture:tomboy",
    signal,
    normalize: async body => {
      if (!("nodes" in body)) throw new Error("Expected native Tomboy body");
      return { content: body.nodes };
    },
    collectAssets: () => [],
  });
}

it("imports original Tomboy XML with nested formatting, headings, lists and source dates", async () => {
  const plan = await fixture();
  expect(plan.docs).toHaveLength(12);
  expect(plan.diagnostics?.filter(item => item.severity === "error")).toEqual([]);
  const body = async (title: string) => {
    const note = plan.docs.find(doc => doc.title === title);
    if (!note) throw new Error(title);
    return readPlanDocument(plan, note);
  };
  const formatted = await body("Formatierter Text");
  const combined = nodes(formatted.content, "formatted").find(
    node => node.text === "Kombinationen"
  );
  expect(combined).toMatchObject({
    bold: true,
    italic: true,
    strikethrough: true,
    code: true,
    highlight: "yellow",
  });
  expect(nodes((await body("Überschriften")).content, "header").map(node => node.level)).toEqual(
    expect.arrayContaining([2, 3])
  );
  const list = await body("Aufzählung");
  const depth = (node: unknown, level = 0): number =>
    !node || typeof node !== "object"
      ? level
      : Array.isArray(node)
        ? Math.max(level, ...node.map(child => depth(child, level)))
        : depth(
            (node as Record<string, unknown>).children,
            level + ((node as Record<string, unknown>).type === "bulleted-list" ? 1 : 0)
          );
  expect(depth(list.content)).toBe(3);
  expect((await body("Unerlaubte Zeichen")).metadata?.createdAt).toBe(
    Date.UTC(2025, 8, 10, 21, 11, 41, 964)
  );
  expect(plan.docs.find(doc => doc.title.startsWith("ZugFerd"))?.sourceTags).toContain("odoo");
  expect(plan.docs.find(doc => doc.title === "Neue Notizbuchvorlage")?.sourceTags).toContain(
    "template"
  );
});

it("resolves original internal note titles including punctuation while keeping text examples literal", async () => {
  const plan = await fixture();
  const linked = plan.docs.find(note => note.title === "Notiz mit internem Link");
  if (!linked) throw new Error("Missing note");
  expect(linked.linkCount).toBe(2);
  expect(linked.unresolvedLinks).toEqual([]);
  const literal = plan.docs.find(note => note.title === "Unerlaubte Zeichen")!;
  const body = await readPlanDocument(plan, literal);
  expect(JSON.stringify(body.content)).toContain("**schreiben**");
  expect(
    nodes(body.content, "formatted").some(node => node.bold === true || node.code === true)
  ).toBe(false);
  expect(plan.docs.some(doc => doc.title === "Böse Zeichen im Titel #1")).toBe(true);
});

it("rejects malformed XML and entity declarations and preserves unsupported formatting text", () => {
  for (const xml of [
    "<note><title>unfinished",
    '<!DOCTYPE note [<!ENTITY x "example">]><note/>',
    '<note xmlns="unrelated"><title>Wrong source</title></note>',
  ])
    expect(() => parseTomboy(xml)).toThrow();
  const note = parseTomboy(
    '<note xmlns="http://beatniksoftware.com/tomboy" xmlns:link="http://beatniksoftware.com/tomboy/link"><title>Source</title><text><note-content>Source\n\n:::file-attachment{filePath="file:///private.txt"}\n<link:internal>Missing target</link:internal><unknown>保留文字</unknown></note-content></text></note>'
  );
  const result = convertTomboy(note, "note", () => null);
  expect(nodes(result.content, "file-attachment")).toEqual([]);
  expect(nodes(result.content, "link")).toEqual([]);
  expect(JSON.stringify(result.content)).toContain("保留文字");
  expect(result.diagnostics.map(item => item.code)).toEqual(
    expect.arrayContaining(["tomboy-link", "tomboy-element"])
  );
});
