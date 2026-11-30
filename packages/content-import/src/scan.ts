import type { Descendant } from "slate";
import { validateContentImportMetadata } from "@tau/db-schema/content-import";
import type { ContentContractDictionary } from "@tau/db-schema/content-contracts";
import { IMPORT_TEXT_BUDGET, readImportReference } from "./stream.ts";
import type { ImportSource, ImportBody, ImportDiagnostic } from "./types.ts";
import type { ImporterRegistry } from "./registry.ts";
import type { ImportPlan, ImportPlanSource, PlanDoc, PlanTable, PlanAsset } from "./plan.ts";
import { readPlanDocument } from "./plan.ts";
import { buildPlanTree } from "./pipeline.ts";
import { ImportMetadataBudget, ImportMetadataLimit } from "./metadata-budget.ts";
import { assertImportMarkdownBudget } from "./structure-budget.ts";

export function normalizeRelativePath(path: string): string | null {
  const segments: string[] = [];
  for (const segment of path.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return null;
      segments.pop();
    } else segments.push(segment);
  }
  return segments.join("/");
}

export interface ScanImportOptions {
  source: ImportPlanSource;
  reader: ImportSource;
  signal: AbortSignal;
  registry: ImporterRegistry;
  importerId: string;
  onProgress?: (done: number, total: number) => void;
  normalize(
    body: ImportBody
  ): Promise<{ content: Descendant[]; contracts?: ContentContractDictionary }>;
  collectAssets(
    content: Descendant[],
    contracts?: ContentContractDictionary
  ): readonly { url: string }[];
  locateAsset?: (
    url: string,
    documentPath: string
  ) => Promise<Pick<PlanAsset, "location" | "fileName" | "version"> | null>;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
const decodedPath = (url: string) => {
  try {
    return decodeURIComponent(url.split(/[?#]/)[0]);
  } catch {
    return null;
  }
};
const validDiagnostic = (item: ImportDiagnostic) =>
  typeof item.message === "string" &&
  typeof item.code === "string" &&
  typeof item.sourceId === "string" &&
  (item.skipped === undefined || typeof item.skipped === "boolean") &&
  ["warning", "error"].includes(item.severity);
const localLink = (url: string, from: string, paths: ReadonlyMap<string, number>) => {
  const reference = readImportReference(url, "document");
  if (reference !== undefined) return paths.get(reference);
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return undefined;
  let path: string;
  try {
    path = decodeURIComponent(url.split(/[?#]/)[0]);
  } catch {
    return undefined;
  }
  if (!path) return undefined;
  const dir = from.split("/").slice(0, -1).join("/");
  for (const candidate of [normalizeRelativePath(`${dir}/${path}`), normalizeRelativePath(path)]) {
    if (candidate && paths.has(candidate)) return paths.get(candidate);
  }
  return undefined;
};

function linksOf(nodes: readonly unknown[]): string[] {
  const links = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const value = node as Record<string, unknown>;
    if (value.type === "link" && typeof value.url === "string") links.add(value.url);
    if (Array.isArray(value.children)) value.children.forEach(walk);
  };
  nodes.forEach(walk);
  return [...links];
}

export async function scanImportPlan(options: ScanImportOptions): Promise<ImportPlan> {
  const { source, reader, signal, onProgress } = options;
  const budget = new ImportMetadataBudget();
  if (source.files.length > 100000) throw new ImportMetadataLimit();
  for (const path of source.files) budget.add(path);
  const initialPaths = [...source.files];
  const paths = new Set(source.files);
  const versions = new Map(source.entries?.map(entry => [entry.path, entry.version]));
  let knownPaths = source.files.length,
    knownEntries = source.entries?.length ?? 0;
  const synchronizeSource = () => {
    while (knownPaths < source.files.length) {
      const path = source.files[knownPaths++];
      if (!paths.has(path)) {
        if (initialPaths.length >= 100000) throw new ImportMetadataLimit();
        budget.add(path);
        paths.add(path);
        initialPaths.push(path);
      }
    }
    const entries = source.entries ?? [];
    while (knownEntries < entries.length) {
      const file = entries[knownEntries++];
      versions.set(file.path, file.version);
    }
  };
  const plan: ImportPlan = {
    source,
    dialect: options.importerId,
    docs: [],
    tree: [],
    assets: new Map(),
    tables: [],
    otherFileCount: 0,
  };
  const identities = new Map<string, number>();
  const diagnostics: ImportDiagnostic[] = [];
  const tableRows = new Map<string, { table: PlanTable; rows: string[][]; page: number }>();
  let bufferedTable: string | undefined;
  let bufferedCharacters = 0;
  const flushTable = async (state: { table: PlanTable; rows: string[][]; page: number }) => {
    if (!state.rows.length) return;
    await source.snapshots.save(
      `${state.table.snapshotKey}:rows:${state.page++}`,
      JSON.stringify(state.rows)
    );
    state.rows = [];
    state.table.pageCount = state.page;
  };
  for await (const item of options.registry.scan(options.importerId, reader, {
    signal,
    progress: (done, total = 0) => onProgress?.(done, total),
  })) {
    signal.throwIfAborted();
    synchronizeSource();
    if (
      !item ||
      typeof item !== "object" ||
      !["document", "table", "table-row", "diagnostic"].includes(item.kind)
    )
      throw new Error("导入器返回了无效的产物");
    if (typeof item.sourceId !== "string" || !item.sourceId || item.sourceId.length > 4096)
      throw new Error("导入器返回了无效的来源身份");
    if (item.kind === "diagnostic") {
      if (!validDiagnostic(item)) throw new Error("导入器返回了无效的诊断");
      budget.add(item);
      diagnostics.push(item);
      continue;
    }
    if (item.kind === "table-row") {
      if (bufferedTable && bufferedTable !== item.sourceId) {
        const previous = tableRows.get(bufferedTable);
        if (previous) await flushTable(previous);
        bufferedCharacters = 0;
      }
      bufferedTable = item.sourceId;
      const state = tableRows.get(item.sourceId);
      if (!state) throw new Error("表格行缺少表头声明");
      if (
        !Array.isArray(item.cells) ||
        item.cells.length !== state.table.headers.length ||
        item.cells.some(cell => typeof cell !== "string")
      )
        throw new Error("表格行与表头不匹配");
      const row = [...item.cells];
      const characters = row.reduce((sum, cell) => sum + cell.length, 0);
      if (characters > IMPORT_TEXT_BUDGET) throw new Error("CSV 单行超过处理预算");
      bufferedCharacters += characters;
      state.table.rowCount = (state.table.rowCount ?? 0) + 1;
      state.rows.push(row);
      if (state.rows.length >= 128 || bufferedCharacters >= 256 * 1024) {
        await flushTable(state);
        bufferedCharacters = 0;
      }
      continue;
    }
    if (identities.has(item.sourceId) || tableRows.has(item.sourceId))
      throw new Error("导入器返回了重复的来源身份");
    if (!item.sourceId || typeof item.sourceId !== "string")
      throw new Error("导入器返回了无效的来源身份");
    if (item.kind === "table") {
      if (
        typeof item.title !== "string" ||
        !Array.isArray(item.headers) ||
        !item.headers.length ||
        item.headers.length > 10000 ||
        item.headers.some(header => typeof header !== "string") ||
        item.headers.join("").length > IMPORT_TEXT_BUDGET
      )
        throw new Error("导入器返回了无效的表头");
      const table: PlanTable = {
        path: item.sourceId,
        snapshotKey: `table:${plan.tables.length}`,
        title: item.title,
        headers: [...item.headers],
        rowCount: 0,
        pageCount: 0,
      };
      budget.add(table, 1);
      plan.tables.push(table);
      tableRows.set(item.sourceId, { table, rows: [], page: 0 });
      continue;
    }
    try {
      if (
        (item.parentSourceId !== undefined &&
          (typeof item.parentSourceId !== "string" ||
            !item.parentSourceId ||
            item.parentSourceId.length > 4096)) ||
        (item.folderName !== undefined && typeof item.folderName !== "string") ||
        (item.unresolvedLinks !== undefined &&
          (!Array.isArray(item.unresolvedLinks) ||
            item.unresolvedLinks.length > 10000 ||
            item.unresolvedLinks.some(link => typeof link !== "string"))) ||
        typeof item.title !== "string" ||
        !Array.isArray(item.folder) ||
        item.folder.length > 128 ||
        item.folder.some(
          segment =>
            typeof segment !== "string" ||
            !segment ||
            /[\\/]/.test(segment) ||
            segment === "." ||
            segment === ".."
        ) ||
        (item.tags !== undefined &&
          (!Array.isArray(item.tags) ||
            item.tags.length > 10000 ||
            item.tags.some(tag => typeof tag !== "string"))) ||
        !item.body ||
        typeof item.body !== "object" ||
        ("markdown" in item.body
          ? typeof item.body.markdown !== "string"
          : !Array.isArray(item.body.nodes))
      )
        throw new Error("导入器返回了无效的文档结构");
      if (
        item.diagnostics !== undefined &&
        (!Array.isArray(item.diagnostics) ||
          item.diagnostics.length > 10000 ||
          item.diagnostics.some(diagnostic => !validDiagnostic(diagnostic)))
      )
        throw new Error("导入器返回了无效的诊断");
      if ("markdown" in item.body && item.body.markdown.length > IMPORT_TEXT_BUDGET)
        throw new Error("正文超过单篇处理预算");
      if ("markdown" in item.body) assertImportMarkdownBudget(item.body.markdown);
      const metadata =
        item.metadata === undefined ? undefined : validateContentImportMetadata(item.metadata);
      if (
        item.resources !== undefined &&
        (!Array.isArray(item.resources) || item.resources.length > 10000)
      )
        throw new Error("导入资源声明超过预算");
      const resources = new Map<string, NonNullable<typeof item.resources>[number]>();
      for (const resource of item.resources ?? []) {
        if (
          !resource ||
          typeof resource.path !== "string" ||
          !resource.path ||
          resource.path.length > 4096 ||
          typeof resource.fileName !== "string" ||
          resource.fileName.length > 1024 ||
          typeof resource.version !== "string" ||
          resource.version.length > 1024
        )
          throw new Error("导入器返回了无效的资源声明");
        const previous = resources.get(resource.path);
        if (
          previous &&
          (previous.fileName !== resource.fileName || previous.version !== resource.version)
        )
          throw new Error("导入器返回了冲突的资源身份");
        resources.set(resource.path, resource);
      }
      const doc: PlanDoc = {
        parentSourceId: item.parentSourceId,
        snapshotKey: `document:${plan.docs.length}`,
        folderName: item.folderName,
        key: plan.docs.length,
        path: item.sourceId,
        title: item.title,
        folder: [...item.folder],
        sourceTags: [...(item.tags ?? [])],
        assetKeys: [],
        missingAssets: [],
        linkCount: 0,
        unresolvedLinks: [...(item.unresolvedLinks ?? [])],
        notes: item.diagnostics?.map(item => item.message) ?? [],
      };
      budget.add(doc, 1);
      let folderPath = "";
      for (const folder of doc.folder) {
        folderPath += "/" + folder;
        budget.add(folderPath);
      }
      const parsed = await options.normalize(item.body);
      if (JSON.stringify(parsed.content).length > IMPORT_TEXT_BUDGET)
        throw new Error("正文超过单篇处理预算");
      const assets: [string, string][] = [];
      for (const { url } of options.collectAssets(parsed.content, parsed.contracts)) {
        if (/^(https?:|data:|blob:)/i.test(url)) continue;
        const generated = readImportReference(url, "resource");
        if (generated && resources.has(generated)) paths.add(generated);
        const decoded = decodedPath(url);
        const path =
          generated ??
          (decoded === null
            ? null
            : normalizeRelativePath(`${doc.path.split("/").slice(0, -1).join("/")}/${decoded}`));
        const fromRoot = decoded === null ? null : normalizeRelativePath(decoded);
        const located =
          path && paths.has(path) ? path : fromRoot && paths.has(fromRoot) ? fromRoot : undefined;
        if (!located) {
          const external = await options.locateAsset?.(url, doc.path);
          if (external) {
            const key = `${external.location.kind}:${external.location.path}`;
            if (!plan.assets.has(key)) {
              budget.add({ key, ...external });
              plan.assets.set(key, { key, ...external });
            }
            assets.push([url, key]);
          } else {
            budget.add(url);
            doc.missingAssets.push(url);
          }
          continue;
        }
        const key = `source:${located}`;
        if (!plan.assets.has(key)) {
          const asset: PlanAsset = {
            key,
            location: { kind: "source", path: located },
            fileName: resources.get(located)?.fileName ?? (located.split("/").pop() || "file"),
            version: resources.get(located)?.version ?? versions.get(located),
          };
          budget.add(asset);
          plan.assets.set(key, asset);
        }
        assets.push([url, key]);
      }
      doc.assetKeys = [...new Set(assets.map(([, key]) => key))];
      budget.add(doc.assetKeys);
      await source.snapshots.save(
        doc.snapshotKey ?? doc.path,
        JSON.stringify({
          content: parsed.content,
          contracts: parsed.contracts,
          assets,
          links: [],
          metadata,
        })
      );
      identities.set(item.sourceId, doc.key);
      plan.docs.push(doc);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ImportMetadataLimit) throw error;
      const diagnostic: ImportDiagnostic = {
        sourceId: item.sourceId,
        code: "document-invalid",
        severity: "error",
        message: errorMessage(error),
      };
      budget.add(diagnostic);
      diagnostics.push(diagnostic);
    }
  }
  for (const state of tableRows.values()) await flushTable(state);
  for (const doc of plan.docs) {
    signal.throwIfAborted();
    const body = await readPlanDocument(plan, doc);
    const links: [string, number][] = [];
    for (const url of linksOf(body.content)) {
      const key = localLink(url, doc.path, identities);
      if (key !== undefined) links.push([url, key]);
      else if (
        readImportReference(url, "document") !== undefined ||
        /\.(md|markdown|html?)([?#]|$)/i.test(url)
      ) {
        budget.add(url);
        doc.unresolvedLinks.push(url);
      }
    }
    doc.linkCount = links.length;
    await source.snapshots.save(
      doc.snapshotKey ?? doc.path,
      JSON.stringify({ ...body, assets: [...body.assets], links })
    );
  }
  plan.tree = buildPlanTree(plan.docs);
  plan.diagnostics = diagnostics;
  plan.otherFileCount = initialPaths.filter(
    path => !identities.has(path) && !tableRows.has(path) && !plan.assets.has(`source:${path}`)
  ).length;
  return plan;
}
