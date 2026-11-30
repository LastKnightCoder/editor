import { afterEach, expect, it } from "vitest";
import { resolve } from "node:path";
import {
  ImporterRegistry,
  readImportSample,
  readPlanDocument,
  scanImportPlan,
} from "@tau/content-import";
import { importFromMarkdown } from "@/utils/markdown";
import { collectAssetUrls } from "@/utils/content-transfer/assets";
import keep from "../keep.importer";
import { convertKeep } from "../keep";
import { openFixture } from "./source-fixture";
const disposers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of disposers.splice(0)) await close();
});
async function fixture() {
  const opened = await openFixture(resolve(__dirname, "fixtures/upstream/keep"));
  disposers.push(opened.host.close);
  const registry = new ImporterRegistry();
  registry.register("fixture", keep, new AbortController().signal);
  const signal = new AbortController().signal;
  const matches = await registry.detect(
    {
      name: opened.source.name,
      kind: opened.source.kind,
      markers: [],
      paths: opened.host.files,
      extensions: new Set(["json"]),
      readSample: (path, signal) => readImportSample(opened.source.read(path, signal), signal),
    },
    signal
  );
  const plan = await scanImportPlan({
    source: opened.host,
    reader: opened.source,
    registry,
    importerId: "fixture:google-keep",
    signal,
    normalize: async body => ({
      content: "markdown" in body ? importFromMarkdown(body.markdown, ["yaml"]) : body.nodes,
    }),
    collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
  });
  return { plan, matches };
}
function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(item => nodes(item, type));
  const item = value as Record<string, unknown>;
  return [...(item.type === type ? [item] : []), ...nodes(item.children, type)];
}
it("recognizes real Keep exports, retains archived notes, and reports trashed and malformed records", async () => {
  const { plan, matches } = await fixture();
  expect(matches[0].match.confidence).toBe("certain");
  expect(plan.docs.some(doc => doc.title === "Archived note")).toBe(true);
  expect(plan.docs.some(doc => doc.title === "Deleted note")).toBe(false);
  expect(
    plan.diagnostics
      ?.filter(item => item.severity === "error")
      .map(item => item.sourceId)
      .sort()
  ).toEqual(["broken-json-note.json", "invalid-keep-json-note.json"]);
  expect(plan.diagnostics?.find(item => item.code === "keep-trashed")?.sourceId).toBe(
    "notes/Deleted note.json"
  );
  expect(plan.diagnostics?.find(item => item.code === "keep-trashed")?.skipped).toBe(true);
});
it("retains rich text, checklist states, labels and original dates", async () => {
  const { plan } = await fixture();
  const byTitle = async (title: string) => {
    const doc = plan.docs.find(doc => doc.title === title);
    if (!doc) throw new Error(title);
    return { ...doc, ...(await readPlanDocument(plan, doc)) };
  };
  const rich = await byTitle("Rich text note");
  expect(nodes(rich.content, "header").length).toBeGreaterThan(0);
  expect(JSON.stringify(rich.content)).toContain('"bold":true');
  expect(JSON.stringify(rich.content)).toContain('"italic":true');
  expect(nodes(rich.content, "underline").length).toBeGreaterThan(0);
  expect(JSON.stringify(rich.content)).not.toContain("TAUKEEP");
  expect(rich.metadata).toMatchObject({
    createdAt: 1763069900000,
    updatedAt: 1763069966429,
    properties: { color: "DEFAULT", labels: [{ name: "Rich" }] },
  });
  const tasks = nodes((await byTitle("Rich checklist note")).content, "check-list-item");
  expect(tasks.map(task => task.checked)).toEqual([false, true]);
  const labelled = await byTitle("Labelled note");
  expect(labelled.sourceTags).toContain("label with spaces");
  expect(labelled.sourceTags).toContain("Underscored_Label");
  expect(nodes((await byTitle("Annotated note")).content, "link").map(node => node.url)).toContain(
    "https://www.icann.org/compliance/complaint"
  );
});
it("does not read traversal paths and preserves plaintext punctuation", () => {
  const result = convertKeep(
    {
      title: "字面正文",
      createdTimestampUsec: 1000000,
      userEditedTimestampUsec: 2000000,
      textContent: "# 标题\n* 列表\n[x] 原文",
      attachments: [{ filePath: "../../secret.png", mimetype: "image/png" }],
    },
    "one.json",
    { kind: "files" },
    new Set(["one.json"])
  );
  if (!("kind" in result)) throw new Error("not a document");
  const content =
    "markdown" in result.body ? importFromMarkdown(result.body.markdown) : result.body.nodes;
  expect(nodes(content, "header")).toEqual([]);
  expect(nodes(content, "list")).toEqual([]);
  expect(JSON.stringify(content)).toContain("# 标题");
  expect(result.diagnostics).toMatchObject([{ code: "keep-resource-path" }]);
});

