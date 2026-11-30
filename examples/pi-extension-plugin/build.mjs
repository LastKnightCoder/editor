import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

await import("./prepare-installer.mjs");
const compiler = join(
  dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))),
  "bin/tsc"
);
const checked = spawnSync(process.execPath, [compiler, "--noEmit"], {
  stdio: "inherit",
  windowsHide: true,
});
if (checked.error) throw checked.error;
if (checked.status !== 0) process.exit(checked.status ?? 1);
await import("./plugin-build.mjs");
