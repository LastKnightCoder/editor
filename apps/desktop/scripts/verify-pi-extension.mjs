import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAgentRuntimeApplication } from "./agent-runtime-application-build.mjs";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";
import { piExtensionPackage } from "./pi-extension-package.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.argv.includes("--reuse-build")) {
  await buildAgentRuntimeApplication({ version: piExtensionPackage.minimumHostVersion });
  await buildAgentRuntimeVerification(desktop);
}
const host = JSON.parse(
  readFileSync(join(desktop, "output/agent-runtime-application/host-version.json"), "utf8")
);
if (host.version !== piExtensionPackage.minimumHostVersion)
  throw new Error("Verification host version changed; rerun without --reuse-build");
const runId = randomUUID();
const env = { ...process.env, TAU_PI_VERIFICATION_RUN_ID: runId };
delete env.ELECTRON_RUN_AS_NODE;
const require = createRequire(join(desktop, "package.json"));
const code = await new Promise((resolve, reject) => {
  const child = spawn(
    require("electron"),
    [join(desktop, "scripts/verify-pi-extension-electron.mjs"), ...process.argv.slice(2)],
    { cwd: desktop, env, stdio: "inherit", windowsHide: true }
  );
  child.once("error", reject);
  child.once("exit", resolve);
});
const report = JSON.parse(readFileSync(join(desktop, "output/pi-extension/report.json"), "utf8"));
if (code !== 0 || report.runId !== runId || report.status !== "passed" || report.errors.length)
  throw new Error(
    "Pi extension verification failed: " +
      JSON.stringify({ code, status: report.status, stage: report.stage })
  );
