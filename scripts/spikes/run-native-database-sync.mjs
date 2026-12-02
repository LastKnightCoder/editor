import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeBuildEnv } from "./native-database-sync/build-env.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/native-database-sync");
const require = createRequire(join(root, "apps/desktop/package.json"));
const runId = randomUUID();
const env = { ...nativeBuildEnv(join(output, "rust-target")), TAU_NATIVE_RUN_ID: runId };
mkdirSync(output, { recursive: true });

function run(executable, args, environment = env) {
  const result = spawnSync(executable, args, { cwd: root, env: environment, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`Native verification command failed: ${args.join(" ")} (${result.status})`);
}

run(process.execPath, [join(root, "scripts/spikes/build-native-database-sync.mjs")]);
run(process.execPath, [join(root, "scripts/spikes/build-native-database-sync-mobile.mjs")]);
const electron = require("electron");
for (const [runtime, executable] of [
  ["node", process.execPath],
  ["electron", electron],
]) {
  console.log(`Running actual ${runtime} binding`);
  run(executable, [join(root, "scripts/spikes/native-database-sync/desktop.mjs")], {
    ...env,
    ELECTRON_RUN_AS_NODE: "1",
  });
}
run(
  join(
    env.CARGO_TARGET_DIR,
    "debug",
    `tau-native-database-sync-probe${process.platform === "win32" ? ".exe" : ""}`
  ),
  [output]
);
for (const executable of [process.execPath, electron])
  run(executable, [join(root, "scripts/spikes/native-database-sync/cross.mjs")], {
    ...env,
    ELECTRON_RUN_AS_NODE: "1",
  });

const reports = [
  "node-results.json",
  "electron-results.json",
  "mobile-results.json",
  "cross-node.json",
  "cross-electron.json",
].map(name => {
  const report = JSON.parse(readFileSync(join(output, name), "utf8"));
  if (report.runId !== runId || !report.observations?.length)
    throw new Error(`Stale or empty native evidence: ${name}`);
  return report;
});
const observations = reports.flatMap(report => report.observations);
const gaps = observations.filter(row => row.outcome !== "verified");
const summary = {
  runId,
  platform: process.platform,
  architecture: process.arch,
  driver: require("better-sqlite3/package.json").version,
  rustSqlite: reports.find(report => report.runtime === "rusqlite").sqlite,
  probes: observations.length,
  verified: observations.length - gaps.length,
  gaps,
  localNativeAdmissionPassed: gaps.length === 0,
  userLibrarySyncEnabled: false,
  productionCaptureFactoryIntegrated: false,
  deviceAcceptancePerformed: false,
  observations,
};
writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, observations: undefined }, null, 2));
if (gaps.length) process.exitCode = 2;
