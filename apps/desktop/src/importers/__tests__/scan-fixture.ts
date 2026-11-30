import {
  ImporterRegistry,
  scanImportPlan,
  normalizeRelativePath,
  readImportText,
  type ImportPlanSource,
  type ImportSource,
  type ImporterDefinition,
} from "@tau/content-import";
import { importFromMarkdown } from "@/utils/markdown";
import { collectAssetUrls } from "@/utils/content-transfer/assets";
import { toAbsolutePath } from "@/utils/content-transfer/import";
import generic from "../generic.importer";
import obsidian from "../obsidian.importer";
import notion from "../notion.importer";
import logseq from "../logseq.importer";

export interface FixtureScanIo {
  pathExists(path: string): Promise<boolean>;
  getHomeDir(): Promise<string>;
  resolvePathFrom(base: string, path: string): Promise<string>;
}

export async function scanFixture(
  source: ImportPlanSource,
  io: FixtureScanIo,
  importerId?: string
) {
  const registry = new ImporterRegistry();
  const signal = new AbortController().signal;
  for (const definition of [generic, obsidian, notion, logseq])
    registry.register("tau", definition, signal);
  const reader: ImportSource = {
    name: source.name,
    kind: source.kind,
    markers: source.markers,
    async *files() {
      for (const path of source.files) yield { path, size: 0, version: "" };
    },
    async *read(path) {
      yield new TextEncoder().encode(await source.readText(path));
    },
    readText: (path, signal, budget) => readImportText(reader.read(path, signal), signal, budget),
    stage: async () => {
      throw new Error("Unexpected generated asset");
    },
  };
  const matches = await registry.detect(
    {
      name: source.name,
      kind: source.kind,
      markers: source.markers,
      paths: source.files,
      extensions: new Set(source.files.map(path => path.split(".").pop() || "")),
    },
    signal
  );
  const chosen = importerId
    ? registry.get(importerId.includes(":") ? importerId : `tau:${importerId}`)
    : (matches.find(match => match.match.confidence === "certain")?.importer ??
      registry.get("tau:generic"));
  return scanImportPlan({
    source,
    reader,
    registry,
    importerId: chosen.id,
    signal,
    normalize: async body => ({
      content: "markdown" in body ? importFromMarkdown(body.markdown, ["yaml"]) : body.nodes,
    }),
    collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
    async locateAsset(url, docPath) {
      const path = await toAbsolutePath(
        url,
        `${source.rootPath}/${docPath.split("/").slice(0, -1).join("/")}`,
        io
      );
      if (!(await io.pathExists(path))) return null;
      return { location: { kind: "disk", path }, fileName: path.split("/").pop() || "file" };
    },
  });
}

export async function detectFixture(source: ImportPlanSource): Promise<string> {
  const registry = new ImporterRegistry(),
    signal = new AbortController().signal;
  for (const definition of [generic, obsidian, notion, logseq] as ImporterDefinition[])
    registry.register("tau", definition, signal);
  const matches = await registry.detect(
    {
      name: source.name,
      kind: source.kind,
      markers: source.markers,
      paths: source.files,
      extensions: new Set(source.files.map(path => path.split(".").pop() || "")),
    },
    signal
  );
  return (
    matches.find(match => match.match.confidence === "certain")?.importer.id ?? "tau:generic"
  ).slice(4);
}

export { normalizeRelativePath };
