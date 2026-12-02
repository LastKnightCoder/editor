import { defineImporter, type ImportFile, type ImportDiagnostic } from "@tau/content-import";
import { readNotionHtml, convertNotionHtml, notionHtmlPath, notionHtmlSample } from "./notion-html";
import { scanCsv } from "./markdown";
import { stripNotionId } from "@/utils/content-transfer/dialects";

const exportedArchive = (path: string) => /(^|\/)Export-[0-9a-f-]+(?:-Part-\d+)?\.zip$/i.test(path);
export default defineImporter({
  id: "notion-html",
  name: "Notion HTML",
  extensions: ["html", "htm", "zip", "csv"],
  async detect(probe, signal) {
    if (probe.paths.some(notionHtmlPath)) return { confidence: "certain" };
    if (probe.archiveEntries)
      for (const path of probe.paths.filter(exportedArchive)) {
        for await (const file of probe.archiveEntries(path, signal))
          if (notionHtmlPath(file.path)) return { confidence: "certain" };
      }
    if (probe.readSample)
      for (const path of probe.paths.filter(path => /\.html?$/i.test(path)).slice(0, 3)) {
        const sample = await probe.readSample(path, signal);
        if (notionHtmlSample(sample)) return { confidence: "certain" };
      }
    return null;
  },
  async *scan(source, context) {
    const files = new Map<string, ImportFile>(),
      diagnostics: ImportDiagnostic[] = [];
    for await (const file of source.files(context.signal)) files.set(file.path, file);
    const queue = [...files.keys()].filter(exportedArchive),
      visited = new Set<string>();
    if (
      !queue.length &&
      ![...files.keys()].some(path => /\.html?$/i.test(path)) &&
      files.size === 1 &&
      [...files.keys()][0].endsWith(".zip")
    )
      queue.push([...files.keys()][0]);
    for (const path of queue) {
      if (visited.has(path)) continue;
      visited.add(path);
      try {
        if (!source.archiveEntries) throw new Error("当前宿主不支持读取嵌套压缩包");
        for await (const file of source.archiveEntries(path, context.signal)) {
          files.set(file.path, file);
          if (exportedArchive(file.path)) queue.push(file.path);
        }
      } catch (error) {
        context.signal.throwIfAborted();
        diagnostics.push({
          sourceId: path,
          code: "notion-archive",
          severity: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const notes: string[] = [],
      ids = new Map<string, string | null>();
    for (const path of files.keys()) {
      if (!/\.html?$/i.test(path)) continue;
      try {
        const parsed = readNotionHtml(await source.readText(path, context.signal), path);
        if (!parsed) {
          if (notionHtmlPath(path)) throw new Error("Notion 页面缺少有效正文或身份");
          continue;
        }
        ids.set(parsed.id, ids.has(parsed.id) ? null : path);
        notes.push(path);
      } catch (error) {
        context.signal.throwIfAborted();
        diagnostics.push({
          sourceId: path,
          code: "notion-page",
          severity: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const diagnostic of diagnostics) yield { kind: "diagnostic", ...diagnostic };
    const paths = new Set(files.keys()),
      documents = new Set(notes);
    for (const [index, path] of notes.entries()) {
      try {
        const parsed = readNotionHtml(await source.readText(path, context.signal), path);
        if (!parsed) throw new Error("Notion 页面已变化");
        yield convertNotionHtml(parsed, path, paths, documents, ids);
      } catch (error) {
        context.signal.throwIfAborted();
        yield {
          kind: "diagnostic",
          sourceId: path,
          code: "notion-conversion",
          severity: "error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
      context.progress(index + 1, notes.length);
    }
    for (const path of files.keys())
      if (/\.csv$/i.test(path))
        yield* scanCsv(
          source,
          path,
          stripNotionId(
            path
              .split("/")
              .pop()!
              .replace(/\.csv$/i, "")
          ),
          context
        );
    if (!notes.length)
      yield {
        kind: "diagnostic",
        sourceId: source.name,
        code: "notion-empty",
        severity: "error",
        message: "没有找到 Notion HTML 页面；Markdown 导出请改选 Notion 格式",
      };
  },
});
