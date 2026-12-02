import { app } from "electron";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { verifyBackground } from "./verify-agent-runtime-background.mjs";
import { buildAgentRuntimeVerification } from "./agent-runtime-verification-build.mjs";

app.on("window-all-closed", () => {});
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const profile = mkdtempSync(join(tmpdir(), "tau-background-electron-"));
app.setPath("userData", profile);
app.setAppLogsPath(join(profile, "logs"));
void app
  .whenReady()
  .then(async () => {
    if (!process.argv.includes("--reuse-build")) await buildAgentRuntimeVerification(desktop);
    const bundles = join(desktop, "output/agent-runtime-process");
    const { spawnElectronAgentRuntime } = await import(
      pathToFileURL(join(bundles, "electron.mjs")).href
    );
    const result = await verifyBackground({
      mode: "electron",
      skipBuild: true,
      createProcess: ({ cwd, environment }) =>
        spawnElectronAgentRuntime(join(bundles, "worker.mjs"), {
          cwd,
          env: environment,
          name: "Published native background verification",
        }),
    });
    app.exit(result.status === "passed" && !result.errors.length ? 0 : 1);
  })
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
