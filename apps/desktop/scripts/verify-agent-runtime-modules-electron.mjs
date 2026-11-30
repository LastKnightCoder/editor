import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(desktop, "package.json"));
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(
  require("electron"),
  [join(desktop, "scripts/agent-runtime-modules-electron-entry.mjs")],
  { cwd: desktop, env: environment, stdio: "inherit", windowsHide: true }
);
child.once("error", error => {
  console.error(error);
  process.exitCode = 1;
});
child.once("exit", code => {
  try {
    const report = JSON.parse(
      readFileSync(join(desktop, "output/agent-runtime-modules/report.json"), "utf8")
    );
    if (code !== 0 || report.status !== "passed" || report.errors.length)
      throw new Error(
        "Module installation verification failed: " +
          JSON.stringify({ code, status: report.status })
      );
    process.exitCode = 0;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});
