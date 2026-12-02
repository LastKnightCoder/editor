import { defineImporter } from "@tau/content-import";
import { runNativeImporter } from "@/services/import-native";

export default defineImporter({
  id: "notion-api",
  name: "Notion API",
  extensions: ["tauapi"],
  detect: probe => (probe.paths.includes("notion.tauapi") ? { confidence: "certain" } : null),
  async *scan(source, context) {
    const files = [];
    for await (const file of source.files(context.signal))
      if (file.path === "notion.tauapi") files.push(file);
    yield* runNativeImporter(source, "notion-api", files, context);
  },
});
