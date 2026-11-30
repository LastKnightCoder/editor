import { defineImporter, type ImportFile } from "@tau/content-import";
import { runNativeImporter } from "@/services/import-native";

export default defineImporter({
  id: "samsung-notes",
  name: "Samsung Notes",
  extensions: ["sdocx", "note", "page", "dat"],
  detect: probe =>
    probe.paths.some(path => /\.sdocx$|(^|\/)note\.note$/i.test(path))
      ? { confidence: "certain" }
      : null,
  async *scan(source, context) {
    const entries = new Map<string, ImportFile>(),
      folders = new Map<string, string[]>();
    for await (const file of source.files(context.signal)) entries.set(file.path, file);
    for (const file of [...entries.values()])
      if (/\.sdocx$/i.test(file.path)) {
        if (!source.archiveEntries) throw new Error("当前宿主不能读取 Samsung Notes 归档");
        try {
          for await (const entry of source.archiveEntries(file.path, context.signal)) {
            entries.set(entry.path, entry);
            if (/(^|\/)note\.note$/i.test(entry.path))
              folders.set(entry.path, file.path.split("/").slice(0, -1));
          }
        } catch (error) {
          context.signal.throwIfAborted();
          yield {
            kind: "diagnostic",
            sourceId: file.path,
            code: "samsung-archive",
            severity: "error",
            message: error instanceof Error ? error.message : "无法读取 Samsung Notes 归档",
          };
        }
      }
    const files = [...entries.values()].filter(file =>
      /(^|\/)(note\.note|pageIdInfo\.dat|[^/]+\.page)$|(^|\/)media\/mediaInfo\.dat$/i.test(
        file.path
      )
    );
    if (!files.some(file => /(^|\/)note\.note$/i.test(file.path)))
      throw new Error("来源中没有 Samsung Notes 笔记");
    for await (const item of runNativeImporter(source, "samsung-notes", files, context))
      yield item.kind === "document"
        ? { ...item, folder: folders.get(item.sourceId) ?? item.folder }
        : item;
  },
});
