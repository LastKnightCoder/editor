import {
  scanImportPlan,
  readImportSample,
  type ImportSource,
  type ImportPlan,
} from "@tau/content-import";
import { ensureNewContentTaskIds } from "@/utils/content-task-ids";
import { assertContentNodes } from "@tau/plugins/content-input";
import { desktopImporters } from "@/app/plugins/importers";
import { prepareImporters } from "./content-importers";
import { prepareContentMarkdown, prepareNewContent } from "./editorKit";
import { collectAssetUrls } from "@/utils/content-transfer/assets";
import { pathExists } from "@/commands/file";
import { toAbsolutePath } from "@/utils/content-transfer/import";
import { invoke } from "@/electron";
import type { TransferSource } from "@/utils/content-transfer/source";

export interface ImportFormatCandidate {
  id: string;
  name: string;
  owner: string;
  reason?: string;
}

/** 多个导入器都确定匹配：交给用户选择，不猜测 */
export class ImportFormatAmbiguous extends Error {
  constructor(readonly candidates: ImportFormatCandidate[]) {
    super("有多个格式匹配此来源，请选择导入格式");
  }
}

export async function scanRegisteredImport(
  source: TransferSource,
  reader: ImportSource,
  signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
  importerId?: string
): Promise<ImportPlan> {
  await prepareImporters();
  signal.throwIfAborted();
  const initialPaths = [...source.files];
  const extensions = new Set(initialPaths.map(path => path.split(".").pop()?.toLowerCase() || ""));
  const matches = await desktopImporters.detect(
    {
      name: source.name,
      kind: source.kind,
      markers: source.markers,
      paths: initialPaths,
      readSample: (path, signal) => readImportSample(reader.read(path, signal), signal),
      archiveEntries: reader.archiveEntries
        ? (path, signal) => reader.archiveEntries!(path, signal)
        : undefined,
      extensions,
    },
    signal
  );
  const certain = matches.filter(match => match.match.confidence === "certain");
  const requested = importerId
    ? importerId.includes(":")
      ? importerId
      : `tau:${importerId}`
    : undefined;
  const chosen = requested
    ? desktopImporters.get(requested)
    : certain.length === 1
      ? certain[0].importer
      : certain.length > 1
        ? undefined
        : (matches.find(match => match.importer.id === "tau:generic")?.importer ??
          matches[0]?.importer);
  if (!chosen) {
    if (certain.length > 1)
      throw new ImportFormatAmbiguous(
        certain.map(({ importer, match }) => ({
          id: importer.id,
          name: importer.name,
          owner: importer.owner,
          reason: match.reason,
        }))
      );
    throw new Error("没有可用的导入器，请安装或启用对应插件");
  }
  const processor = await prepareContentMarkdown({});
  const plan = await scanImportPlan({
    source,
    reader,
    signal,
    onProgress,
    registry: desktopImporters,
    importerId: chosen.id,
    async normalize(body) {
      const document =
        "markdown" in body
          ? await processor.importDocument(body.markdown, ["yaml"])
          : await prepareNewContent(body.nodes, body.contracts);
      assertContentNodes(document.content);
      ensureNewContentTaskIds(document.content);
      return document;
    },
    collectAssets: (content, contracts) => collectAssetUrls(content, undefined, contracts),
    locateAsset:
      chosen.owner === "tau"
        ? async (url, docPath) => {
            if (/^tau-import-/i.test(url) || source.kind === "zip") return null;
            if (!["tau:generic", "tau:obsidian", "tau:logseq", "tau:notion"].includes(chosen.id))
              return invoke<{
                location: { kind: "disk"; path: string };
                fileName: string;
                version: string;
              } | null>("import:relative-resource", source.session, docPath, url);
            const base =
              source.kind === "files"
                ? await invoke<string>("import:directory", source.session, docPath)
                : `${source.rootPath}/${docPath.split("/").slice(0, -1).join("/")}`;
            const path = await toAbsolutePath(url, base, await import("@/commands/file"));
            if (!(await pathExists(path))) return null;
            return {
              location: { kind: "disk", path },
              fileName: path.split(/[\\/]/).pop() || "file",
              version: await invoke<string>("import:disk-version", source.session, path),
            };
          }
        : undefined,
  });
  if (chosen.id === "tau:airtable-api" || chosen.id === "tau:notion-api") plan.otherFileCount = 0;
  return plan;
}
