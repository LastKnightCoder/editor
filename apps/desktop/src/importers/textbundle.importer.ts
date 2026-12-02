import { defineImporter, importResourceUrl, type ImportDocument } from "@tau/content-import";

export default defineImporter({
  id: "textbundle",
  name: "TextBundle / TextPack",
  extensions: ["md", "markdown", "textbundle", "textpack", "json"],
  async detect(probe, signal) {
    const metadata = probe.paths.filter(path => /(^|\/)info\.json$/i.test(path));
    if (!metadata.length || !probe.paths.some(path => /(^|\/)text\.(md|markdown)$/i.test(path)))
      return null;
    if (probe.readSample)
      for (const path of metadata.slice(0, 3)) {
        if ((await probe.readSample(path, signal)).includes('"net.shinyfrog.bear"'))
          return { confidence: "possible" };
      }
    return { confidence: "certain" };
  },
  async *scan(source, context) {
    const paths = new Set<string>();
    for await (const file of source.files(context.signal)) paths.add(file.path);
    for (const path of paths) {
      if (!/(^|\/)text\.(md|markdown)$/i.test(path)) continue;
      const dir = path.split("/").slice(0, -1);
      const prefix = dir.length ? `${dir.join("/")}/` : "";
      if (!paths.has(`${prefix}info.json`)) continue;
      const info: unknown = JSON.parse(await source.readText(`${prefix}info.json`, context.signal));
      if (
        !info ||
        typeof info !== "object" ||
        ("type" in info && info.type !== "net.daringfireball.markdown")
      )
        throw new Error("不支持的 TextBundle 正文类型");
      const body = await source.readText(path, context.signal);
      const title = (dir.at(-1) ?? source.name).replace(/\.(textbundle|textpack)$/i, "");
      // Markdown asset paths remain relative to the original text.md document.
      const doc: ImportDocument = {
        kind: "document",
        sourceId: path,
        title,
        folder: dir.slice(0, -1),
        body: {
          markdown: body.replace(
            /(!\[[^\]]*\]\()assets\/([^)]*)(\))/g,
            (_whole, start: string, file: string, end: string) =>
              `${start}${importResourceUrl(`${prefix}assets/${decodeURIComponent(file)}`)}${end}`
          ),
        },
      };
      yield doc;
    }
  },
});
