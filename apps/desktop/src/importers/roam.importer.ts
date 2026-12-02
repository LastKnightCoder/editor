import { defineImporter, type ImportFile } from "@tau/content-import";
import { runNativeImporter } from "@/services/import-native";

export default defineImporter({
  id: "roam-json",
  name: "Roam Research",
  extensions: ["json"],
  async detect(probe, signal) {
    if (probe.readSample)
      for (const path of probe.paths.filter(path => /\.json$/i.test(path)).slice(0, 3)) {
        const sample = await probe.readSample(path, signal);
        if (
          /^\s*\[\s*\{/.test(sample) &&
          /"title"\s*:/.test(sample) &&
          /"uid"\s*:/.test(sample) &&
          /"(?:children|string)"\s*:/.test(sample)
        )
          return { confidence: "certain" };
      }
    return /roam/i.test(probe.name) ? { confidence: "possible" } : null;
  },
  async *scan(source, context) {
    const files: ImportFile[] = [];
    for await (const file of source.files(context.signal))
      if (/\.json$/i.test(file.path)) files.push(file);
    yield* runNativeImporter(source, "roam-json", files, context);
  },
});
