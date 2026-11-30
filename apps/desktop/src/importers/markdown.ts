import {
  defineImporter,
  importDocumentUrl,
  readCsvRecords,
  type ImportItem,
  type ImportSource,
  type ImportScanContext,
} from "@tau/content-import";
import {
  createDialectResolvers,
  mapOutsideCode,
  type SourceDialect,
} from "@/utils/content-transfer/dialects";
import { readFrontmatter } from "./metadata";

const markdownFile = (path: string) => /\.(md|markdown)$/i.test(path);

export async function* scanCsv(
  source: ImportSource,
  path: string,
  title: string,
  context: ImportScanContext
): AsyncIterable<ImportItem> {
  let headers: string[] | undefined;
  for await (const record of readCsvRecords(source.read(path, context.signal), context.signal)) {
    if (!headers) {
      headers = record.map((header, index) => header.trim() || `列 ${index + 1}`);
      if (headers.length) yield { kind: "table", sourceId: path, title, headers };
    } else if (record.some(cell => cell.trim())) {
      yield {
        kind: "table-row",
        sourceId: path,
        cells: headers.map((_, index) => record[index] ?? ""),
      };
    }
  }
}

export function markdownImporter(dialect: SourceDialect) {
  return defineImporter({
    id: dialect.key,
    name: dialect.label,
    extensions: ["md", "markdown", "csv"],
    detect(probe) {
      const certain =
        dialect.key === "obsidian"
          ? probe.markers.includes(".obsidian")
          : dialect.key === "logseq"
            ? probe.paths.includes("logseq/config.edn")
            : dialect.key === "notion"
              ? probe.paths.filter(markdownFile).some(path => / [0-9a-f]{32}\.md$/i.test(path))
              : false;
      return { confidence: certain ? "certain" : "possible" };
    },
    async *scan(source, context) {
      const files: string[] = [];
      for await (const file of source.files(context.signal))
        if (dialect.includeFile(file.path)) files.push(file.path);
      const notes = files.filter(markdownFile);
      if (!notes.length && files.some(path => /\.zip$/i.test(path)))
        throw new Error("压缩包里还是压缩包，请先解压外层，再选择其中的 .zip");
      const aliases = new Map<string, string>();
      const blocks = new Map<string, { path: string; text: string }>();
      if (dialect.key === "logseq") {
        for (const path of notes) {
          const text = await source.readText(path, context.signal);
          const title = text.match(/^\s*(?:-\s+)?title::\s*(.+)$/m)?.[1]?.trim();
          if (title) aliases.set(title, path);
          const lines = text.split(/\r?\n/);
          for (let index = 0; index < lines.length; index++) {
            const id = lines[index].match(/^\s*(?:-\s+)?id::\s*([\da-f-]{36})\s*$/i)?.[1];
            if (id)
              blocks.set(id.toLowerCase(), {
                path,
                text: (lines[index - 1] ?? id)
                  .trim()
                  .replace(/^[-*]\s*/, "")
                  .slice(0, 160),
              });
          }
        }
      }
      const resolvers = createDialectResolvers(dialect, files, aliases);
      let done = 0;
      for (const path of notes) {
        context.signal.throwIfAborted();
        try {
          let markdown = await source.readText(path, context.signal);
          const blockWarnings: string[] = [];
          if (dialect.key === "logseq")
            markdown = mapOutsideCode(markdown, text =>
              text.replace(/\(\(([\da-f-]{36})\)\)/gi, (whole, id: string) => {
                const block = blocks.get(id.toLowerCase());
                if (!block) {
                  blockWarnings.push(`块引用未找到：${id}`);
                  return whole;
                }
                blockWarnings.push(`块引用已保留来源文档，暂不支持精确块定位：${id}`);
                return `[${block.text.replace(/[\[\]\\]/g, "\\$&")}](${importDocumentUrl(block.path)})`;
              })
            );
          const transformed = dialect.transform(markdown, {
            path,
            files,
            resolveNote: name => resolvers.resolveNote(name, path),
            resolveFile: name => resolvers.resolveFile(name, path),
          });
          const meta = readFrontmatter(transformed.markdown, path);
          const dir = path.split("/").slice(0, -1);
          yield {
            kind: "document",
            sourceId: path,
            title:
              transformed.title ||
              meta.title ||
              dialect.displayName(
                path
                  .split("/")
                  .pop()
                  ?.replace(/\.[^.]+$/, "") || "未命名"
              ),
            folderName: dialect.displayName(
              path
                .split("/")
                .pop()
                ?.replace(/\.[^.]+$/, "") || "未命名"
            ),
            folder: (dialect.structuralFolder?.(dir) ?? dir).map(dialect.displayName),
            tags: [...new Set([...meta.tags, ...transformed.tags])],
            body: { markdown: transformed.markdown },
            unresolvedLinks: transformed.unresolvedLinks,
            diagnostics: [...transformed.notes, ...blockWarnings].map(message => ({
              sourceId: path,
              code: "source-conversion",
              severity: "warning",
              message,
            })),
          };
        } catch (error) {
          context.signal.throwIfAborted();
          yield {
            kind: "diagnostic",
            sourceId: path,
            code: "document-read",
            severity: "error",
            message: error instanceof Error ? error.message : String(error),
          };
        }
        context.progress(++done, notes.length);
      }
      const allTables = new Set(files.filter(path => /_all\.csv$/i.test(path)));
      for (const path of files.filter(path => /\.csv$/i.test(path))) {
        if (!allTables.has(path) && allTables.has(path.replace(/\.csv$/i, "_all.csv"))) continue;
        yield* scanCsv(
          source,
          path,
          dialect.displayName(
            path
              .split("/")
              .pop()
              ?.replace(/(_all)?\.csv$/i, "") || "表格"
          ),
          context
        );
      }
    },
  });
}
