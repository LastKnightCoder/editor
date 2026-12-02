import { expect, it } from "vitest";
import { ImporterRegistry } from "../registry.ts";
import { scanImportPlan } from "../scan.ts";
import { readPlanDocument } from "../plan.ts";
import type { ImportItem, ImportSource, ImportBody } from "../types.ts";
import type { ImportPlanSource } from "../plan.ts";
import { isSkippedImportDiagnostic } from "../diagnostics.ts";
import { runImport, type ImportDeps } from "../pipeline.ts";

function scan(items: unknown[]) {
  const snapshots = new Map<string, string>();
  const source: ImportPlanSource = {
    session: "fixture",
    kind: "files",
    name: "notes",
    rootPath: "/notes",
    files: [],
    markers: [],
    has: () => false,
    readText: async () => {
      throw new Error("unexpected read");
    },
    close: async () => undefined,
    snapshots: {
      save: async (key, body) => {
        snapshots.set(key, body);
      },
      load: async key => {
        const body = snapshots.get(key);
        if (body === undefined) throw new Error("missing snapshot");
        return body;
      },
    },
  };
  const reader: ImportSource = {
    name: source.name,
    kind: source.kind,
    markers: [],
    async *files() {
      yield* [];
    },
    async *read() {
      yield* [];
    },
    readText: source.readText,
    stage: async () => {
      throw new Error("unexpected resource");
    },
  };
  const registry = new ImporterRegistry();
  registry.register(
    "fixture",
    {
      id: "notes",
      name: "Notes",
      extensions: [],
      detect: () => null,
      async *scan() {
        yield* items as ImportItem[];
      },
    },
    new AbortController().signal
  );
  return scanImportPlan({
    source,
    reader,
    registry,
    importerId: "fixture:notes",
    signal: new AbortController().signal,
    normalize: async (body: ImportBody) => ({
      content:
        "nodes" in body
          ? body.nodes
          : [{ type: "paragraph", children: [{ type: "formatted", text: body.markdown }] }],
    }),
    collectAssets: nodes =>
      nodes.flatMap(node =>
        "url" in node && typeof node.url === "string" ? [{ url: node.url }] : []
      ),
  });
}
const document = (sourceId: string) => ({
  kind: "document",
  sourceId,
  title: sourceId,
  folder: [],
  body: { markdown: "正文🙂" },
});

it("keeps a readable document when its resource path has invalid URL encoding", async () => {
  const plan = await scan([
    {
      ...document("one"),
      body: {
        nodes: [
          { type: "image", url: "%not-encoded.png", children: [{ type: "formatted", text: "图" }] },
        ],
      },
    },
  ]);
  expect(plan.docs.map(doc => doc.path)).toEqual(["one"]);
  expect(plan.docs[0].missingAssets).toEqual(["%not-encoded.png"]);
  expect(JSON.stringify((await readPlanDocument(plan, plan.docs[0])).content)).toContain("图");
});

it("rejects duplicate source identities across document and table records", async () => {
  await expect(
    scan([document("same"), { kind: "table", sourceId: "same", title: "表", headers: ["列"] }])
  ).rejects.toThrow("重复");
});

it("stops an unbounded diagnostic stream instead of retaining warnings until the renderer runs out of memory", async () => {
  const message = "来源说明".repeat(1024);
  const warnings = Array.from({ length: 10000 }, (_, index) => ({
    kind: "diagnostic",
    sourceId: String(index),
    code: "source-warning",
    severity: "warning",
    message,
  }));
  await expect(scan(warnings)).rejects.toThrow("元信息超过容量预算");
});

it("refuses small structure-dense Markdown before parsing while retaining large literal fenced code", async () => {
  const content = "[]**|".repeat(20000);
  const plan = await scan([
    { ...document("dense"), body: { markdown: content } },
    { ...document("literal"), body: { markdown: "```text\n" + content + "\n```" } },
    { ...document("deep"), body: { markdown: "> ".repeat(65) + "too deep" } },
  ]);
  expect(plan.docs.map(doc => doc.path)).toEqual(["literal"]);
  expect(
    plan.diagnostics?.filter(item => item.severity === "error").map(item => item.sourceId)
  ).toEqual(["dense", "deep"]);
  expect((await readPlanDocument(plan, plan.docs[0])).content).toMatchObject([
    { children: [{ text: "```text\n" + content + "\n```" }] },
  ]);
});

it("reports malformed document structure and refuses malformed table row contracts", async () => {
  const plan = await scan([{ ...document("invalid"), folder: [".."] }, document("valid")]);
  expect(plan.docs.map(doc => doc.path)).toEqual(["valid"]);
  expect(plan.diagnostics).toMatchObject([{ sourceId: "invalid", severity: "error" }]);
  await expect(
    scan([
      { kind: "table", sourceId: "table", title: "表", headers: ["一", "二"] },
      { kind: "table-row", sourceId: "table", cells: ["缺列"] },
    ])
  ).rejects.toThrow("不匹配");
});

it("preserves an explicit source omission independently of warning severity", async () => {
  const plan = await scan([
    {
      kind: "diagnostic",
      sourceId: "locked",
      code: "protected",
      severity: "warning",
      skipped: true,
      message: "Source note omitted",
    },
    {
      kind: "diagnostic",
      sourceId: "package",
      code: "notice",
      severity: "warning",
      message: "Source information",
    },
    document("readable"),
  ]);
  expect(plan.docs.map(doc => doc.path)).toEqual(["readable"]);
  expect(plan.diagnostics?.filter(isSkippedImportDiagnostic).map(item => item.sourceId)).toEqual([
    "locked",
  ]);
  const unexpectedWrite = async () => {
    throw new Error("Diagnostic-only selection must not write");
  };
  const deps: ImportDeps = {
    mapAssets: content => content,
    upload: unexpectedWrite,
    createProject: unexpectedWrite,
    addProjectItem: unexpectedWrite,
    createArticle: unexpectedWrite,
    createCard: unexpectedWrite,
    replaceContent: unexpectedWrite,
    createDatabaseStream: unexpectedWrite,
  };
  const result = await runImport(
    plan,
    {
      target: "article",
      projectTitle: "",
      selected: new Set(),
      useSourceTags: false,
      importTables: false,
    },
    deps
  );
  expect(result.issues.map(item => [item.path, item.kind])).toEqual([
    ["locked", "skipped"],
    ["package", "conversion"],
  ]);
  expect(result.stopped).toBeUndefined();
  await expect(
    scan([
      {
        kind: "diagnostic",
        sourceId: "invalid",
        code: "invalid",
        severity: "warning",
        skipped: "yes",
        message: "Invalid declaration",
      },
    ])
  ).rejects.toThrow("无效的诊断");
});
