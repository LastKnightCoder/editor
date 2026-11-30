import { defineImporter } from "@tau/content-import";
import { scanCsv } from "./markdown";

export default defineImporter({
  id: "csv",
  name: "CSV",
  extensions: ["csv"],
  detect: probe => ({ confidence: probe.extensions.size === 1 ? "certain" : "possible" }),
  async *scan(source, context) {
    for await (const file of source.files(context.signal)) {
      if (/\.csv$/i.test(file.path))
        yield* scanCsv(
          source,
          file.path,
          file.path
            .split("/")
            .pop()
            ?.replace(/\.csv$/i, "") || "表格",
          context
        );
    }
  },
});
