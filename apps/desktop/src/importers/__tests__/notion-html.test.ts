import { afterEach, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  ImporterRegistry,
  readImportSample,
  readPlanDocument,
  scanImportPlan,
} from "@tau/content-import";
import { collectAssetUrls } from "@/utils/content-transfer/assets";
import { openFixture } from "./source-fixture";
import notion from "../notion-html.importer";
import html from "../html.importer";
import { convertNotionHtml, readNotionHtml } from "../notion-html";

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
  const opened = await openFixture(resolve(__dirname, "fixtures/upstream/notion-testspace.zip"));
  close.push(opened.host.close);
  const registry = new ImporterRegistry(),
    signal = new AbortController().signal;
  registry.register("fixture", notion, signal);
  registry.register("fixture", html, signal);
  const matches = await registry.detect(
    {
      name: opened.source.name,
      kind: opened.source.kind,
      markers: opened.source.markers,
      paths: [...opened.host.files],
      extensions: new Set(["zip"]),
      readSample: (path, signal) => readImportSample(opened.source.read(path, signal), signal),
      archiveEntries: (path, signal) => opened.source.archiveEntries!(path, signal),
    },
    signal
  );
  const plan = await scanImportPlan({
    source: opened.host,
    reader: opened.source,
    registry,
    importerId: "fixture:notion-html",
    signal,
    normalize: async body => {
      if (!("nodes" in body)) throw new Error("Expected native body");
      return { content: body.nodes };
    },
    collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
  });
  return { ...opened, plan, matches };
}

it("detects and imports the real nested Notion HTML export with five encoded attachment names", async () => {
  const { plan, matches, workspace } = await fixture();
  expect(
    matches.filter(match => match.match.confidence === "certain").map(match => match.importer.id)
  ).toEqual(["fixture:notion-html"]);
  expect(plan.docs.map(doc => doc.title).sort()).toEqual([
    "Attachment Tests",
    "Block Reference",
    "Formatting Tests",
    "Notion-Testspace",
  ]);
  expect(plan.diagnostics?.filter(diagnostic => diagnostic.severity === "error")).toEqual([]);
  expect(plan.assets.size).toBe(5);
  expect(plan.docs.flatMap(doc => doc.missingAssets)).toEqual([]);
  const attachments = plan.docs.find(doc => doc.title === "Attachment Tests")!;
  const body = await readPlanDocument(plan, attachments),
    files = nodes(body.content, "file-attachment");
  expect(files).toHaveLength(5);
  expect(files.map(file => file.fileName)).toEqual(
    expect.arrayContaining([
      "кошки-самые-лучшие.jpg",
      "οι-γατες-ειναι-οι-καλυτερες.jpg",
      "name-with-percents-%00%63%00%61%00%74.jpg",
    ])
  );
  for (const asset of plan.assets.values()) {
    const reader = await workspace.openReader(asset.location, asset.version);
    let size = 0;
    for (;;) {
      const chunk = await workspace.readChunk(reader);
      if (!chunk) break;
      size += chunk.length;
    }
    expect(size).toBeGreaterThan(0);
  }
  expect(plan.docs.every(doc => doc.folder.every(part => !part.startsWith("@archives")))).toBe(
    true
  );
});

it("retains the actual complex callouts, code, equations, task state and source page links", async () => {
  const { plan } = await fixture();
  const body = async (title: string) =>
    readPlanDocument(
      plan,
      plan.docs.find(doc => doc.title === title)!
    );
  const blocks = await body("Block Reference"),
    formatting = await body("Formatting Tests");
  expect(nodes(blocks.content, "check-list-item").map(node => node.checked)).toEqual([false]);
  expect(nodes(blocks.content, "callout").length).toBeGreaterThanOrEqual(5);
  expect(nodes(blocks.content, "block-math")).toHaveLength(1);
  expect(nodes(formatting.content, "block-math")).toHaveLength(12);
  expect(nodes(formatting.content, "inline-math")).toHaveLength(10);
  expect(
    nodes(formatting.content, "block-math").some(node =>
      String(node.tex).includes("Internal Links")
    )
  ).toBe(false);
  expect(
    nodes(formatting.content, "header").some(node =>
      JSON.stringify(node.children).includes("Internal Links")
    )
  ).toBe(true);
  expect(nodes(blocks.content, "block-math").some(node => String(node.tex).includes("theta"))).toBe(
    true
  );
  expect(
    nodes(formatting.content, "block-math").some(node => String(node.tex).includes("cases"))
  ).toBe(true);
  expect(
    nodes(formatting.content, "formatted").some(
      node => node.highlight === "yellow" && node.color === "pink"
    )
  ).toBe(true);
  expect(JSON.stringify(formatting.content)).not.toContain("TAUIMPORT");
  expect(plan.docs.find(doc => doc.title === "Notion-Testspace")?.linkCount).toBe(3);
  expect((await body("Notion-Testspace")).metadata?.properties?.notionId).toBe(
    "1590080aa5a3802488c2e857dea7aa7d"
  );
});

it("preserves literal directive examples, property names and tags while reporting missing page links", () => {
  const path = "Page 11111111111111111111111111111111.html";
  const source = `<article class="page" id="11111111-1111-1111-1111-111111111111"><header><h1 class="page-title">Page</h1><table class="properties"><tbody><tr><th>Tags</th><td><span class="selected-value">tag with spaces</span></td></tr><tr><th>__proto__</th><td>原样字段</td></tr></tbody></table></header><div class="page-body"><p>:file-attachment{filePath="file:///private.txt"}</p><p><a href="Missing 22222222222222222222222222222222.html">Missing</a></p><ul class="to-do-list"><li><div class="checkbox checkbox-on"></div>完成</li></ul></div></article>`;
  const parsed = readNotionHtml(source, path);
  if (!parsed) throw new Error("Missing page");
  const result = convertNotionHtml(parsed, path, new Set([path]), new Set([path]), new Map());
  if (!("nodes" in result.body)) throw new Error("Expected body");
  expect(nodes(result.body.nodes, "file-attachment")).toEqual([]);
  expect(nodes(result.body.nodes, "check-list-item").map(node => node.checked)).toEqual([true]);
  expect(result.tags).toContain("tag with spaces");
  expect(result.metadata?.properties).toMatchObject({ properties: { ["__proto__"]: "原样字段" } });
  expect(result.diagnostics?.some(diagnostic => diagnostic.code === "notion-link")).toBe(true);
});
