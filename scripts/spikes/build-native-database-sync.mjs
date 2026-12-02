import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  readSqliteReplicationSources,
  stageSqliteReplicationSource,
} from "../sqlite-replication-source.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = join(root, "output/native-database-sync");
const require = createRequire(join(root, "apps/desktop/package.json"));
const driver = dirname(require.resolve("better-sqlite3/package.json"));
const electronVersion = require("electron/package.json").version;
const inputs = readSqliteReplicationSources();
const fingerprint = createHash("sha256")
  .update(readFileSync(import.meta.filename))
  .update(readFileSync(join(root, "scripts/sqlite-replication-source.mjs")))
  .update(inputs[0])
  .update(inputs[1])
  .update(readFileSync(join(driver, "src/objects/database.cpp")))
  .digest("hex");
mkdirSync(output, { recursive: true });

for (const runtime of ["node", "electron"]) {
  const directory = join(output, `better-sqlite3-${runtime}`);
  const binary = join(directory, "build/Release/better_sqlite3.node");
  const marker = join(directory, "tau-build.json");
  const signature = {
    fingerprint,
    node: process.version,
    electron: electronVersion,
    platform: process.platform,
    arch: process.arch,
  };
  if (
    existsSync(binary) &&
    existsSync(marker) &&
    readFileSync(marker, "utf8") === JSON.stringify(signature)
  ) {
    console.log(`${runtime}: isolated binding already built`);
    continue;
  }
  mkdirSync(directory, { recursive: true });
  for (const entry of ["src", "deps", "lib", "binding.gyp", "package.json"])
    cpSync(join(driver, entry), join(directory, entry), { recursive: true });
  const driverRequire = createRequire(join(driver, "package.json"));
  cpSync(
    dirname(driverRequire.resolve("node-addon-api/package.json")),
    join(directory, "node_modules/node-addon-api"),
    { recursive: true }
  );
  stageSqliteReplicationSource(directory);
  const rebuildRequire = createRequire(require.resolve("@electron/rebuild"));
  const gyp = rebuildRequire.resolve("node-gyp/bin/node-gyp.js");
  const args = [gyp, "rebuild", "--release", "--msvs_version=2022"];
  if (runtime === "electron")
    args.push(`--target=${electronVersion}`, "--dist-url=https://electronjs.org/headers");
  const log = join(output, `build-${runtime}.log`);
  const fd = openSync(log, "w");
  console.log(`Building ${runtime} binding from ${driver}; log: ${log}`);
  let result;
  try {
    result = spawnSync(process.execPath, args, {
      cwd: directory,
      stdio: ["ignore", fd, fd],
      env: {
        ...process.env,
        ...(process.env.TAU_PYTHON ? { npm_config_python: process.env.TAU_PYTHON } : {}),
      },
    });
  } finally {
    closeSync(fd);
  }
  if (result.error || result.status !== 0) {
    console.error(readFileSync(log, "utf8").split(/\r?\n/).slice(-65).join("\n"));
    throw result.error ?? new Error(`${runtime} native build failed: ${result.status}`);
  }
  if (!existsSync(binary)) throw new Error(`Native build did not produce ${binary}`);
  writeFileSync(marker, JSON.stringify(signature));
}
console.log(`Isolated bindings: ${output}`);
