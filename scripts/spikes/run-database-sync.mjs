import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const desktop = join(root, "apps/desktop"),
  output = join(root, "output/database-sync-spike");
if (Number(process.versions.node.split(".")[0]) < 24)
  throw new Error("This spike requires the tested Node 24+ native SQLite/TypeScript runtime");
mkdirSync(output, { recursive: true });
for (const name of ["database-results.json", "live-results.json", "vitest.json", "summary.json"])
  rmSync(join(output, name), { force: true });
const require = createRequire(join(desktop, "package.json"));
const sqlite = require("node:sqlite");
if (typeof sqlite.DatabaseSync.prototype.createSession !== "function")
  throw new Error("Native SQLite Session unavailable");
const kernel = new sqlite.DatabaseSync(":memory:");
const sqliteVersion = kernel.prepare("SELECT sqlite_version() AS version").get().version;
kernel.close();
const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const log = join(output, "vitest.log"),
  fd = openSync(log, "w");
let result;
try {
  result = spawnSync(
    process.execPath,
    [
      vitest,
      "run",
      "--config",
      "src-electron/eval/database-sync/vitest.config.ts",
      "--reporter=json",
      `--outputFile=${join(output, "vitest.json")}`,
    ],
    { cwd: desktop, stdio: ["inherit", fd, fd] }
  );
} finally {
  closeSync(fd);
}
if (result.error) throw result.error;
if (result.status !== 0) {
  console.error(readFileSync(log, "utf8").split(/\r?\n/).slice(-90).join("\n"));
  throw new Error(`Spike failed: ${result.status}; full log: ${log}`);
}
const report = JSON.parse(readFileSync(join(output, "vitest.json"), "utf8"));
const observations = ["database-results.json", "live-results.json"].flatMap(
  name => JSON.parse(readFileSync(join(output, name), "utf8")).observations
);
if (
  !report.success ||
  !report.numTotalTests ||
  report.numPendingTests ||
  report.numPassedTests !== report.numTotalTests ||
  observations.length !== report.numTotalTests
)
  throw new Error("Incomplete spike evidence");
const summary = {
  runtime: process.version,
  sqliteVersion,
  tests: report.numTotalTests,
  passed: report.numPassedTests,
  verified: observations.filter(row => row.outcome === "verified").length,
  observedGaps: observations.filter(row => row.outcome === "observed-gap").length,
  productionIntegrated: false,
  actualMobileTested: false,
  visualAcceptancePerformed: false,
  observations,
};
writeFileSync(join(output, "summary.json"), JSON.stringify(summary, null, 2));
console.log(
  JSON.stringify(
    { ...summary, observations: observations.map(row => `${row.outcome}: ${row.name}`) },
    null,
    2
  )
);
console.log(`Evidence: ${output}`);
