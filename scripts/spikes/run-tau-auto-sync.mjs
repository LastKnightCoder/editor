import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, openSync, closeSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/tau-auto-sync-spike");
const desktop = join(root, "apps/desktop");
mkdirSync(output, { recursive: true });
for (const name of [
  "results.json",
  "vitest.json",
  "fixed-object-observation.json",
  "immutable-batch-observation.json",
])
  rmSync(join(output, name), { force: true });

function run(command, args, cwd, logfile) {
  const fd = openSync(join(output, logfile), "w");
  let result;
  try {
    result = spawnSync(command, args, { cwd, stdio: ["inherit", fd, fd] });
  } finally {
    closeSync(fd);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(readFileSync(join(output, logfile), "utf8").split(/\r?\n/).slice(-90).join("\n"));
    throw new Error(`${command} failed: ${result.status}; full log: ${join(output, logfile)}`);
  }
}
run(
  "cargo",
  [
    "build",
    "--locked",
    "--offline",
    "--manifest-path",
    "scripts/spikes/tau-auto-sync-mobile/Cargo.toml",
    "--target-dir",
    "output/tau-auto-sync-spike/rust-target",
  ],
  root,
  "rust-build.log"
);
const require = createRequire(join(desktop, "package.json"));
const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
run(
  process.execPath,
  [
    vitest,
    "run",
    "--config",
    "vitest.eval.config.ts",
    "src-electron/eval/auto-sync",
    "--reporter=json",
    `--outputFile=${join(output, "vitest.json")}`,
  ],
  desktop,
  "vitest.log"
);
const report = JSON.parse(readFileSync(join(output, "vitest.json"), "utf8"));
const { observations } = JSON.parse(readFileSync(join(output, "results.json"), "utf8"));
if (!report.success || report.numPassedTests !== report.numTotalTests || !observations.length)
  throw new Error("Spike report is incomplete");
console.log(`Spike: ${report.numPassedTests}/${report.numTotalTests} probes passed.`);
for (const value of observations) console.log(`${value.outcome}: ${value.name}`);
for (const name of ["fixed-object-observation.json", "immutable-batch-observation.json"]) {
  const value = JSON.parse(readFileSync(join(output, name), "utf8"));
  console.log(`${value.outcome}: ${name}`);
}
console.log(`Evidence: ${output}`);
