import { defineImporter, type ImportFile } from "@tau/content-import";
import { runNativeImporter } from "@/services/import-native";

export default defineImporter({
  id: "apple-notes",
  name: "Apple Notes 备份",
  extensions: ["sqlite", "db"],
  detect(probe) {
    return probe.paths.some(path => /(^|\/)NoteStore\.sqlite$/i.test(path))
      ? { confidence: "certain" }
      : { confidence: "possible" };
  },
  async *scan(source, context) {
    const files: ImportFile[] = [];
    for await (const file of source.files(context.signal))
      if (/\.(sqlite|db)$/i.test(file.path)) files.push(file);
    const named = files.filter(file => /(^|\/)NoteStore\.sqlite$/i.test(file.path)),
      selected = named.length ? named : files;
    yield* runNativeImporter(
      source,
      "apple-notes",
      selected,
      context,
      selected.map(file => file.path)
    );
  },
});
