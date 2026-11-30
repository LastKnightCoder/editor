import { defineImporter } from "@tau/content-import";
import { scanPlain } from "./plain";

export default defineImporter({
  id: "text",
  name: "TXT",
  extensions: ["txt"],
  detect: probe => ({ confidence: probe.extensions.size === 1 ? "certain" : "possible" }),
  scan: (source, context) => scanPlain(source, context, "text"),
});
