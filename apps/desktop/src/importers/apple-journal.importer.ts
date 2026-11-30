import { defineImporter } from "@tau/content-import";
import { convertJournalHtml, journalHtmlSample, readJournalHtml } from "./apple-journal";

export default defineImporter({
  id: "apple-journal",
  name: "Apple Journal",
  extensions: ["html", "htm"],
  async detect(probe, signal) {
    if (probe.readSample)
      for (const path of probe.paths
        .filter(path => /\.html?$/i.test(path) && !/(^|\/)index\.html?$/i.test(path))
        .slice(0, 3))
        if (journalHtmlSample(await probe.readSample(path, signal)))
          return { confidence: "certain" };
    return null;
  },
  async *scan(source, context) {
    const files = new Set<string>(),
      documents = new Set<string>();
    for await (const file of source.files(context.signal)) files.add(file.path);
    const paths = [...files].filter(
      path => /\.html?$/i.test(path) && !/(^|\/)index\.html?$/i.test(path)
    );
    for (const path of paths) {
      try {
        if (readJournalHtml(await source.readText(path, context.signal))) documents.add(path);
      } catch (error) {
        context.signal.throwIfAborted();
        yield {
          kind: "diagnostic",
          sourceId: path,
          code: "journal-html",
          severity: "error",
          message: error instanceof Error ? error.message : "无法读取 Journal 正文",
        };
      }
    }
    let done = 0;
    for (const path of documents) {
      try {
        const parsed = readJournalHtml(await source.readText(path, context.signal));
        if (!parsed) throw new Error("Journal 正文已变化");
        yield convertJournalHtml(parsed, path, files, documents);
      } catch (error) {
        context.signal.throwIfAborted();
        yield {
          kind: "diagnostic",
          sourceId: path,
          code: "journal-convert",
          severity: "error",
          message: error instanceof Error ? error.message : "无法转换 Journal 正文",
        };
      }
      context.progress(++done, documents.size);
    }
  },
});
