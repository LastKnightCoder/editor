import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAgentRuntimeApplication } from "./agent-runtime-application-build.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.argv.includes("--reuse-build")) await buildAgentRuntimeApplication();
const runId = randomUUID();
const require = createRequire(join(desktop, "package.json"));
const env = { ...process.env, TAU_AGENT_AUTHOR_RUN_ID: runId };
delete env.ELECTRON_RUN_AS_NODE;
const code = await new Promise((resolve, reject) => {
  const child = spawn(
    require("electron"),
    [join(desktop, "scripts/verify-agent-runtime-author-electron.mjs"), ...process.argv.slice(2)],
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
  readFileSync(join(desktop, "output/agent-runtime-author/report.json"), "utf8")
);
if (code !== 0 || report.runId !== runId || report.status !== "passed" || report.errors.length)
  throw new Error(
    "Author runtime did not complete: " +
      JSON.stringify({ code, runId: report.runId, status: report.status, stage: report.stage })
  );
