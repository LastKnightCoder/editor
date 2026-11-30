import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export async function preparePiEcosystem() {
  const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const output = join(desktop, "output", "pi-ecosystem");
  const cwd = join(output, "workspace");
  const agentDir = join(output, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const sources = ["npm:pi-web-access@0.48.0", "npm:pi-subagents@0.90.0"];
  let report = {
    runId: randomUUID(),
    startedAt: new Date().toISOString(),
    status: "installing",
    sources,
  };
  const save = () =>
    writeFileSync(join(output, "installation.json"), JSON.stringify(report, null, 2) + "\n");
  save();
  try {
    const { SettingsManager, DefaultPackageManager } =
      await import("@earendil-works/pi-coding-agent");
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager });
    manager.setProgressCallback(event => {
      if (event.type !== "progress")
        console.log("[pi-ecosystem]", event.type, event.action, event.source);
    });
    for (const source of sources) await manager.installAndPersist(source, { local: true });
    const resolved = await manager.resolve(() => Promise.resolve("error"));
    if (resolved.installFailures?.length) throw new Error(JSON.stringify(resolved.installFailures));
    report = {
      ...report,
      status: "installed",
      packages: manager.listConfiguredPackages(),
      resolved,
      finishedAt: new Date().toISOString(),
    };
    save();
    return report;
  } catch (error) {
    report = {
      ...report,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
      finishedAt: new Date().toISOString(),
    };
    save();
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await preparePiEcosystem(), null, 2));
}
