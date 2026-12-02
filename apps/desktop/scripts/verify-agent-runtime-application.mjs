import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { buildAgentRuntimeApplication } from "./agent-runtime-application-build.mjs";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await buildAgentRuntimeApplication();
const require = createRequire(resolve(desktop, "package.json"));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(
  require("electron"),
  [
    resolve(desktop, "scripts/verify-agent-runtime-application-electron.mjs"),
    ...process.argv.slice(2),
  ],
  { cwd: desktop, env, stdio: "inherit", windowsHide: true }
);
child.once("error", error => {
  console.error(error);
  process.exitCode = 1;
});
child.once("exit", code => {
  try {
    const report = JSON.parse(
      readFileSync(resolve(desktop, "output/agent-runtime-application/report.json"), "utf8")
    );
    if (code !== 0 || report.status !== "passed" || report.errors.length !== 0)
      throw new Error(
        "Application verification did not finish successfully: " +
          JSON.stringify({ code, status: report.status, stage: report.stage })
      );
    process.exitCode = 0;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});
