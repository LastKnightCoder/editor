import { app } from "electron";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = mkdtempSync(join(tmpdir(), "tau-module-install-electron-"));
mkdirSync(join(profile, "logs"));
app.setPath("userData", profile);
app.setAppLogsPath(join(profile, "logs"));
void app
  .whenReady()
  .then(async () => {
    await import("./verify-agent-runtime-modules.mjs");
    app.exit(process.exitCode ?? 0);
  })
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
