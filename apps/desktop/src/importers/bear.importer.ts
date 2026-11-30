import { scanBearDatabase } from "./bear-database";
import { defineImporter, type ImportDiagnostic } from "@tau/content-import";
import { validateContentImportMetadata } from "@tau/db-schema/content-import";
import { convertBearMarkdown, uniqueBearNames } from "./bear";

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const enabled = (value: unknown) => value === true || value === 1;
const timestamp = (value: unknown) => {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : undefined;
};

export default defineImporter({
  id: "bear",
  name: "Bear",
  extensions: ["bear2bk", "zip", "md", "markdown", "json", "sqlite"],
  async detect(probe, signal) {
    if (/\.bear2bk$/i.test(probe.name)) return { confidence: "certain" };
    if (probe.readSample)
      for (const path of probe.paths.filter(path => /(^|\/)info\.json$/i.test(path)).slice(0, 3)) {
        if ((await probe.readSample(path, signal)).includes('"net.shinyfrog.bear"'))
          return { confidence: "certain" };
      }
    if (probe.readSample)
      for (const path of probe.paths
        .filter(path => /(^|\/)database\.sqlite$/i.test(path))
        .slice(0, 3)) {
        if ((await probe.readSample(path, signal)).includes("ZSFNOTE"))
          return { confidence: "certain" };
      }
    return null;
  },
  async *scan(source, context) {
    const files: string[] = [];
    for await (const file of source.files(context.signal)) files.push(file.path);
    const database = files.find(path => /(^|\/)database\.sqlite$/i.test(path));
    if (database) {
      yield* scanBearDatabase(source, database, files, context);
      return;
    }
    const paths = new Set(files);
    const notes: { path: string; title: string; id: string; info: string }[] = [];
    const diagnostic = (
      sourceId: string,
      code: string,
      message: string,
      severity: ImportDiagnostic["severity"] = "warning"
    ) => ({ kind: "diagnostic" as const, sourceId, code, message, severity, skipped: true });
    for (const path of files) {
      if (!/(^|\/)text\.(md|markdown)$/i.test(path)) continue;
      const directory = path.split("/").slice(0, -1),
        infoPath = [...directory, "info.json"].join("/");
      if (!paths.has(infoPath)) continue;
      try {
        const info: unknown = JSON.parse(
          await source.readText(infoPath, context.signal, 256 * 1024)
        );
        if (!object(info) || !object(info["net.shinyfrog.bear"])) continue;
        const metadata = info["net.shinyfrog.bear"];
        if (enabled(metadata.trashed)) {
          yield diagnostic(path, "bear-trashed", "已跳过 Bear 回收站笔记");
          continue;
        }
        if (enabled(metadata.encrypted)) {
          yield diagnostic(
            path,
            "bear-encrypted",
            "Bear 加密笔记未包含可读正文，请先在 Bear 中解密再导出"
          );
          continue;
        }
        notes.push({
          path,
          title:
            typeof metadata.title === "string" && metadata.title.trim()
              ? metadata.title
              : (directory.at(-1) ?? source.name).replace(/\.textbundle$/i, ""),
          id: typeof metadata.uniqueIdentifier === "string" ? metadata.uniqueIdentifier : "",
          info: infoPath,
        });
      } catch (error) {
        context.signal.throwIfAborted();
        yield diagnostic(
          path,
          "bear-metadata",
          error instanceof Error ? error.message : String(error),
          "error"
        );
      }
    }
    const resolve = uniqueBearNames(notes);
    for (const [index, note] of notes.entries()) {
      try {
        const info = JSON.parse(await source.readText(note.info, context.signal, 256 * 1024))[
          "net.shinyfrog.bear"
        ];
        const converted = convertBearMarkdown(
          await source.readText(note.path, context.signal),
          note.path,
          note.title,
          files,
          resolve
        );
        if (enabled(info.archived) || enabled(info.pinned))
          converted.diagnostics.push({
            sourceId: note.path,
            code: "bear-source-state",
            severity: "warning",
            message: "Bear 的归档和置顶状态已保存在来源信息中",
          });
        yield {
          kind: "document",
          sourceId: note.path,
          title: note.title,
          folder: note.path.split("/").slice(0, -2),
          tags: converted.tags,
          body: { nodes: converted.content },
          metadata: validateContentImportMetadata({
            createdAt: timestamp(info.creationDate),
            updatedAt: timestamp(info.modificationDate),
            properties: info,
          }),
          diagnostics: converted.diagnostics,
        };
      } catch (error) {
        context.signal.throwIfAborted();
        yield diagnostic(
          note.path,
          "bear-document",
          error instanceof Error ? error.message : String(error),
          "error"
        );
      }
      context.progress(index + 1, notes.length);
    }
  },
});