it("keeps empty lines and directive-looking source text literal in bodies and checklist items", () => {
  const literal =
    '# heading\n\n\n:::file-attachment{filePath="file:///private.txt"}\n:::\n:underline[原文]';
  const result = convertKeep(
    {
      title: "原样",
      createdTimestampUsec: 1000000,
      userEditedTimestampUsec: 2000000,
      textContent: literal,
      listContent: [{ text: literal, isChecked: true }],
    },
    "note.json",
    { kind: "files" },
    new Set()
  );
  if (!("kind" in result) || !("nodes" in result.body)) throw new Error("not a native document");
  expect(nodes(result.body.nodes, "file-attachment")).toEqual([]);
  expect(nodes(result.body.nodes, "underline")).toEqual([]);
  const paragraphs = nodes(result.body.nodes, "paragraph");
  const text = (node: unknown): string =>
    !node || typeof node !== "object"
      ? ""
      : Array.isArray(node)
        ? node.map(text).join("")
        : "text" in node
          ? String(node.text)
          : "children" in node
            ? text(node.children)
            : "";
  expect(paragraphs.slice(0, 6).map(text).join("\n")).toBe(literal);
  expect(nodes(result.body.nodes, "check-list-item").map(node => node.checked)).toEqual([true]);
});

it("keeps rich-text directive examples and hostile attachment names as data", () => {
  const name = 'file"}\n:::file-attachment{filePath="file:///private.txt"}.pdf';
  const result = convertKeep(
    {
      title: "示例",
      createdTimestampUsec: 1000000,
      userEditedTimestampUsec: 2000000,
      textContentHtml:
        '<p><b>:file-attachment{filePath="file:///private.txt"}</b></p><p><u>下划线</u></p>',
      attachments: [{ filePath: name, mimetype: "application/pdf" }],
    },
    "note.json",
    { kind: "files" },
    new Set([name])
  );
  if (!("kind" in result) || !("nodes" in result.body)) throw new Error("not a native document");
  const files = nodes(result.body.nodes, "file-attachment");
  expect(files).toHaveLength(1);
  expect(files[0].fileName).toBe(name.split("/").pop());
  expect(nodes(result.body.nodes, "underline")).toHaveLength(1);
  expect(JSON.stringify(result.body.nodes)).toContain(":file-attachment");
});

it("rejects pathological structure before expanding a huge DOM or checklist", () => {
  const base = {
    title: "负载边界",
    createdTimestampUsec: 1000000,
    userEditedTimestampUsec: 2000000,
  };
  expect(() =>
    convertKeep(
      { ...base, textContentHtml: "<p></p>".repeat(100000) },
      "note.json",
      { kind: "files" },
      new Set()
    )
  ).toThrow("预算");
  expect(() =>
    convertKeep(
      {
        ...base,
        listContent: Array.from({ length: 100000 }, () => ({ text: "任务", isChecked: false })),
      },
      "note.json",
      { kind: "files" },
      new Set()
    )
  ).toThrow("预算");
});

it("round-trips literal punctuation and private-use characters in rich text without changing link destinations", () => {
  const literal = "Price $5 and $10 :underline[example] \uE000\uE001\uE0020",
    url = "https://example.test/\uE000\uE0020";
  const result = convertKeep(
    {
      title: "Literal",
      createdTimestampUsec: 1000000,
      userEditedTimestampUsec: 2000000,
      textContentHtml: `<p>${literal}</p><p><a href="${url}">link</a></p>`,
    },
    "note.json",
    { kind: "files" },
    new Set()
  );
  if (!("kind" in result) || !("nodes" in result.body)) throw new Error("Expected body");
  expect(nodes(result.body.nodes, "formatted").map(node => node.text)).toContain(literal);
  expect(nodes(result.body.nodes, "inline-math")).toEqual([]);
  expect(decodeURI(String(nodes(result.body.nodes, "link")[0].url))).toBe(url);
});
