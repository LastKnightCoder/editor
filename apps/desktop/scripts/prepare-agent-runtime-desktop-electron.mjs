import { app } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { piExtensionPackage } from "./pi-extension-package.mjs";

const profile = process.env.TAU_DESKTOP_VERIFICATION_PROFILE;
if (!profile) throw new Error("An isolated desktop profile is required");
app.setPath("userData", join(profile, "electron"));
app.setAppLogsPath(join(profile, "logs"));
void app
  .whenReady()
  .then(async () => {
    const desktop = resolve(import.meta.dirname, "..");
    const { PluginUpdates } = await import(
      pathToFileURL(join(desktop, "output/agent-runtime-process/plugins.mjs")).href
    );
    const root = join(profile, ".editor/plugins");
    const updates = new PluginUpdates(root, piExtensionPackage.minimumHostVersion);
    await updates.initialize();
    const staged = await updates.stageZip(piExtensionPackage.archive);
    await updates.apply(staged.id, async () => true);
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, ".enabled.json"),
      JSON.stringify({ version: 1, enabled: { [staged.id]: true } })
    );
    app.exit(0);
  })
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
