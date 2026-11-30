import { defineImporter } from "@tau/content-import";
import { convertKeep } from "./keep";

export default defineImporter({
  id: "google-keep",
  name: "Google Keep",
  extensions: ["json"],
  async detect(probe, signal) {
    const paths = probe.paths.filter(path => /\.json$/i.test(path)).slice(0, 3);
    if (!paths.length) return null;
    if (probe.readSample)
      for (const path of paths) {
        const sample = await probe.readSample(path, signal);
        if (
          /"createdTimestampUsec"\s*:/.test(sample) &&
          /"userEditedTimestampUsec"\s*:/.test(sample)
        )
          return { confidence: "certain" };
      }
    return /keep|takeout/i.test(probe.name) || probe.paths.some(path => /(^|\/)keep\//i.test(path))
      ? { confidence: "possible" }
      : null;
  },
  async *scan(source, { signal, progress }) {
    const paths = new Set<string>();
    for await (const file of source.files(signal)) paths.add(file.path);
    let done = 0;
    for (const path of paths) {
      if (!/\.json$/i.test(path)) continue;
      try {
        const converted = convertKeep(
          JSON.parse(await source.readText(path, signal)),
          path,
          source,
          paths
        );
        yield "kind" in converted ? converted : { kind: "diagnostic", ...converted };
      } catch (error) {
        signal.throwIfAborted();
        yield {
          kind: "diagnostic",
          sourceId: path,
          code: "keep-invalid",
          severity: "error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
      progress(++done);
    }
  },
});
