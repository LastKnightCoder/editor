import { afterEach, expect, it } from "vitest";
import { resolve, join } from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  ImporterRegistry,
  scanImportPlan,
  readPlanDocument,
  runImport,
  type ImporterDefinition,
  type ImportPlan,
} from "@tau/content-import";
import { importFromMarkdown } from "@/utils/markdown";
import { collectAssetUrls, mapAssetUrls } from "@/utils/content-transfer/assets";
import enex from "../enex.importer";
import html from "../html.importer";
import textbundle from "../textbundle.importer";
import notion from "../notion.importer";
import text from "../text.importer";
import { openFixture } from "./source-fixture";

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of close.splice(0)) await dispose();
});
const fixture = (name: string) => resolve(__dirname, "fixtures/upstream", name);

it("refuses a small byte-sized TXT with excessive paragraph structure before constructing its native body", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-text-structure-")),
    path = join(directory, "lines.txt");
  await writeFile(path, "x\n".repeat(250_000));
  const opened = await openFixture(path);
  close.push(async () => {
    await opened.host.close();
    await rm(directory, { recursive: true, force: true });
  });
  const items = [];
  for await (const item of text.scan(opened.source, {
    signal: new AbortController().signal,
    progress: () => undefined,
  }))
    items.push(item);
  expect(items.some(item => item.kind === "document")).toBe(false);
  expect(
    items.some(
      item =>
        item.kind === "diagnostic" && item.severity === "error" && item.message.includes("段落")
    )
  ).toBe(true);
});
async function scan(name: string, importer: ImporterDefinition) {
  const opened = await openFixture(fixture(name));
  close.push(opened.host.close);
  const registry = new ImporterRegistry();
  registry.register("fixture", importer, new AbortController().signal);
  const plan = await scanImportPlan({
    source: opened.host,
    reader: opened.source,
    registry,
    importerId: `fixture:${importer.id}`,
    signal: new AbortController().signal,
    normalize: async body => ({
      content: "markdown" in body ? importFromMarkdown(body.markdown, ["yaml"]) : body.nodes,
    }),
    collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
  });
  return { ...opened, plan };
}

function nodesOf(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodesOf(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodesOf(node.children, type)];
}

async function bodies(plan: ImportPlan) {
  return Promise.all(plan.docs.map(doc => readPlanDocument(plan, doc)));
}

it("imports a published ENEX image export and writes only durable resource addresses", async () => {
  const { plan, workspace } = await scan("image-size.enex", enex);
  expect(plan.diagnostics).toEqual([]);
  expect(plan.docs.map(doc => doc.title)).toEqual(["One image placed at several sizes"]);
  expect(plan.assets.size).toBe(1);
  const asset = [...plan.assets.values()][0];
  const bytes = await workspace.bytes(asset.location, 1024);
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  let persisted: unknown;
  const result = await runImport(
    plan,
    {
      target: "article",
      projectTitle: "",
      selected: new Set([0]),
      useSourceTags: true,
      importTables: false,
    },
    {
      mapAssets: (nodes, mapper, contracts) =>
        mapAssetUrls(nodes, mapper, { uploaded: true, contracts }),
      upload: async () => "~/resources/imported.png",
      createArticle: async input => {
        persisted = JSON.parse(JSON.stringify(input.content));
        return { id: 1, contentId: 1 };
      },
      createCard: async () => {
        throw new Error("wrong target");
      },
      addProjectItem: async () => {
        throw new Error("wrong target");
      },
      createProject: async () => {
        throw new Error("wrong target");
      },
      createDatabaseStream: async () => {
        throw new Error("wrong target");
      },
      replaceContent: async () => {
        throw new Error("unexpected reference update");
      },
    }
  );
  expect(result.stopped).toBeUndefined();
  expect(JSON.stringify(persisted)).not.toContain("tau-import-");
  expect(JSON.stringify(persisted)).toContain("~/resources/imported.png");
});

it("retains code indentation and code punctuation from a published multi-note ENEX", async () => {
  const { plan } = await scan("code-block-indentation.enex", enex);
  const documents = await bodies(plan);
  expect(plan.docs.map(doc => doc.title)).toContain("Indented with non-breaking spaces");
  const code = documents.flatMap(doc => nodesOf(doc.content, "code-step"));
  expect(code.map(node => node.code).join("\n")).toContain("        return 1");
  expect(code.map(node => node.code).join("\n")).toContain("sed 's/_x_/*y*/'");
});

it("retains checked and unchecked tasks from both CSS checklists and en-todo elements", async () => {
  const { plan } = await scan("test-task-lists.enex", enex);
  const documents = await bodies(plan);
  const tasks = documents.flatMap(doc => nodesOf(doc.content, "check-list-item"));
  expect(tasks.filter(task => task.checked === true)).toHaveLength(4);
  expect(tasks.filter(task => task.checked === false)).toHaveLength(4);
});

it("retains all semantic cell contents in published HTML tables", async () => {
  const { plan } = await scan("tables.html", html);
  const documents = await bodies(plan);
  const content = JSON.stringify(documents);
  for (const text of [
    "The Dispossessed",
    "Piranesi",
    "A | in a title",
    "Kyoto",
    "Osaka",
    "Deer park.",
    "Go early.",
    "After the tables.",
  ])
    expect(content).toContain(text);
  expect(documents.flatMap(doc => nodesOf(doc.content, "table")).length).toBeGreaterThan(0);
});

it("imports a published TextPack together with its resources", async () => {
  const { plan } = await scan("example.textpack", textbundle);
  expect(plan.docs.length).toBeGreaterThan(0);
  expect(plan.docs.flatMap(doc => doc.missingAssets)).toEqual([]);
  expect((await bodies(plan)).some(body => body.content.length > 0)).toBe(true);
});

it("retains cell contents from an actual Evernote table", async () => {
  const { plan } = await scan("test-table.enex", enex);
  const content = JSON.stringify(await bodies(plan));
  for (const cell of ["c1r1", "c2r1", "c3r1", "c1r2", "c2r2", "C3r2"])
    expect(content).toContain(cell);
});

it("preserves multi-dot resource names from an actual ENEX export", async () => {
  const { plan } = await scan("test-file-with-many-dots.enex", enex);
  expect(plan.docs.flatMap(doc => doc.missingAssets)).toEqual([]);
  expect([...plan.assets.values()].some(asset => asset.fileName.split(".").length > 2)).toBe(true);
});

it("reports a nested Notion archive instead of silently treating it as empty", async () => {
  await expect(scan("notion-testspace.zip", notion)).rejects.toThrow("先解压外层");
});

it("keeps remote media references from a published HTML export", async () => {
  const { plan } = await scan("embeds.html", html);
  const content = JSON.stringify(await bodies(plan));
  expect(content).toContain("Example.png");
  expect(content).toContain("Example_sound_file_in_Ogg_Vorbis_format.ogg");
  expect(content).toContain("Illusion_movie.ogv");
});
