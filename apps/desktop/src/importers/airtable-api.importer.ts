import { defineImporter } from "@tau/content-import";
import { runNativeImporter } from "@/services/import-native";

export default defineImporter({
  id: "airtable-api",
  name: "Airtable API",
  extensions: ["tauapi"],
  detect: probe => (probe.paths.includes("airtable.tauapi") ? { confidence: "certain" } : null),
  async *scan(source, context) {
    const files = [];
    for await (const file of source.files(context.signal))
      if (file.path === "airtable.tauapi") files.push(file);
    yield* runNativeImporter(source, "airtable-api", files, context);
  },
});
