import { notionHtmlPath, notionHtmlSample } from "./notion-html";
import { journalHtmlSample } from "./apple-journal";
import { defineImporter } from "@tau/content-import";
import { scanPlain } from "./plain";

export default defineImporter({
  id: "html",
  name: "HTML",
  extensions: ["html", "htm"],
  async detect(probe, signal) {
    if (probe.paths.some(notionHtmlPath)) return { confidence: "possible" };
    if (probe.readSample)
      for (const path of probe.paths.filter(path => /\.html?$/i.test(path)).slice(0, 3)) {
        const sample = await probe.readSample(path, signal);
        if (notionHtmlSample(sample) || journalHtmlSample(sample))
          return { confidence: "possible" };
      }
    return {
      confidence: [...probe.extensions].every(ext => /^(html|htm)$/.test(ext))
        ? "certain"
        : "possible",
    };
  },
  scan: (source, context) => scanPlain(source, context, "html"),
});
