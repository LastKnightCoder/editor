import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";
import { buildAgentRuntimeWorker } from "./build-agent-runtime-worker.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await buildAgentRuntimeVerification(desktop);
await buildAgentRuntimeWorker(build, desktop, { logLevel: "error" });
const require = createRequire(resolve(desktop, "package.json"));
const executable = require("electron");
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(
  executable,
  [resolve(desktop, "scripts/verify-agent-runtime-process.mjs"), ...process.argv.slice(2)],
  {
    cwd: desktop,
    env: environment,
    stdio: "inherit",
    windowsHide: true,
  }
);
child.once("error", error => {
  console.error(error);
  process.exitCode = 1;
});
child.once("exit", code => {
  process.exitCode = code ?? 1;
});
