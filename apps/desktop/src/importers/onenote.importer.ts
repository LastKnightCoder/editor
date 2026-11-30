import { defineImporter, type ImportFile } from "@tau/content-import";
import { runNativeImporter } from "@/services/import-native";

export default defineImporter({
  id: "onenote-file",
  name: "OneNote 离线",
  extensions: ["one", "onepkg", "onex"],
  detect: () => ({ confidence: "certain" }),
  async *scan(source, context) {
    const files: ImportFile[] = [];
    for await (const file of source.files(context.signal))
      if (/\.(one|onepkg|onex)$/i.test(file.path)) files.push(file);
    yield* runNativeImporter(source, "onenote-file", files, context);
  },
});
