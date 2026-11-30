import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";

const desktop = resolve(import.meta.dirname, "..");
await buildAgentRuntimeVerification(desktop);
const require = createRequire(join(desktop, "package.json"));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const code = await new Promise((resolve, reject) => {
  const child = spawn(
    require("electron"),
    [join(desktop, "scripts/verify-pi-ecosystem-expanded-electron.mjs"), ...process.argv.slice(2)],
    {
      cwd: desktop,
      env,
      stdio: "inherit",
      windowsHide: true,
    }
  );
  child.once("error", reject);
  child.once("exit", resolve);
});
const report = JSON.parse(
  readFileSync(
    join(
      desktop,
      process.argv.includes("--billion-context")
        ? "output/pi-billion-context/latest.json"
        : "output/pi-ecosystem-expanded/latest.json"
    ),
    "utf8"
  )
);
if (code !== 0 || report.status !== "passed") process.exitCode = 1;
console.log(
  JSON.stringify(
    {
      runId: report.runId,
      status: report.status,
      output: report.output,
      packages: report.packages?.map(p => ({
        name: p.name,
        installed: p.installed,
        loaded: p.loaded,
        functional: p.functional,
      })),
    },
    null,
    2
  )
);
